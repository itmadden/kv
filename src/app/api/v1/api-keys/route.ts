import { api, preflight, readJson } from "@/lib/api/handler";
import { createApiKey, listApiKeys } from "@/lib/services/api-keys";

export const OPTIONS = preflight;

export const GET = api(async ({ principal }) => ({ keys: await listApiKeys(principal) }));

export const POST = api(async ({ req, principal, ip }) => {
  const res = await createApiKey(principal, (await readJson(req)) as never, ip);
  return Response.json(res, { status: 201 });
});
