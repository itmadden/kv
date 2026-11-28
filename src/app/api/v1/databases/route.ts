import { api, preflight, readJson } from "@/lib/api/handler";
import { createDatabase, listDatabases } from "@/lib/services/databases";

export const OPTIONS = preflight;

export const GET = api(async ({ principal }) => ({ databases: await listDatabases(principal) }));

export const POST = api(async ({ req, principal, ip }) => {
  const body = (await readJson(req)) as Record<string, unknown>;
  const db = await createDatabase(principal, body as never, ip);
  return Response.json({ database: db }, { status: 201 });
});
