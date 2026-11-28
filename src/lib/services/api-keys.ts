import "server-only";
import { z } from "zod";
import { tables, type ApiKeyRecord } from "@/lib/store/schema";
import { AppError } from "@/lib/errors";
import { randomString, safeEqual, sha256 } from "@/lib/auth/crypto";
import { canGrant, isValidScope } from "@/lib/auth/scopes";
import type { Principal } from "@/lib/auth/principal";
import { requireGlobal } from "./authz";
import { audit } from "./audit";

export const createKeySchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(100),
  scopes: z
    .array(z.string().trim())
    .min(1, "Select at least one scope")
    .max(100)
    .refine((s) => s.every(isValidScope), { message: "One or more scopes are invalid" }),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
});

export interface ApiKeyView {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: "active" | "expired" | "revoked";
}

export function toKeyView(k: ApiKeyRecord): ApiKeyView {
  const now = Date.now();
  return {
    id: k.id,
    name: k.name,
    prefix: `kv_${k.id}_`,
    scopes: k.scopes ?? [],
    createdBy: k.created_by,
    createdAt: k.created_at,
    expiresAt: k.expires_at || null,
    lastUsedAt: k.last_used_at || null,
    revokedAt: k.revoked_at || null,
    status: k.revoked_at ? "revoked" : k.expires_at && Date.parse(k.expires_at) <= now ? "expired" : "active",
  };
}

export async function listApiKeys(p: Principal): Promise<ApiKeyView[]> {
  requireGlobal(p, "keys:read");
  const t = await tables();
  return (await t.apiKeys.all({ fresh: true }))
    .map(toKeyView)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export async function createApiKey(
  p: Principal,
  input: z.input<typeof createKeySchema>,
  ip?: string,
): Promise<{ key: ApiKeyView; token: string }> {
  requireGlobal(p, "keys:write");
  const data = createKeySchema.parse(input);
  const scopes = [...new Set(data.scopes)];
  const denied = scopes.filter((s) => !canGrant(p.scopes, s));
  if (denied.length) {
    throw new AppError("forbidden", `You cannot grant scopes you don't hold: ${denied.join(", ")}`);
  }
  if (data.expiresAt && Date.parse(data.expiresAt) <= Date.now()) {
    throw new AppError("bad_request", "expiresAt must be in the future");
  }
  const id = randomString(12, "0123456789abcdefghijklmnopqrstuvwxyz");
  const token = `kv_${id}_${randomString(40)}`;
  const record: ApiKeyRecord = {
    id,
    name: data.name,
    token_hash: sha256(token),
    scopes,
    created_by: p.kind === "user" ? `user:${p.username}` : `key:${p.id}`,
    created_at: new Date().toISOString(),
    expires_at: data.expiresAt ? new Date(data.expiresAt).toISOString() : "",
    last_used_at: "",
    revoked_at: "",
  };
  const t = await tables();
  await t.apiKeys.insert(record);
  await audit(p, "apikey.create", id, { name: data.name, scopes }, ip);
  return { key: toKeyView(record), token };
}

export async function revokeApiKey(p: Principal, id: string, ip?: string): Promise<ApiKeyView> {
  requireGlobal(p, "keys:write");
  const t = await tables();
  const existing = await t.apiKeys.get(id, { fresh: true });
  if (!existing) throw new AppError("not_found", "API key not found");
  // A non-admin key may only revoke keys whose scopes it could have granted.
  if ((existing.scopes ?? []).some((s) => !canGrant(p.scopes, s))) {
    throw new AppError("forbidden", "You cannot revoke a key with broader scopes than your own");
  }
  const next = await t.apiKeys.update(id, { revoked_at: existing.revoked_at || new Date().toISOString() });
  await audit(p, "apikey.revoke", id, { name: existing.name }, ip);
  return toKeyView(next!);
}

export async function deleteApiKey(p: Principal, id: string, ip?: string) {
  requireGlobal(p, "keys:write");
  const t = await tables();
  const existing = await t.apiKeys.get(id, { fresh: true });
  if (!existing) throw new AppError("not_found", "API key not found");
  if (!existing.revoked_at) throw new AppError("conflict", "Revoke the key before deleting it");
  await t.apiKeys.remove(id);
  await audit(p, "apikey.delete", id, { name: existing.name }, ip);
}

// ----------------------------------------------------------- authentication

const LAST_USED_WRITE_INTERVAL_MS = 10 * 60_000;
const g = globalThis as unknown as { __kvKeyLastUsed?: Map<string, number> };
const lastUsedWrites = (g.__kvKeyLastUsed ??= new Map());

const TOKEN_RE = /^kv_([0-9a-z]{12})_([0-9A-Za-z]{40})$/;

export async function authenticateApiKey(token: string): Promise<Principal> {
  const m = TOKEN_RE.exec(token);
  if (!m) throw new AppError("unauthorized", "Malformed API key");
  const id = m[1];
  const t = await tables();
  let rec = await t.apiKeys.get(id);
  if (!rec) rec = await t.apiKeys.get(id, { fresh: true });
  if (!rec || !safeEqual(rec.token_hash, sha256(token))) throw new AppError("unauthorized", "Invalid API key");
  if (rec.revoked_at) throw new AppError("unauthorized", "API key has been revoked");
  if (rec.expires_at && Date.parse(rec.expires_at) <= Date.now()) throw new AppError("unauthorized", "API key has expired");

  const last = lastUsedWrites.get(id) ?? (rec.last_used_at ? Date.parse(rec.last_used_at) : 0);
  if (Date.now() - last > LAST_USED_WRITE_INTERVAL_MS) {
    lastUsedWrites.set(id, Date.now());
    // Fire-and-forget; failure is harmless.
    t.apiKeys.update(id, { last_used_at: new Date().toISOString() }).catch(() => lastUsedWrites.delete(id));
  }
  return { kind: "apikey", id, name: rec.name, scopes: rec.scopes ?? [] };
}
