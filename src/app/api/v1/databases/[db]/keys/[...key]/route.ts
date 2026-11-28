import type { NextRequest } from "next/server";
import { api, boolParam, ifMatchVersion, json, preflight, readJson } from "@/lib/api/handler";
import { deleteKey, getKey, patchBodySchema, patchKey, setBodySchema, setKey } from "@/lib/services/kv";
import { AppError } from "@/lib/errors";
import type { KvEntry } from "@/lib/kv/engine";

export const OPTIONS = preflight;

type P = { db: string; key: string[] };

const keyOf = (p: P) => p.key.join("/");

function entryResponse(entry: KvEntry, req: NextRequest, raw: boolean, status = 200) {
  const etag = `"${entry.version}"`;
  const inm = req.headers.get("if-none-match");
  const headers = { etag, "x-kv-version": String(entry.version) };
  if (req.method === "GET" && inm && inm.split(",").map((s) => s.trim()).includes(etag)) {
    return new Response(null, { status: 304, headers });
  }
  return json(raw ? entry.value : entry, { status, headers });
}

export const GET = api<P>(async ({ req, principal, params, query }) => {
  const key = keyOf(params);
  const entry = await getKey(principal, params.db, key, { consistent: boolParam(query, "consistent") });
  if (!entry) throw new AppError("not_found", `Key "${key}" not found`);
  return entryResponse(entry, req, boolParam(query, "raw"));
});

export const HEAD = api<P>(async ({ principal, params, query }) => {
  const entry = await getKey(principal, params.db, keyOf(params), { consistent: boolParam(query, "consistent") });
  if (!entry) return new Response(null, { status: 404 });
  return new Response(null, { status: 200, headers: { etag: `"${entry.version}"`, "x-kv-version": String(entry.version) } });
});

export const PUT = api<P>(async ({ req, principal, params }) => {
  const body = setBodySchema.parse(await readJson(req));
  const ifMatch = ifMatchVersion(req);
  if (ifMatch !== undefined && body.ifVersion === undefined) body.ifVersion = ifMatch;
  if (req.headers.get("if-none-match")?.trim() === "*") body.ifNotExists = true;
  const entry = await setKey(principal, params.db, keyOf(params), body);
  return entryResponse(entry!, req, false, entry!.version === 1 ? 201 : 200);
});

export const PATCH = api<P>(async ({ req, principal, params }) => {
  const body = patchBodySchema.parse(await readJson(req));
  const ifMatch = ifMatchVersion(req);
  if (ifMatch !== undefined && body.ifVersion === undefined) body.ifVersion = ifMatch;
  const entry = await patchKey(principal, params.db, keyOf(params), body);
  return entryResponse(entry!, req, false);
});

export const DELETE = api<P>(async ({ req, principal, params, query }) => {
  const ifVersion = ifMatchVersion(req) ?? (query.get("ifVersion") ? Number(query.get("ifVersion")) : undefined);
  const deleted = await deleteKey(principal, params.db, keyOf(params), { ifVersion });
  return { deleted };
});
