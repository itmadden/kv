import { api, boolParam, preflight } from "@/lib/api/handler";
import { deleteApiKey, revokeApiKey } from "@/lib/services/api-keys";

export const OPTIONS = preflight;

/** Revokes the key. With `?purge=true`, also deletes an already-revoked key's record. */
export const DELETE = api<{ id: string }>(async ({ principal, params, query, ip }) => {
  if (boolParam(query, "purge")) {
    await deleteApiKey(principal, params.id, ip);
    return { deleted: true };
  }
  return { key: await revokeApiKey(principal, params.id, ip) };
});
