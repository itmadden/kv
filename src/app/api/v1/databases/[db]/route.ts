import { api, boolParam, preflight, readJson } from "@/lib/api/handler";
import { deleteDatabase, getDatabase, getDatabaseStats, updateDatabase } from "@/lib/services/databases";

export const OPTIONS = preflight;

type P = { db: string };

export const GET = api<P>(async ({ principal, params, query }) => {
  const database = await getDatabase(principal, params.db);
  const stats = boolParam(query, "stats") ? await getDatabaseStats(principal, params.db, boolParam(query, "consistent")) : undefined;
  return { database, ...(stats ? { stats } : {}) };
});

export const PATCH = api<P>(async ({ req, principal, params, ip }) => ({
  database: await updateDatabase(principal, params.db, (await readJson(req)) as never, ip),
}));

export const DELETE = api<P>(async ({ principal, params, query, ip }) => {
  await deleteDatabase(principal, params.db, { purge: boolParam(query, "purge") }, ip);
  return { deleted: true };
});
