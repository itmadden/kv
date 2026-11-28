/**
 * Scope grammar
 * -------------
 *   admin                         full access to everything except user management
 *   databases:read                list databases and read their settings/stats
 *   databases:write               create, update, delete and compact databases
 *   keys:read                     list API keys
 *   keys:write                    create and revoke API keys (only with scopes you hold)
 *   audit:read                    read the audit log
 *   users:read / users:write      admin-panel user management (not grantable to API keys)
 *   db:<slug|*>:read[:<prefix>]   read keys in a database (optionally only under a key prefix)
 *   db:<slug|*>:write[:<prefix>]  write/delete keys in a database (optionally under a prefix)
 */

export const GLOBAL_SCOPES = [
  "admin",
  "databases:read",
  "databases:write",
  "keys:read",
  "keys:write",
  "audit:read",
] as const;

export const USER_ONLY_SCOPES = ["users:read", "users:write"] as const;

export type GlobalScope = (typeof GLOBAL_SCOPES)[number] | (typeof USER_ONLY_SCOPES)[number];

export const SCOPE_DESCRIPTIONS: Record<(typeof GLOBAL_SCOPES)[number], string> = {
  admin: "Full access to all databases, settings and API keys",
  "databases:read": "List databases and view their settings and stats",
  "databases:write": "Create, update, compact and delete databases",
  "keys:read": "List API keys",
  "keys:write": "Create and revoke API keys (limited to scopes this key holds)",
  "audit:read": "Read the audit log",
};

export interface DbScope {
  db: string; // slug or "*"
  access: "read" | "write";
  prefix: string; // "" = whole database
}

const DB_SCOPE_RE = /^db:([a-z0-9][a-z0-9_-]{0,62}|\*):(read|write)(?::(.+))?$/;

export function parseDbScope(scope: string): DbScope | null {
  const m = DB_SCOPE_RE.exec(scope);
  if (!m) return null;
  return { db: m[1], access: m[2] as "read" | "write", prefix: m[3] ?? "" };
}

export function formatDbScope(s: DbScope): string {
  return `db:${s.db}:${s.access}${s.prefix ? `:${s.prefix}` : ""}`;
}

export function isValidScope(scope: string): boolean {
  return (GLOBAL_SCOPES as readonly string[]).includes(scope) || parseDbScope(scope) !== null;
}

export function hasScope(scopes: readonly string[], needed: GlobalScope): boolean {
  if (scopes.includes(needed)) return true;
  if ((USER_ONLY_SCOPES as readonly string[]).includes(needed)) return false;
  return scopes.includes("admin");
}

/**
 * Returns null if there's no access to the database at all, otherwise the
 * list of allowed key prefixes (`null` = unrestricted).
 */
export function dbAccess(
  scopes: readonly string[],
  slug: string,
  access: "read" | "write",
): { prefixes: string[] | null } | null {
  if (scopes.includes("admin")) return { prefixes: null };
  const prefixes: string[] = [];
  let any = false;
  for (const s of scopes) {
    const p = parseDbScope(s);
    if (!p || p.access !== access || (p.db !== "*" && p.db !== slug)) continue;
    any = true;
    if (!p.prefix) return { prefixes: null };
    prefixes.push(p.prefix);
  }
  return any ? { prefixes } : null;
}

export function canAccessKey(scopes: readonly string[], slug: string, access: "read" | "write", key: string): boolean {
  const a = dbAccess(scopes, slug, access);
  if (!a) return false;
  return a.prefixes === null || a.prefixes.some((p) => key.startsWith(p));
}

/** Whether any scope at all touches this database (for listing databases). */
export function canSeeDatabase(scopes: readonly string[], slug: string): boolean {
  return (
    hasScope(scopes, "databases:read") ||
    dbAccess(scopes, slug, "read") !== null ||
    dbAccess(scopes, slug, "write") !== null
  );
}

/**
 * Whether a holder of `held` may grant `requested` to a new API key
 * (prevents privilege escalation through keys:write).
 */
export function canGrant(held: readonly string[], requested: string): boolean {
  if ((USER_ONLY_SCOPES as readonly string[]).includes(requested)) return false;
  if (held.includes("admin")) return true;
  if (held.includes(requested)) return true;
  const r = parseDbScope(requested);
  if (!r) return false;
  return held.some((h) => {
    const p = parseDbScope(h);
    if (!p || p.access !== r.access) return false;
    if (p.db !== "*" && p.db !== r.db) return false;
    return r.prefix.startsWith(p.prefix);
  });
}

export function roleScopes(role: "owner" | "admin" | "viewer"): string[] {
  switch (role) {
    case "owner":
      return ["admin", "users:read", "users:write"];
    case "admin":
      return ["admin", "users:read"];
    case "viewer":
      return ["databases:read", "db:*:read", "keys:read", "audit:read", "users:read"];
  }
}
