import { api, preflight } from "@/lib/api/handler";

export const OPTIONS = preflight;

export const GET = api(async ({ principal }) => {
  if (principal.kind !== "apikey") return { principal };
  return { key: { id: principal.id, name: principal.name }, scopes: principal.scopes };
});
