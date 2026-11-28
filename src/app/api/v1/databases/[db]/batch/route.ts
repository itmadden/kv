import { api, preflight, readJson } from "@/lib/api/handler";
import { batch, batchBodySchema } from "@/lib/services/kv";

export const OPTIONS = preflight;

export const POST = api<{ db: string }>(async ({ req, principal, params }) => {
  const body = batchBodySchema.parse(await readJson(req));
  const results = await batch(principal, params.db, body);
  return { ok: results.every((r) => r.ok), results };
});
