import { api, preflight } from "@/lib/api/handler";
import { compactDatabase } from "@/lib/services/databases";

export const OPTIONS = preflight;
export const maxDuration = 60;

export const POST = api<{ db: string }>(async ({ principal, params, ip }) => ({
  result: await compactDatabase(principal, params.db, ip),
}));
