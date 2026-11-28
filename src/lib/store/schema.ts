import "server-only";
import { getDriver, isSheetsError, rowOf, type SheetsRequest } from "@/lib/sheets";
import { Table } from "./table";
import { addSheetRequests, invalidateSheetList, listSheets, randomSheetId } from "./registry";

export type Role = "owner" | "admin" | "viewer";

export interface UserRecord {
  id: string;
  username: string;
  password_hash: string;
  role: Role;
  /** AES-GCM encrypted TOTP secret */
  totp_secret: string;
  totp_enabled: boolean;
  totp_last_step: number;
  /** JSON array of sha256 hashes of unused recovery codes */
  recovery_codes: string[] | null;
  failed_attempts: number;
  locked_until: string;
  session_version: number;
  must_change_password: boolean;
  created_at: string;
  updated_at: string;
  last_login_at: string;
}

export interface PasskeyRecord {
  id: string;
  user_id: string;
  credential_id: string;
  public_key: string;
  counter: number;
  transports: string[] | null;
  device_type: string;
  backed_up: boolean;
  name: string;
  created_at: string;
  last_used_at: string;
}

export interface DatabaseRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  sheet_title: string;
  sheet_id: number;
  cache_ttl_ms: number;
  created_at: string;
  updated_at: string;
  created_by: string;
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  token_hash: string;
  scopes: string[] | null;
  created_by: string;
  created_at: string;
  expires_at: string;
  last_used_at: string;
  revoked_at: string;
}

export interface AuditRecord {
  id: string;
  ts: string;
  actor: string;
  action: string;
  target: string;
  ip: string;
  details: Record<string, unknown> | null;
}

export interface MetaRecord {
  id: string;
  value: string;
}

export const SCHEMA_VERSION = 1;

let cachedTables: ReturnType<typeof makeTables> | undefined;

function makeTables() {
  return {
    meta: new Table<MetaRecord>({ title: "_meta", columns: { id: "string", value: "string" }, cacheTtlMs: 60_000 }),
    users: new Table<UserRecord>({
      title: "_users",
      columns: {
        id: "string",
        username: "string",
        password_hash: "string",
        role: "string",
        totp_secret: "string",
        totp_enabled: "bool",
        totp_last_step: "number",
        recovery_codes: "json",
        failed_attempts: "number",
        locked_until: "string",
        session_version: "number",
        must_change_password: "bool",
        created_at: "string",
        updated_at: "string",
        last_login_at: "string",
      },
      cacheTtlMs: 15_000,
    }),
    passkeys: new Table<PasskeyRecord>({
      title: "_passkeys",
      columns: {
        id: "string",
        user_id: "string",
        credential_id: "string",
        public_key: "string",
        counter: "number",
        transports: "json",
        device_type: "string",
        backed_up: "bool",
        name: "string",
        created_at: "string",
        last_used_at: "string",
      },
      cacheTtlMs: 15_000,
    }),
    databases: new Table<DatabaseRecord>({
      title: "_databases",
      columns: {
        id: "string",
        slug: "string",
        name: "string",
        description: "string",
        sheet_title: "string",
        sheet_id: "number",
        cache_ttl_ms: "number",
        created_at: "string",
        updated_at: "string",
        created_by: "string",
      },
      cacheTtlMs: 15_000,
    }),
    apiKeys: new Table<ApiKeyRecord>({
      title: "_api_keys",
      columns: {
        id: "string",
        name: "string",
        token_hash: "string",
        scopes: "json",
        created_by: "string",
        created_at: "string",
        expires_at: "string",
        last_used_at: "string",
        revoked_at: "string",
      },
      cacheTtlMs: 10_000,
    }),
    audit: new Table<AuditRecord>({
      title: "_audit",
      columns: {
        id: "string",
        ts: "string",
        actor: "string",
        action: "string",
        target: "string",
        ip: "string",
        details: "json",
      },
      cacheTtlMs: 5_000,
    }),
  };
}

export type Tables = ReturnType<typeof makeTables>;

let schemaPromise: Promise<void> | null = null;

/**
 * Ensures all system tabs exist with up-to-date headers. Runs once per
 * instance (cheap: one metadata read when everything already exists).
 */
export function ensureSchema(): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = doEnsureSchema().catch((e) => {
      schemaPromise = null;
      throw e;
    });
  }
  return schemaPromise;
}

async function doEnsureSchema(attempt = 0): Promise<void> {
  const t = (cachedTables ??= makeTables());
  const sheets = await listSheets(true);
  const reqs: SheetsRequest[] = [];
  const headerChecks: { title: string; sheetId: number; header: string[]; columnCount: number }[] = [];
  for (const table of Object.values(t)) {
    const existing = sheets.find((s) => s.title === table.def.title);
    if (!existing) {
      reqs.push(...addSheetRequests({ sheetId: randomSheetId(), title: table.def.title, header: table.header }));
    } else {
      headerChecks.push({
        title: table.def.title,
        sheetId: existing.sheetId,
        header: table.header,
        columnCount: existing.columnCount,
      });
    }
  }
  const metaExists = sheets.some((s) => s.title === t.meta.def.title);
  if (headerChecks.length) {
    // Migrate headers if columns were added in a newer version of the app,
    // and check the _meta rows in the same read.
    const driver = getDriver();
    const ranges = headerChecks.map((h) => `'${h.title}'!1:1`);
    if (metaExists) ranges.push(`'${t.meta.def.title}'!A1:B`);
    const values = await driver.batchGet(ranges);
    headerChecks.forEach((h, i) => {
      const current = (values[i][0] ?? []).map(String);
      const matches = h.header.every((c, j) => current[j] === c);
      if (!matches) {
        if (h.columnCount < h.header.length) {
          reqs.push({
            appendDimension: { sheetId: h.sheetId, dimension: "COLUMNS", length: h.header.length - h.columnCount },
          });
        }
        reqs.push({
          updateCells: {
            start: { sheetId: h.sheetId, rowIndex: 0, columnIndex: 0 },
            rows: [rowOf(h.header)],
            fields: "userEnteredValue",
          },
        });
      }
    });
    if (metaExists) {
      const metaRows = values[values.length - 1];
      if (metaRows.some((r) => r?.[0] === "schema_version")) metaWritten = true;
    }
  }
  if (reqs.length) {
    try {
      await getDriver().batchUpdate(reqs);
    } catch (e) {
      // Another instance may have created the same tabs concurrently.
      invalidateSheetList();
      if (attempt < 2 && isSheetsError(e) && /already exists/i.test(e.message)) return doEnsureSchema(attempt + 1);
      throw e;
    }
    invalidateSheetList();
  }
  if (!metaWritten) {
    await t.meta.appendBlind([
      { id: "schema_version", value: String(SCHEMA_VERSION) },
      { id: "created_at", value: new Date().toISOString() },
    ]);
    metaWritten = true;
  }
}

let metaWritten = false;

/** Access system tables, ensuring the schema exists first. */
export async function tables(): Promise<Tables> {
  await ensureSchema();
  return (cachedTables ??= makeTables());
}

/** For tests: drop cached state. */
export function resetSchemaCache() {
  schemaPromise = null;
  metaWritten = false;
  cachedTables = undefined;
}
