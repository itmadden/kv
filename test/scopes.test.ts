import { describe, expect, it } from "vitest";
import { canAccessKey, canGrant, dbAccess, hasScope, isValidScope, roleScopes } from "@/lib/auth/scopes";

describe("scopes", () => {
  it("validates scope strings", () => {
    expect(isValidScope("db:app:read")).toBe(true);
    expect(isValidScope("db:*:write:users/")).toBe(true);
    expect(isValidScope("db:App:read")).toBe(false);
    expect(isValidScope("users:write")).toBe(false); // not grantable to keys
    expect(isValidScope("root")).toBe(false);
  });

  it("checks database and key-prefix access", () => {
    const s = ["db:app:read", "db:app:write:sessions/"];
    expect(dbAccess(s, "app", "read")).toEqual({ prefixes: null });
    expect(dbAccess(s, "other", "read")).toBeNull();
    expect(canAccessKey(s, "app", "write", "sessions/1")).toBe(true);
    expect(canAccessKey(s, "app", "write", "users/1")).toBe(false);
    expect(canAccessKey(["db:*:read"], "anything", "read", "k")).toBe(true);
    expect(canAccessKey(["admin"], "x", "write", "k")).toBe(true);
  });

  it("write does not imply read", () => {
    expect(dbAccess(["db:app:write"], "app", "read")).toBeNull();
  });

  it("admin does not grant user management", () => {
    expect(hasScope(["admin"], "databases:write")).toBe(true);
    expect(hasScope(["admin"], "users:write")).toBe(false);
    expect(hasScope(roleScopes("owner"), "users:write")).toBe(true);
    expect(hasScope(roleScopes("viewer"), "databases:write")).toBe(false);
  });

  it("prevents privilege escalation when granting", () => {
    const held = ["keys:write", "db:app:write:tenants/a/"];
    expect(canGrant(held, "db:app:write:tenants/a/x/")).toBe(true);
    expect(canGrant(held, "db:app:write")).toBe(false);
    expect(canGrant(held, "db:app:read:tenants/a/")).toBe(false);
    expect(canGrant(held, "db:other:write:tenants/a/")).toBe(false);
    expect(canGrant(held, "admin")).toBe(false);
    expect(canGrant(["db:*:read"], "db:app:read")).toBe(true);
    expect(canGrant(["admin"], "users:write")).toBe(false);
  });
});
