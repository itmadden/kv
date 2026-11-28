import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { AppError, isAppError } from "@/lib/errors";
import { isSheetsError } from "@/lib/sheets/types";
import { authenticateApiKey } from "@/lib/services/api-keys";
import type { Principal } from "@/lib/auth/principal";

export const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, PUT, POST, PATCH, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, if-match, if-none-match, x-api-key",
  "access-control-expose-headers": "etag, x-kv-version, retry-after",
  "access-control-max-age": "86400",
};

export function json(data: unknown, init: ResponseInit = {}): NextResponse {
  const res = NextResponse.json(data, init);
  for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v);
  res.headers.set("cache-control", "no-store");
  return res;
}

export function errorResponse(e: unknown): NextResponse {
  if (isAppError(e)) {
    const headers: Record<string, string> = {};
    if (e.status === 429) headers["retry-after"] = "30";
    if (e.status === 401) headers["www-authenticate"] = 'Bearer realm="kv"';
    return json({ error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } }, { status: e.status, headers });
  }
  if (e instanceof ZodError) {
    return json(
      {
        error: {
          code: "bad_request",
          message: e.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
          details: e.issues,
        },
      },
      { status: 400 },
    );
  }
  if (isSheetsError(e)) {
    if (e.status === 429) {
      return json(
        { error: { code: "rate_limited", message: "Google Sheets API quota exceeded; retry shortly" } },
        { status: 429, headers: { "retry-after": "30" } },
      );
    }
    console.error("[api] sheets error", e);
    return json({ error: { code: "unavailable", message: "Storage backend error: " + e.message } }, { status: 503 });
  }
  console.error("[api] unhandled error", e);
  return json({ error: { code: "internal", message: "Internal server error" } }, { status: 500 });
}

export function preflight() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function authenticate(req: NextRequest): Promise<Principal> {
  const auth = req.headers.get("authorization");
  let token = req.headers.get("x-api-key") ?? "";
  if (auth) {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (!m) throw new AppError("unauthorized", "Authorization header must be `Bearer <api key>`");
    token = m[1].trim();
  }
  if (!token) throw new AppError("unauthorized", "Missing API key. Send `Authorization: Bearer <api key>`.");
  return authenticateApiKey(token);
}

export async function readJson(req: NextRequest): Promise<unknown> {
  const text = await req.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError("bad_request", "Request body must be valid JSON");
  }
}

export function clientIp(req: NextRequest): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "";
}

export interface ApiContext<P> {
  req: NextRequest;
  principal: Principal;
  params: P;
  ip: string;
  query: URLSearchParams;
}

/** Wraps a route handler with API-key auth and uniform error handling. */
export function api<P = Record<string, never>>(fn: (ctx: ApiContext<P>) => Promise<Response | unknown>) {
  return async (req: NextRequest, ctx: { params: Promise<P> }): Promise<Response> => {
    try {
      const principal = await authenticate(req);
      const params = (await ctx.params) ?? ({} as P);
      const out = await fn({ req, principal, params, ip: clientIp(req), query: req.nextUrl.searchParams });
      if (out instanceof Response) {
        for (const [k, v] of Object.entries(CORS_HEADERS)) out.headers.set(k, v);
        return out;
      }
      return json(out);
    } catch (e) {
      return errorResponse(e);
    }
  };
}

export function boolParam(q: URLSearchParams, name: string): boolean {
  const v = q.get(name);
  return v === "" || v === "1" || v === "true";
}

export function intParam(q: URLSearchParams, name: string): number | undefined {
  const v = q.get(name);
  if (v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new AppError("bad_request", `Query parameter ${name} must be an integer`);
  return n;
}

/** Parses `If-Match: "3"` / `If-Match: 3` into a version number. */
export function ifMatchVersion(req: NextRequest): number | undefined {
  const h = req.headers.get("if-match");
  if (!h) return undefined;
  const n = Number(h.replace(/^W\//, "").replace(/"/g, "").trim());
  if (!Number.isInteger(n) || n < 0) throw new AppError("bad_request", "If-Match must be a version number");
  return n;
}
