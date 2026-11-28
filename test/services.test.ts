import { beforeEach, describe, expect, it } from "vitest";
import * as OTPAuth from "otpauth";
import { MemorySheetsDriver } from "@/lib/sheets/memory";
import { setDriver } from "@/lib/sheets";
import { resetSchemaCache, tables } from "@/lib/store/schema";
import { invalidateSheetList } from "@/lib/store/registry";
import { roleScopes } from "@/lib/auth/scopes";
import type { Principal } from "@/lib/auth/principal";
import {
  beginTotpSetup,
  confirmTotpSetup,
  createUser,
  deleteUser,
  passwordLogin,
  setupOwner,
  updateUserRole,
  verifyTotpLogin,
} from "@/lib/services/users";
import { authenticateApiKey, createApiKey, revokeApiKey } from "@/lib/services/api-keys";
import { createDatabase, deleteDatabase, listDatabases } from "@/lib/services/databases";
import { batch, getKey, listKeys, setKey } from "@/lib/services/kv";
import { listAudit } from "@/lib/services/audit";

process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";

let driver: MemorySheetsDriver;
const owner = (): Principal => ({ kind: "user", id: "u1", username: "owner", role: "owner", scopes: roleScopes("owner") });

beforeEach(() => {
  driver = new MemorySheetsDriver();
  setDriver(driver);
  resetSchemaCache();
  invalidateSheetList();
});

describe("schema bootstrap", () => {
  it("creates all system tabs on first use", async () => {
    await tables();
    const titles = (await driver.listSheets()).map((s) => s.title).sort();
    expect(titles).toEqual(["_api_keys", "_audit", "_databases", "_meta", "_passkeys", "_users"]);
  });
});

