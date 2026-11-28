import { api, boolParam, intParam, preflight } from "@/lib/api/handler";
import { listFolders, listKeys } from "@/lib/services/kv";

export const OPTIONS = preflight;

export const GET = api<{ db: string }>(async ({ principal, params, query }) => {
  const prefix = query.get("prefix") ?? undefined;
  const consistent = boolParam(query, "consistent");
  const delimiter = query.get("delimiter");
  if (delimiter && !boolParam(query, "leaves")) {
    return listFolders(principal, params.db, { prefix, delimiter, consistent });
  }
  return listKeys(principal, params.db, {
    prefix,
    cursor: query.get("cursor") ?? undefined,
    limit: intParam(query, "limit"),
    values: boolParam(query, "values"),
    consistent,
    delimiter: delimiter ?? undefined,
  });
});
