/**
 * Live integration test against a real Google spreadsheet.
 * Skipped unless KV_LIVE_TEST=1 (reads credentials from .env.local):
 *
 *   KV_LIVE_TEST=1 pnpm vitest run test/google-live.test.ts
 *
 * Works in a temporary tab which is deleted afterwards.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GoogleSheetsDriver } from "@/lib/sheets/google";
import { setDriver } from "@/lib/sheets";
import { KvEngine, KV_COLUMN_COUNT, KV_HEADER } from "@/lib/kv/engine";
import { addSheetRequests, randomSheetId } from "@/lib/store/registry";

const live = process.env.KV_LIVE_TEST === "1";

function loadEnv(): Record<string, string> {
  const file = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(file)) return {};
  return Object.fromEntries(
    fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
}

describe.skipIf(!live)("Google Sheets (live)", () => {
  let driver: GoogleSheetsDriver;
  const sheetId = randomSheetId();
  const title = `kv__livetest_${Date.now()}`;

  beforeAll(async () => {
    const env = loadEnv();
    const sa = JSON.parse(Buffer.from(env.GOOGLE_SERVICE_ACCOUNT_JSON, "base64").toString("utf8"));
    driver = new GoogleSheetsDriver(env.GOOGLE_SPREADSHEET_ID, { clientEmail: sa.client_email, privateKey: sa.private_key });
    setDriver(driver);
    await driver.batchUpdate(
      addSheetRequests({
        sheetId,
        title,
        header: KV_HEADER,
        columnCount: KV_COLUMN_COUNT,
        extraHeaderCells: [{ columnIndex: 8, value: JSON.stringify({ generation: 0, lockUntil: 0 }) }],
      }),
    );
  }, 30_000);

  afterAll(async () => {
    await driver?.batchUpdate([{ deleteSheet: { sheetId } }]).catch(() => undefined);
  });

  it("round-trips values, versions, CAS, TTL, deletes and compaction", async () => {
    const kv = new KvEngine({ id: "live", sheetTitle: title, sheetId, cacheTtlMs: 0 });
    const values: [string, unknown][] = [
      ["obj", { a: 1, nested: { b: [1, 2, "3"] } }],
      ["formula", "=1+1"],
      ["num", 12345678901234],
      ["neg", -0.5],
      ["bool", false],
      ["null", null],
      ["unicode", "héllo 🌍 \n newline"],
      ["date-like", "2024-01-01"],
      ["numeric-string", "007"],
    ];
    await kv.execute(values.map(([key, value]) => ({ op: "set" as const, key, value })));
    const fresh = new KvEngine({ id: "live2", sheetTitle: title, sheetId, cacheTtlMs: 0 });
    for (const [key, value] of values) expect((await fresh.get(key))?.value).toEqual(value);

    await expect(fresh.set("obj", 1, { ifVersion: 0 })).rejects.toMatchObject({ code: "version_mismatch" });
    expect((await fresh.set("obj", 2, { ifVersion: 1 }))?.version).toBe(2);
    expect(await fresh.incr("counter", 3)).toMatchObject({ value: 3 });
    await fresh.set("ttl", 1, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(await fresh.get("ttl")).toBeNull();
    expect(await fresh.delete("bool")).toBe(true);

    const stats = await fresh.stats({ consistent: true });
    expect(stats.keys).toBe(values.length); // -bool +counter
    expect(stats.reclaimableRows).toBe(2); // deleted row + expired key

    const res = await fresh.compact();
    expect(res.after).toBe(values.length);
    const after = new KvEngine({ id: "live3", sheetTitle: title, sheetId, cacheTtlMs: 0 });
    expect((await after.list({})).items.map((i) => i.key)).toEqual(
      [...values.map(([k]) => k).filter((k) => k !== "bool"), "counter"].sort(),
    );
    expect((await after.get("formula"))?.value).toBe("=1+1");
  }, 90_000);
});