describe("users & login", () => {
  it("creates the first owner once, then refuses", async () => {
    await setupOwner({ username: "Admin", password: "correct horse battery" });
    await expect(setupOwner({ username: "other", password: "correct horse battery" })).rejects.toMatchObject({
      code: "conflict",
    });
    const t = await tables();
    const users = await t.users.all({ fresh: true });
    expect(users.map((u) => u.username)).toEqual(["admin"]);
    expect(users[0].password_hash).toMatch(/^scrypt\$/);
  });

  it("verifies passwords and locks after repeated failures", async () => {
    await setupOwner({ username: "admin", password: "correct horse battery" });
    expect((await passwordLogin("ADMIN", "correct horse battery", "")).status).toBe("ok");
    await expect(passwordLogin("admin", "wrong", "")).rejects.toMatchObject({ code: "unauthorized" });
    await expect(passwordLogin("nobody", "wrong", "")).rejects.toMatchObject({ code: "unauthorized" });
    for (let i = 0; i < 9; i++) await passwordLogin("admin", "wrong", "").catch(() => undefined);
    await expect(passwordLogin("admin", "correct horse battery", "")).rejects.toMatchObject({ code: "rate_limited" });
  }, 30_000);

  it("requires TOTP once enrolled, rejects replays, accepts recovery codes once", async () => {
    const user = await setupOwner({ username: "admin", password: "correct horse battery" });
    const setup = await beginTotpSetup(user);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(setup.secret), digits: 6, period: 30 });
    const codes = await confirmTotpSetup(user, setup.encrypted, totp.generate(), "");
    expect(codes).toHaveLength(10);

    const res = await passwordLogin("admin", "correct horse battery", "");
    expect(res.status).toBe("mfa");
    // The code used for enrolment can't be replayed.
    await expect(verifyTotpLogin(user.id, totp.generate(), "")).rejects.toMatchObject({ code: "unauthorized" });
    await expect(verifyTotpLogin(user.id, "000000", "")).rejects.toMatchObject({ code: "unauthorized" });
    await verifyTotpLogin(user.id, codes[0], "");
    await expect(verifyTotpLogin(user.id, codes[0], "")).rejects.toMatchObject({ code: "unauthorized" });
  });

  it("keeps at least one owner", async () => {
    const me = await setupOwner({ username: "admin", password: "correct horse battery" });
    const p: Principal = { kind: "user", id: me.id, username: "admin", role: "owner", scopes: roleScopes("owner") };
    const { user: bob } = await createUser(p, { username: "bob", role: "viewer" }, "");
    await expect(updateUserRole(p, me.id, "admin", "")).rejects.toMatchObject({ code: "conflict" });
    await updateUserRole(p, bob.id, "owner", "");
    await updateUserRole(p, me.id, "admin", "");
    await expect(deleteUser(p, me.id, "")).rejects.toMatchObject({ code: "conflict" });
    const viewer: Principal = { kind: "user", id: "x", username: "v", role: "viewer", scopes: roleScopes("viewer") };
    await expect(createUser(viewer, { username: "eve", role: "owner" }, "")).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("API keys", () => {
  it("authenticates, scopes, and revokes", async () => {
    await createDatabase(owner(), { slug: "app" });
    const { token, key } = await createApiKey(owner(), { name: "svc", scopes: ["db:app:read", "db:app:write:jobs/"] });
    expect(token).toMatch(/^kv_[0-9a-z]{12}_[0-9A-Za-z]{40}$/);
    const p = await authenticateApiKey(token);
    expect(p.scopes).toEqual(["db:app:read", "db:app:write:jobs/"]);

    await setKey(p, "app", "jobs/1", { value: 1 });
    await expect(setKey(p, "app", "users/1", { value: 1 })).rejects.toMatchObject({ code: "forbidden" });
    expect((await getKey(p, "app", "jobs/1"))?.value).toBe(1);

    await expect(authenticateApiKey(token.slice(0, -1) + (token.endsWith("a") ? "b" : "a"))).rejects.toMatchObject({
      code: "unauthorized",
    });
    await revokeApiKey(owner(), key.id);
    await expect(authenticateApiKey(token)).rejects.toMatchObject({ code: "unauthorized" });
  });

  it("prevents privilege escalation through keys:write", async () => {
    const limited: Principal = { kind: "apikey", id: "k", name: "k", scopes: ["keys:write", "db:app:read"] };
    await expect(createApiKey(limited, { name: "x", scopes: ["admin"] })).rejects.toMatchObject({ code: "forbidden" });
    await expect(createApiKey(limited, { name: "x", scopes: ["db:app:write"] })).rejects.toMatchObject({
      code: "forbidden",
    });
    const ok = await createApiKey(limited, { name: "x", scopes: ["db:app:read"] });
    expect(ok.key.scopes).toEqual(["db:app:read"]);
    const big = await createApiKey(owner(), { name: "big", scopes: ["admin"] });
    await expect(revokeApiKey(limited, big.key.id)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("rejects expired keys", async () => {
    const { token, key } = await createApiKey(owner(), {
      name: "soon",
      scopes: ["databases:read"],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await authenticateApiKey(token);
    const t = await tables();
    await t.apiKeys.update(key.id, { expires_at: new Date(Date.now() - 1000).toISOString() });
    await expect(authenticateApiKey(token)).rejects.toMatchObject({ code: "unauthorized" });
  });
});

describe("databases & data access", () => {
  it("creates, lists by scope, and soft-deletes databases", async () => {
    await createDatabase(owner(), { slug: "one" });
    await createDatabase(owner(), { slug: "two" });
    await expect(createDatabase(owner(), { slug: "one" })).rejects.toMatchObject({ code: "already_exists" });
    await expect(createDatabase(owner(), { slug: "Bad Slug" })).rejects.toBeTruthy();
    const scoped: Principal = { kind: "apikey", id: "k", name: "k", scopes: ["db:two:read"] };
    expect((await listDatabases(scoped)).map((d) => d.slug)).toEqual(["two"]);

    await deleteDatabase(owner(), "one");
    const titles = (await driver.listSheets()).map((s) => s.title);
    expect(titles.some((t) => t.startsWith("kv_one__deleted_"))).toBe(true);
    expect((await listDatabases(owner())).map((d) => d.slug)).toEqual(["two"]);
    // The slug can be reused after deletion.
    await createDatabase(owner(), { slug: "one" });

    await deleteDatabase(owner(), "two", { purge: true });
    expect((await driver.listSheets()).some((s) => s.title === "kv_two")).toBe(false);

    const events = await listAudit(owner(), {});
    expect(events.some((e) => e.action === "database.purge")).toBe(true);
  });

  it("filters batches and listings by key-prefix scopes", async () => {
    await createDatabase(owner(), { slug: "t" });
    await batch(owner(), "t", {
      ops: ["a/1", "a/2", "b/1"].map((key) => ({ op: "set" as const, key, value: key })),
    });
    const p: Principal = { kind: "apikey", id: "k", name: "k", scopes: ["db:t:read:a/", "db:t:write:a/"] };
    expect((await listKeys(p, "t", {})).items.map((i) => i.key)).toEqual(["a/1", "a/2"]);
    await expect(listKeys(p, "t", { prefix: "b/" })).rejects.toMatchObject({ code: "forbidden" });

    const res = await batch(p, "t", {
      ops: [
        { op: "set", key: "a/3", value: 3 },
        { op: "set", key: "b/2", value: 2 },
      ],
    });
    expect(res.map((r) => r.ok)).toEqual([true, false]);
    const atomic = await batch(p, "t", {
      atomic: true,
      ops: [
        { op: "set", key: "a/4", value: 4 },
        { op: "delete", key: "b/1" },
      ],
    });
    expect(atomic.every((r) => !r.ok)).toBe(true);
    expect(await getKey(owner(), "t", "a/4", { consistent: true })).toBeNull();
    expect(await getKey(owner(), "t", "b/1", { consistent: true })).not.toBeNull();
  });
});

describe("audit retention", () => {
  it("prunes old events and compacts the tab", async () => {
    const { pruneAudit } = await import("@/lib/services/audit");
    const t = await tables();
    const old = new Date(Date.now() - 200 * 86400_000).toISOString();
    await t.audit.appendBlind(
      Array.from({ length: 5 }, (_, i) => ({ id: `old${i}`, ts: old, actor: "x", action: "a", target: "", ip: "", details: null })),
    );
    await t.audit.appendBlind([{ id: "new", ts: new Date().toISOString(), actor: "x", action: "b", target: "", ip: "", details: null }]);
    const res = await pruneAudit(owner(), 90);
    expect(res).toEqual({ kept: 1, removed: 5 });
    const ids = (await t.audit.all({ fresh: true })).map((r) => r.id);
    expect(ids).toContain("new");
    expect(ids.some((i) => i.startsWith("old"))).toBe(false);
    const sheet = (await driver.listSheets()).find((s) => s.title === "_audit")!;
    expect(sheet.rowCount).toBeLessThanOrEqual(4);
    const viewer: Principal = { kind: "user", id: "v", username: "v", role: "viewer", scopes: roleScopes("viewer") };
    await expect(pruneAudit(viewer, 90)).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("concurrent bootstrap", () => {
  it("survives two instances creating the schema at the same time", async () => {
    driver.latencyMs = 15;
    // Resetting mid-flight starts a second, concurrent bootstrap, like two
    // route bundles or two serverless instances cold-starting together.
    await Promise.all([
      tables(),
      (async () => {
        resetSchemaCache();
        return tables();
      })(),
    ]);
    driver.latencyMs = 0;
    resetSchemaCache();
    invalidateSheetList();
    const t = await tables();
    const meta = await t.meta.all({ fresh: true });
    expect(meta.some((m) => m.id === "schema_version")).toBe(true);
    const titles = (await driver.listSheets()).map((s) => s.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("repairs a _meta tab that was created but never filled", async () => {
    await tables();
    const t = await tables();
    await t.meta.removeWhere(() => true);
    resetSchemaCache();
    invalidateSheetList();
    const t2 = await tables();
    expect((await t2.meta.all({ fresh: true })).some((m) => m.id === "schema_version")).toBe(true);
  });
});
