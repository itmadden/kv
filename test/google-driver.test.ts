import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jwtVerify, importSPKI } from "jose";
import { GoogleSheetsDriver } from "@/lib/sheets/google";
import { MemorySheetsDriver } from "@/lib/sheets/memory";
import { setDriver } from "@/lib/sheets";
import { KvEngine, KV_COLUMN_COUNT, KV_HEADER } from "@/lib/kv/engine";
import { addSheetRequests } from "@/lib/store/registry";

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const SPREADSHEET = "sheet123";
const EMAIL = "kv@test.iam.gserviceaccount.com";

interface Call {
  method: string;
  url: URL;
  body: unknown;
}

/** A fake Google token + Sheets REST API backed by the in-memory driver. */
function fakeGoogle(backend: MemorySheetsDriver, opts: { failFirst?: number; failStatus?: number } = {}) {
  const calls: Call[] = [];
  let tokens = 0;
  let toFail = opts.failFirst ?? 0;
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ method, url, body });

    if (url.hostname === "oauth2.googleapis.com") {
      const form = new URLSearchParams(String(init?.body));
      expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
      const { payload } = await jwtVerify(form.get("assertion")!, await importSPKI(publicKey, "RS256"));
      expect(payload.iss).toBe(EMAIL);
      expect(payload.scope).toBe("https://www.googleapis.com/auth/spreadsheets");
      tokens++;
      return Response.json({ access_token: `tok${tokens}`, expires_in: 3600 });
    }

    expect(url.hostname).toBe("sheets.googleapis.com");
    expect((init?.headers as Record<string, string>).authorization).toMatch(/^Bearer tok\d+$/);
    if (toFail > 0) {
      toFail--;
      return new Response(JSON.stringify({ error: { message: "Quota exceeded" } }), { status: opts.failStatus ?? 429 });
    }
    const path = url.pathname;
    if (path === `/v4/spreadsheets/${SPREADSHEET}` && url.searchParams.get("fields") === "sheets.properties") {
      const sheets = await backend.listSheets();
      return Response.json({
        sheets: sheets.map((s) => ({
          properties: {
            sheetId: s.sheetId,
            title: s.title,
            index: s.index,
            gridProperties: { rowCount: s.rowCount, columnCount: s.columnCount },
          },
        })),
      });
    }
    if (path === `/v4/spreadsheets/${SPREADSHEET}/values:batchGet`) {
      expect(url.searchParams.get("valueRenderOption")).toBe("UNFORMATTED_VALUE");
      const ranges = url.searchParams.getAll("ranges");
      const values = await backend.batchGet(ranges);
      // Google omits `values` entirely for empty ranges.
      return Response.json({ valueRanges: values.map((v, i) => (v.length ? { range: ranges[i], values: v } : { range: ranges[i] })) });
    }
    if (path === `/v4/spreadsheets/${SPREADSHEET}:batchUpdate` && method === "POST") {
      const replies = await backend.batchUpdate((body as { requests: never[] }).requests);
      return Response.json({ spreadsheetId: SPREADSHEET, replies });
    }
    return new Response("not found", { status: 404 });
  });
  return { fetchMock, calls, tokenCount: () => tokens };
}

let backend: MemorySheetsDriver;
const realFetch = globalThis.fetch;

beforeEach(() => {
  backend = new MemorySheetsDriver();
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("GoogleSheetsDriver", () => {
  it("authenticates with a signed service-account JWT and caches the token", async () => {
    const g = fakeGoogle(backend);
    globalThis.fetch = g.fetchMock as never;
    const d = new GoogleSheetsDriver(SPREADSHEET, { clientEmail: EMAIL, privateKey });
    await d.listSheets();
    await d.listSheets();
    expect(g.tokenCount()).toBe(1);
  });

  it("retries rate-limited requests", async () => {
    const g = fakeGoogle(backend, { failFirst: 1, failStatus: 429 });
    globalThis.fetch = g.fetchMock as never;
    const d = new GoogleSheetsDriver(SPREADSHEET, { clientEmail: EMAIL, privateKey });
    expect(await d.listSheets()).toEqual([]);
    expect(g.calls.filter((c) => c.url.hostname === "sheets.googleapis.com").length).toBe(2);
  });

  it("does not retry client errors", async () => {
    const g = fakeGoogle(backend, { failFirst: 5, failStatus: 400 });
    globalThis.fetch = g.fetchMock as never;
    const d = new GoogleSheetsDriver(SPREADSHEET, { clientEmail: EMAIL, privateKey });
    await expect(d.listSheets()).rejects.toMatchObject({ name: "SheetsError", status: 400 });
  });

  it("runs the KV engine end-to-end over the REST protocol", async () => {
    const g = fakeGoogle(backend);
    globalThis.fetch = g.fetchMock as never;
    const d = new GoogleSheetsDriver(SPREADSHEET, { clientEmail: EMAIL, privateKey });
    setDriver(d);
    await d.batchUpdate(addSheetRequests({ sheetId: 77, title: "kv_x", header: KV_HEADER, columnCount: KV_COLUMN_COUNT }));
    const kv = new KvEngine({ id: "x", sheetTitle: "kv_x", sheetId: 77, cacheTtlMs: 0 });
    await kv.execute([
      { op: "set", key: "a", value: { n: 1 } },
      { op: "set", key: "b", value: "=SUM(1,2)" },
    ]);
    await kv.incr("c", 2);
    await kv.delete("a");
    expect(await kv.get("a")).toBeNull();
    expect((await kv.get("b"))?.value).toBe("=SUM(1,2)");
    expect((await kv.get("c"))?.value).toBe(2);
    // Writes are sent as typed cells, never as formulas.
    const writes = g.calls.filter((c) => c.url.pathname.endsWith(":batchUpdate"));
    const json = JSON.stringify(writes.map((w) => w.body));
    expect(json).toContain('"stringValue":"\\"=SUM(1,2)\\""');
    expect(json).not.toContain("formulaValue");
  });
});
