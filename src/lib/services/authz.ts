import { AppError } from "@/lib/errors";
import { dbAccess, hasScope, type GlobalScope } from "@/lib/auth/scopes";
import type { Principal } from "@/lib/auth/principal";

export function requireGlobal(p: Principal, scope: GlobalScope) {
  if (!hasScope(p.scopes, scope)) {
    throw new AppError("forbidden", `This action requires the "${scope}" scope`);
  }
}

export function requireDb(p: Principal, slug: string, access: "read" | "write") {
  const a = dbAccess(p.scopes, slug, access);
  if (!a) throw new AppError("forbidden", `Missing scope db:${slug}:${access}`);
  return a;
}

export function requireKey(p: Principal, slug: string, access: "read" | "write", key: string) {
  const a = requireDb(p, slug, access);
  if (a.prefixes && !a.prefixes.some((pre) => key.startsWith(pre))) {
    throw new AppError("forbidden", `This credential cannot ${access} key "${key}" in ${slug}`);
  }
  return a;
}
