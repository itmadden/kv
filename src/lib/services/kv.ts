import "server-only";
import { z } from "zod";
import { AppError } from "@/lib/errors";
import { LIMITS, unwrap, validateKey, type KvOp, type KvOpResult } from "@/lib/kv/engine";
import { canAccessKey } from "@/lib/auth/scopes";
import type { Principal } from "@/lib/auth/principal";
import { engineFor, findDatabase } from "./databases";
import { requireDb, requireKey } from "./authz";

const metadataSchema = z.record(z.string(), z.unknown()).nullable();
const ttlSchema = z.number().nonnegative().nullable();

export const setBodySchema = z
  .object({
    value: z.unknown(),
    ttl: ttlSchema.optional(),
    expiresAt: z.string().nullable().optional(),
    keepTtl: z.boolean().optional(),
    metadata: metadataSchema.optional(),
    ifVersion: z.number().int().nonnegative().optional(),
    ifNotExists: z.boolean().optional(),
    ifExists: z.boolean().optional(),
  })
  .refine((b) => "value" in b, { message: "Body must include `value`" });

export const patchBodySchema = z.object({
  incr: z.number().finite().optional(),
  ttl: ttlSchema.optional(),
  expiresAt: z.string().nullable().optional(),
  metadata: metadataSchema.optional(),
  ifVersion: z.number().int().nonnegative().optional(),
});

const opSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("get"), key: z.string() }),
  z.object({
    op: z.literal("set"),
    key: z.string(),
    value: z.unknown(),
    ttl: ttlSchema.optional(),
    expiresAt: z.string().nullable().optional(),
    keepTtl: z.boolean().optional(),
    metadata: metadataSchema.optional(),
    ifVersion: z.number().int().nonnegative().optional(),
    ifNotExists: z.boolean().optional(),
    ifExists: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("update"),
    key: z.string(),
    ttl: ttlSchema.optional(),
    expiresAt: z.string().nullable().optional(),
    metadata: metadataSchema.optional(),
    ifVersion: z.number().int().nonnegative().optional(),
  }),
  z.object({ op: z.literal("delete"), key: z.string(), ifVersion: z.number().int().nonnegative().optional() }),
  z.object({
    op: z.literal("incr"),
    key: z.string(),
    by: z.number().finite().optional(),
    ttl: ttlSchema.optional(),
    ifVersion: z.number().int().nonnegative().optional(),
  }),
]);

export const batchBodySchema = z.object({
  ops: z.array(opSchema).min(1).max(LIMITS.batchOps),
  atomic: z.boolean().optional(),
  consistent: z.boolean().optional(),
});

async function engine(slug: string) {
  return engineFor(await findDatabase(slug));
}

export async function getKey(p: Principal, slug: string, key: string, opts: { consistent?: boolean } = {}) {
  validateKey(key);
  requireKey(p, slug, "read", key);
  return (await engine(slug)).get(key, opts);
}

export async function setKey(p: Principal, slug: string, key: string, body: z.infer<typeof setBodySchema>) {
  validateKey(key);
  requireKey(p, slug, "write", key);
  const { value, ...opts } = body;
  return (await engine(slug)).set(key, value, opts);
}

export async function patchKey(p: Principal, slug: string, key: string, body: z.infer<typeof patchBodySchema>) {
  validateKey(key);
  requireKey(p, slug, "write", key);
  const e = await engine(slug);
  if (body.incr !== undefined) {
    if (body.metadata !== undefined || body.expiresAt !== undefined) {
      throw new AppError("bad_request", "`incr` can only be combined with `ttl` and `ifVersion`");
    }
    return e.incr(key, body.incr, { ttl: body.ttl, ifVersion: body.ifVersion });
  }
  return unwrap((await e.execute([{ op: "update", key, ...body }]))[0]);
}

export async function deleteKey(p: Principal, slug: string, key: string, opts: { ifVersion?: number } = {}) {
  validateKey(key);
  requireKey(p, slug, "write", key);
  return (await engine(slug)).delete(key, opts);
}

export async function listKeys(
  p: Principal,
  slug: string,
  opts: {
    prefix?: string;
    cursor?: string;
    limit?: number;
    values?: boolean;
    consistent?: boolean;
    delimiter?: string;
  },
) {
  const access = requireDb(p, slug, "read");
  const prefix = opts.prefix ?? "";
  let allowed = access.prefixes;
  if (allowed) {
    // Narrow to scope prefixes that overlap the requested prefix.
    allowed = allowed.filter((a) => a.startsWith(prefix) || prefix.startsWith(a));
    if (!allowed.length) throw new AppError("forbidden", `This credential cannot list keys under "${prefix}"`);
  }
  return (await engine(slug)).list({ ...opts, allowedPrefixes: allowed });
}

export async function listFolders(
  p: Principal,
  slug: string,
  opts: { prefix?: string; delimiter: string; consistent?: boolean },
) {
  const access = requireDb(p, slug, "read");
  return (await engine(slug)).folders({ ...opts, allowedPrefixes: access.prefixes });
}

/**
 * Executes a batch. Each op is authorised individually; unauthorised ops fail
 * (and abort the whole batch if `atomic`).
 */
export async function batch(p: Principal, slug: string, body: z.infer<typeof batchBodySchema>): Promise<KvOpResult[]> {
  const db = await findDatabase(slug);
  // Must have at least some access to the database.
  if (!body.ops.some((o) => canAccessKey(p.scopes, slug, o.op === "get" ? "read" : "write", o.key))) {
    requireDb(p, slug, body.ops.every((o) => o.op === "get") ? "read" : "write");
  }
  const denied = body.ops.map((o) => !canAccessKey(p.scopes, slug, o.op === "get" ? "read" : "write", o.key));
  if (denied.some(Boolean) && body.atomic) {
    return body.ops.map((o, i) => ({
      ok: false as const,
      op: o.op,
      key: o.key,
      error: denied[i]
        ? { code: "forbidden", message: `Not permitted to ${o.op} "${o.key}"` }
        : { code: "aborted", message: "Transaction aborted: an operation was not permitted" },
    }));
  }
  const allowedOps = body.ops.filter((_, i) => !denied[i]) as KvOp[];
  const results = await engineFor(db).execute(allowedOps, { atomic: body.atomic, consistent: body.consistent });
  let j = 0;
  return body.ops.map((o, i) =>
    denied[i]
      ? { ok: false as const, op: o.op, key: o.key, error: { code: "forbidden", message: `Not permitted to ${o.op} "${o.key}"` } }
      : results[j++],
  );
}
