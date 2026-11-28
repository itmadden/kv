/**
 * End-to-end tests of the REST layer: the SDK client talks to the real Next.js
 * route handlers (dispatched in-process) backed by the in-memory driver.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { MemorySheetsDriver } from "@/lib/sheets/memory";
import { setDriver } from "@/lib/sheets";
import { resetSchemaCache } from "@/lib/store/schema";
import { invalidateSheetList } from "@/lib/store/registry";
import { createApiKey } from "@/lib/services/api-keys";
import { roleScopes } from "@/lib/auth/scopes";
import type { Principal } from "@/lib/auth/principal";
import { SheetKV, SheetKVError } from "../sdk/sheetkv";

import * as meRoute from "@/app/api/v1/me/route";
import * as dbsRoute from "@/app/api/v1/databases/route";
import * as dbRoute from "@/app/api/v1/databases/[db]/route";
import * as keysRoute from "@/app/api/v1/databases/[db]/keys/route";
import * as keyRoute from "@/app/api/v1/databases/[db]/keys/[...key]/route";
import * as batchRoute from "@/app/api/v1/databases/[db]/batch/route";
import * as compactRoute from "@/app/api/v1/databases/[db]/compact/route";

process.env.APP_SECRET = "test-secret-test-secret-test-secret-1234";

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, unknown>> }) => Promise<Response>;
const routes: { re: RegExp; mod: Record<string, unknown>; params: (m: RegExpMatchArray) => Record<string, unknown> }[] = [
  { re: /^\/api\/v1\/me$/, mod: meRoute, params: () => ({}) },
  { re: /^\/api\/v1\/databases$/, mod: dbsRoute, params: () => ({}) },
  { re: /^\/api\/v1\/databases\/([^/]+)$/, mod: dbRoute, params: (m) => ({ db: decodeURIComponent(m[1]) }) },
  { re: /^\/api\/v1\/databases\/([^/]+)\/keys$/, mod: keysRoute, params: (m) => ({ db: decodeURIComponent(m[1]) }) },
  { re: /^\/api\/v1\/databases\/([^/]+)\/batch$/, mod: batchRoute, params: (m) => ({ db: decodeURIComponent(m[1]) }) },
  { re: /^\/api\/v1\/databases\/([^/]+)\/compact$/, mod: compactRoute, params: (m) => ({ db: decodeURIComponent(m[1]) }) },
  {
    re: /^\/api\/v1\/databases\/([^/]+)\/keys\/(.+)$/,
    mod: keyRoute,
    params: (m) => ({ db: decodeURIComponent(m[1]), key: m[2].split("/").map(decodeURIComponent) }),
  },
];

const inProcessFetch: typeof fetch = async (input, init) => {
  const req = new NextRequest(String(input), init as never);
  for (const r of routes) {
    const m = req.nextUrl.pathname.match(r.re);
    if (!m) continue;
    const handler = r.mod[req.method] as Handler | undefined;
    if (!handler) return new Response(null, { status: 405 });
    return handler(req, { params: Promise.resolve(r.params(m)) });
  }
  return new Response("no route", { status: 404 });
};

const owner: Principal = { kind: "user", id: "u", username: "owner", role: "owner", scopes: roleScopes("owner") };
let admin: SheetKV;

beforeAll(async () => {
  setDriver(new MemorySheetsDriver());
  resetSchemaCache();
  invalidateSheetList();
  const { token } = await createApiKey(owner, { name: "admin", scopes: ["admin"] });
  admin = new SheetKV({ url: "http://kv.test", apiKey: token, fetch: inProcessFetch, retries: 0 });
});

describe("REST API via SDK", () => {
  it("manages databases", async () => {
    const db = await admin.databases.create({ slug: "shop", name: "Shop" });
    expect(db.slug).toBe("shop");
    expect((await admin.databases.list()).map((d) => d.slug)).toContain("shop");
    const updated = await admin.databases.update("shop", { cacheTtlMs: 0 });
    expect(updated.cacheTtlMs).toBe(0);
    await expect(admin.databases.create({ slug: "shop" })).rejects.toMatchObject({ status: 412 });
  });

  it("reads and writes keys, including keys with special characters", async () => {
    const shop = admin.db("shop");
    const e = await shop.set("carts/u 1/items?", { qty: 2 }, { ttl: 60, metadata: { v: 1 } });
    expect(e.version).toBe(1);
    expect(e.expiresAt).not.toBeNull();
    expect(await shop.get("carts/u 1/items?")).toEqual({ qty: 2 });
    expect(await shop.has("carts/u 1/items?")).toBe(true);
    expect(await shop.get("missing")).toBeNull();
    expect(await shop.has("missing")).toBe(false);
    expect(await shop.incr("stock/apple", 5)).toBe(5);
    expect(await shop.decr("stock/apple")).toBe(4);
    const u = await shop.update("carts/u 1/items?", { ttl: null });
    expect(u.expiresAt).toBeNull();
    expect(u.metadata).toEqual({ v: 1 });
  });

  it("enforces optimistic concurrency", async () => {
    const shop = admin.db("shop");
    await shop.set("doc", "v1", { ifNotExists: true });
    await expect(shop.set("doc", "x", { ifNotExists: true })).rejects.toMatchObject({ status: 412, code: "already_exists" });
    await expect(shop.set("doc", "x", { ifVersion: 5 })).rejects.toMatchObject({ status: 412, code: "version_mismatch" });
    await shop.set("doc", "v2", { ifVersion: 1 });
    await expect(shop.delete("doc", { ifVersion: 1 })).rejects.toBeInstanceOf(SheetKVError);
    expect(await shop.delete("doc", { ifVersion: 2 })).toBe(true);
    expect(await shop.delete("doc")).toBe(false);
  });

  it("supports ETags / conditional GET", async () => {
    await admin.db("shop").set("etag", 1);
    const res = await inProcessFetch("http://kv.test/api/v1/databases/shop/keys/etag", {
      headers: { authorization: `Bearer ${(admin as unknown as { opts: { apiKey: string } }).opts.apiKey}`, "if-none-match": '"1"' },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe('"1"');
  });

  it("lists, paginates, iterates and groups", async () => {
    const shop = admin.db("shop");
    await shop.setMany(Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`p/${String(i).padStart(2, "0")}`, i])));
    const page = await shop.list({ prefix: "p/", limit: 10 });
    expect(page.items).toHaveLength(10);
    expect(page.cursor).toBe("p/09");
    const all: number[] = [];
    for await (const e of shop.entries<number>({ prefix: "p/", pageSize: 7 })) all.push(e.value);
    expect(all).toEqual(Array.from({ length: 25 }, (_, i) => i));
    const f = await shop.folders("", "/");
    expect(f.folders.map((x) => x.prefix)).toEqual(expect.arrayContaining(["p/", "carts/", "stock/"]));
    const leaves = await shop.list({ delimiter: "/" });
    expect(leaves.items.every((i) => !i.key.includes("/"))).toBe(true);
  });

  it("runs transactions", async () => {
    const shop = admin.db("shop");
    await shop.transaction([
      { op: "set", key: "order/1", value: { total: 10 }, ifVersion: 0 },
      { op: "incr", key: "orders/count" },
    ]);
    await expect(
      shop.transaction([
        { op: "set", key: "order/2", value: {} },
        { op: "set", key: "order/1", value: {}, ifVersion: 0 },
      ]),
    ).rejects.toMatchObject({ code: "version_mismatch", status: 412 });
    expect(await shop.get("order/2", { consistent: true })).toBeNull();
    expect(await shop.getMany(["order/1", "orders/count", "nope"])).toEqual([{ total: 10 }, 1, null]);
  });

  it("enforces scopes over HTTP", async () => {
    const { token } = await createApiKey(owner, { name: "ro", scopes: ["db:shop:read:p/"] });
    const ro = new SheetKV({ url: "http://kv.test", apiKey: token, fetch: inProcessFetch, retries: 0 });
    expect(await ro.db("shop").get("p/01")).toBe(1);
    await expect(ro.db("shop").get("order/1")).rejects.toMatchObject({ status: 403 });
    await expect(ro.db("shop").set("p/01", 2)).rejects.toMatchObject({ status: 403 });
    await expect(ro.databases.create({ slug: "x" })).rejects.toMatchObject({ status: 403 });
    expect((await ro.me()).scopes).toEqual(["db:shop:read:p/"]);
    const bad = new SheetKV({ url: "http://kv.test", apiKey: "nope", fetch: inProcessFetch, retries: 0 });
    await expect(bad.me()).rejects.toMatchObject({ status: 401 });
  });

  it("validates input", async () => {
    const shop = admin.db("shop");
    await expect(shop.set("big", "x".repeat(50_000))).rejects.toMatchObject({ status: 413 });
    await expect(shop.batch([])).rejects.toMatchObject({ status: 400 });
    await expect(shop.set("k", 1, { ttl: -5 })).rejects.toMatchObject({ status: 400 });
  });

  it("compacts and deletes databases", async () => {
    await admin.db("shop").delete("stock/apple");
    const res = await admin.databases.compact("shop");
    expect(res.removedRows).toBeGreaterThanOrEqual(1);
    expect(await admin.db("shop").get("p/03")).toBe(3);
    await admin.databases.delete("shop", { purge: true });
    await expect(admin.db("shop").get("p/03")).rejects.toMatchObject({ status: 404, code: "database_not_found" });
  }, 15_000);
});
