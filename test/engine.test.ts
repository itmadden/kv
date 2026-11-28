import { beforeEach, describe, expect, it } from "vitest";
import { MemorySheetsDriver } from "@/lib/sheets/memory";
import { setDriver } from "@/lib/sheets";
import { KvEngine, KV_HEADER, KV_COLUMN_COUNT } from "@/lib/kv/engine";
import { addSheetRequests } from "@/lib/store/registry";

let driver: MemorySheetsDriver;
const SHEET_ID = 4242;
const target = { id: "db1", sheetTitle: "kv_test", sheetId: SHEET_ID, cacheTtlMs: 5000 };

beforeEach(async () => {
  driver = new MemorySheetsDriver();
  setDriver(driver);
  await driver.batchUpdate(
    addSheetRequests({ sheetId: SHEET_ID, title: "kv_test", header: KV_HEADER, columnCount: KV_COLUMN_COUNT }),
  );
});

describe("KvEngine", () => {
  it("sets, gets, versions and deletes", async () => {
    const kv = new KvEngine(target);
    const a = await kv.set("user:1", { name: "Ada" });
    expect(a?.version).toBe(1);
    const b = await kv.set("user:1", { name: "Ada L." });
    expect(b?.version).toBe(2);
    expect(b?.createdAt).toBe(a?.createdAt);
    expect((await kv.get("user:1"))?.value).toEqual({ name: "Ada L." });
    // A second instance sees the data from the sheet.
    const other = new KvEngine(target);
    expect((await other.get("user:1"))?.value).toEqual({ name: "Ada L." });
    expect(await kv.delete("user:1")).toBe(true);
    expect(await kv.get("user:1")).toBeNull();
    expect(await other.get("user:1", { consistent: true })).toBeNull();
    expect(await kv.delete("user:1")).toBe(false);
  });

  it("stores formula-looking strings literally and round-trips JSON types", async () => {
    const kv = new KvEngine(target);
    for (const v of ["=1+1", "'quoted", 0, -1.5, true, null, [1, "2", { a: 3 }], ""]) {
      await kv.set("k", v);
      expect((await new KvEngine(target).get("k"))?.value).toEqual(v);
    }
  });

  it("enforces compare-and-swap", async () => {
    const kv = new KvEngine(target);
    await kv.set("c", 1, { ifVersion: 0 });
    await expect(kv.set("c", 2, { ifVersion: 0 })).rejects.toMatchObject({ code: "version_mismatch" });
    await expect(kv.set("c", 2, { ifNotExists: true })).rejects.toMatchObject({ code: "already_exists" });
    await kv.set("c", 2, { ifVersion: 1 });
    await expect(kv.delete("c", { ifVersion: 1 })).rejects.toMatchObject({ code: "version_mismatch" });
    await expect(kv.set("missing", 1, { ifExists: true })).rejects.toMatchObject({ code: "not_found" });
  });

  it("group-commits concurrent writes into one batchUpdate", async () => {
    const kv = new KvEngine(target);
    let writes = 0;
    const orig = driver.batchUpdate.bind(driver);
    driver.batchUpdate = async (r) => {
      writes++;
      return orig(r);
    };
    await Promise.all(Array.from({ length: 50 }, (_, i) => kv.set(`k${i}`, i)));
    expect(writes).toBe(1);
    const res = await kv.list({ limit: 1000 });
    expect(res.items.length).toBe(50);
  });

  it("increments atomically within an instance", async () => {
    const kv = new KvEngine(target);
    await Promise.all(Array.from({ length: 20 }, () => kv.incr("counter")));
    expect((await kv.get("counter"))?.value).toBe(20);
    await kv.set("str", "x");
    await expect(kv.incr("str")).rejects.toMatchObject({ code: "not_a_number" });
  });

  it("aborts atomic batches when any precondition fails", async () => {
    const kv = new KvEngine(target);
    await kv.set("a", 1);
    const res = await kv.execute(
      [
        { op: "set", key: "b", value: 2 },
        { op: "set", key: "a", value: 3, ifVersion: 99 },
      ],
      { atomic: true },
    );
    expect(res.every((r) => !r.ok)).toBe(true);
    expect(await kv.get("b", { consistent: true })).toBeNull();
    expect((await kv.get("a"))?.value).toBe(1);
    // Non-atomic: independent results.
    const res2 = await kv.execute([
      { op: "set", key: "b", value: 2 },
      { op: "set", key: "a", value: 3, ifVersion: 99 },
    ]);
    expect(res2.map((r) => r.ok)).toEqual([true, false]);
  });

  it("expires keys and reuses their rows", async () => {
    const kv = new KvEngine(target);
    await kv.set("t", "bye", { expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(await kv.get("t")).toBeNull();
    const e = await kv.set("t", "hi");
    expect(e?.version).toBe(1);
    expect((await kv.list({})).items.map((i) => i.key)).toEqual(["t"]);
    const ttl = await kv.set("ttl", 1, { ttl: 60 });
    expect(ttl?.expiresAt).toBeTruthy();
    const kept = await kv.set("ttl", 2, { keepTtl: true });
    expect(kept?.expiresAt).toBe(ttl?.expiresAt);
    const cleared = await kv.set("ttl", 3);
    expect(cleared?.expiresAt).toBeNull();
  });

  it("resolves duplicate rows from cross-instance creation races", async () => {
    const a = new KvEngine(target);
    const b = new KvEngine(target);
    driver.latencyMs = 5;
    // Both instances read "missing" then append -> two rows for one key.
    await Promise.all([a.set("race", "from-a"), b.set("race", "from-b")]);
    driver.latencyMs = 0;
    const c = new KvEngine(target);
    const stats = await c.stats({ consistent: true });
    expect(stats.keys).toBe(1);
    const v = (await c.get("race"))?.value;
    expect(["from-a", "from-b"]).toContain(v);
    // Next write cleans up the loser.
    await c.set("race", "final");
    expect((await new KvEngine(target).stats({ consistent: true })).duplicates).toBe(0);
    expect((await new KvEngine(target).get("race"))?.value).toBe("final");
  });

  it("paginates and filters by prefix", async () => {
    const kv = new KvEngine(target);
    await kv.execute(
      ["a/1", "a/2", "a/3", "b/1", "a/10"].map((key) => ({ op: "set" as const, key, value: key })),
    );
    const p1 = await kv.list({ prefix: "a/", limit: 2 });
    expect(p1.items.map((i) => i.key)).toEqual(["a/1", "a/10"]);
    const p2 = await kv.list({ prefix: "a/", limit: 2, cursor: p1.cursor! });
    expect(p2.items.map((i) => i.key)).toEqual(["a/2", "a/3"]);
    expect(p2.cursor).toBeNull();
    const f = await kv.folders({ delimiter: "/" });
    expect(f.folders).toEqual([
      { prefix: "a/", count: 4 },
      { prefix: "b/", count: 1 },
    ]);
    const restricted = await kv.list({ allowedPrefixes: ["b/"] });
    expect(restricted.items.map((i) => i.key)).toEqual(["b/1"]);
  });

  it("compacts: removes expired, empty and duplicate rows and sorts", async () => {
    const kv = new KvEngine(target);
    await kv.execute(["z", "y", "x", "w"].map((key) => ({ op: "set" as const, key, value: 1 })));
    await kv.delete("y");
    await kv.set("x", 1, { expiresAt: new Date(Date.now() - 1).toISOString() });
    const before = await kv.stats({ consistent: true });
    expect(before.reclaimableRows).toBe(2);
    const res = await kv.compact();
    expect(res.after).toBe(2);
    const fresh = new KvEngine(target);
    const after = await fresh.stats({ consistent: true });
    expect(after.usedRows).toBe(2);
    expect(after.generation).toBe(1);
    expect((await fresh.list({})).items.map((i) => i.key)).toEqual(["w", "z"]);
    // Writes still work after compaction
    await fresh.set("a", 1);
    expect((await new KvEngine(target).list({})).items.map((i) => i.key)).toEqual(["a", "w", "z"]);
  }, 10_000);

  it("rejects oversize values", async () => {
    const kv = new KvEngine(target);
    await expect(kv.set("big", "x".repeat(60_000))).rejects.toMatchObject({ code: "payload_too_large" });
    await expect(kv.set("", 1)).rejects.toMatchObject({ code: "invalid_key" });
  });
});
