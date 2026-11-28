import "server-only";
import { z } from "zod";
import { tables, type DatabaseRecord } from "@/lib/store/schema";
import { addSheetRequests, findSheet, invalidateSheetList, listSheets, randomSheetId } from "@/lib/store/registry";
import { getDriver } from "@/lib/sheets";
import { KvEngine, KV_COLUMN_COUNT, KV_HEADER } from "@/lib/kv/engine";
import { AppError } from "@/lib/errors";
import { newId } from "@/lib/auth/crypto";
import { canSeeDatabase } from "@/lib/auth/scopes";
import type { Principal } from "@/lib/auth/principal";
import { requireGlobal } from "./authz";
import { audit } from "./audit";

export const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
export const DEFAULT_CACHE_TTL_MS = 5_000;

export const createDatabaseSchema = z.object({
  slug: z
    .string()
    .trim()
    .regex(SLUG_RE, "Use 1–63 lowercase letters, digits, '-' or '_', starting with a letter or digit"),
  name: z.string().trim().max(100).optional(),
  description: z.string().trim().max(500).optional(),
  cacheTtlMs: z.number().int().min(0).max(600_000).optional(),
});

export const updateDatabaseSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(500).optional(),
  cacheTtlMs: z.number().int().min(0).max(600_000).optional(),
});

export interface DatabaseView {
  id: string;
  slug: string;
  name: string;
  description: string;
  cacheTtlMs: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  sheetTitle: string;
  sheetUrl: string;
}

export function toView(d: DatabaseRecord): DatabaseView {
  return {
    id: d.id,
    slug: d.slug,
    name: d.name || d.slug,
    description: d.description,
    cacheTtlMs: d.cache_ttl_ms,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
    createdBy: d.created_by,
    sheetTitle: d.sheet_title,
    sheetUrl: getDriver().spreadsheetUrl(d.sheet_id),
  };
}

// ------------------------------------------------------------------ engines

// Module scope (not globalThis) so dev hot-reloads pick up engine code changes.
const engines = new Map<string, KvEngine>();

export function engineFor(db: DatabaseRecord): KvEngine {
  let e = engines.get(db.id);
  const target = { id: db.id, sheetTitle: db.sheet_title, sheetId: db.sheet_id, cacheTtlMs: db.cache_ttl_ms };
  if (!e) {
    e = new KvEngine(target);
    engines.set(db.id, e);
  } else {
    e.target = target; // pick up settings changes
  }
  return e;
}

// -------------------------------------------------------------------- reads

/** Looks up a database by slug, falling back to a fresh read on cache miss. */
export async function findDatabase(slug: string): Promise<DatabaseRecord> {
  const t = await tables();
  let db = await t.databases.find((d) => d.slug === slug);
  if (!db) db = await t.databases.find((d) => d.slug === slug, { fresh: true });
  if (!db) throw new AppError("database_not_found", `Database "${slug}" not found`);
  return db;
}

export async function listDatabases(principal: Principal): Promise<DatabaseView[]> {
  const t = await tables();
  const all = await t.databases.all();
  return all
    .filter((d) => canSeeDatabase(principal.scopes, d.slug))
    .sort((a, b) => a.slug.localeCompare(b.slug))
    .map(toView);
}

export async function getDatabase(principal: Principal, slug: string): Promise<DatabaseView> {
  const db = await findDatabase(slug);
  if (!canSeeDatabase(principal.scopes, slug)) throw new AppError("database_not_found", `Database "${slug}" not found`);
  return toView(db);
}

export async function getDatabaseStats(principal: Principal, slug: string, consistent = false) {
  const db = await findDatabase(slug);
  if (!canSeeDatabase(principal.scopes, slug)) throw new AppError("database_not_found", `Database "${slug}" not found`);
  return engineFor(db).stats({ consistent });
}

// ------------------------------------------------------------------- writes

export async function createDatabase(
  principal: Principal,
  input: z.input<typeof createDatabaseSchema>,
  ip?: string,
): Promise<DatabaseView> {
  requireGlobal(principal, "databases:write");
  const data = createDatabaseSchema.parse(input);
  const t = await tables();
  const existing = await t.databases.find((d) => d.slug === data.slug, { fresh: true });
  if (existing) throw new AppError("already_exists", `A database named "${data.slug}" already exists`);

  const sheetTitle = `kv_${data.slug}`;
  const sheet = await findSheet(sheetTitle);
  let sheetId: number;
  if (sheet) {
    // Adopt an orphaned tab only if it looks like a KV tab.
    const [rows] = await getDriver().batchGet([`'${sheetTitle}'!A1:G1`]);
    const header = (rows[0] ?? []).map(String);
    if (!KV_HEADER.every((h, i) => header[i] === h)) {
      throw new AppError("conflict", `A tab named "${sheetTitle}" already exists in the spreadsheet`);
    }
    sheetId = sheet.sheetId;
  } else {
    sheetId = randomSheetId();
    await getDriver().batchUpdate(
      addSheetRequests({
        sheetId,
        title: sheetTitle,
        header: KV_HEADER,
        columnCount: KV_COLUMN_COUNT,
        extraHeaderCells: [{ columnIndex: 8, value: JSON.stringify({ generation: 0, lockUntil: 0 }) }],
      }),
    );
    invalidateSheetList();
  }

  const now = new Date().toISOString();
  const record: DatabaseRecord = {
    id: newId("db_"),
    slug: data.slug,
    name: data.name || data.slug,
    description: data.description ?? "",
    sheet_title: sheetTitle,
    sheet_id: sheetId,
    cache_ttl_ms: data.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,
    created_at: now,
    updated_at: now,
    created_by: principal.kind === "user" ? `user:${principal.username}` : `key:${principal.id}`,
  };
  await t.databases.insert(record, (rows) => {
    if (rows.some((r) => r.slug === data.slug)) {
      throw new AppError("already_exists", `A database named "${data.slug}" already exists`);
    }
  });
  await audit(principal, "database.create", data.slug, { name: record.name }, ip);
  return toView(record);
}

export async function updateDatabase(
  principal: Principal,
  slug: string,
  input: z.input<typeof updateDatabaseSchema>,
  ip?: string,
): Promise<DatabaseView> {
  requireGlobal(principal, "databases:write");
  const data = updateDatabaseSchema.parse(input);
  const db = await findDatabase(slug);
  const t = await tables();
  const next = await t.databases.update(db.id, {
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.description !== undefined ? { description: data.description } : {}),
    ...(data.cacheTtlMs !== undefined ? { cache_ttl_ms: data.cacheTtlMs } : {}),
    updated_at: new Date().toISOString(),
  });
  if (!next) throw new AppError("database_not_found", `Database "${slug}" not found`);
  engineFor(next);
  await audit(principal, "database.update", slug, data, ip);
  return toView(next);
}

/**
 * Deletes a database. By default the tab is renamed and hidden (recoverable
 * from the spreadsheet); `purge` permanently deletes the tab.
 */
export async function deleteDatabase(principal: Principal, slug: string, opts: { purge?: boolean } = {}, ip?: string) {
  requireGlobal(principal, "databases:write");
  const db = await findDatabase(slug);
  const t = await tables();
  const sheets = await listSheets(true);
  const sheet = sheets.find((s) => s.sheetId === db.sheet_id);
  if (sheet) {
    if (opts.purge) {
      await getDriver().batchUpdate([{ deleteSheet: { sheetId: db.sheet_id } }]);
    } else {
      const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
      await getDriver().batchUpdate([
        {
          updateSheetProperties: {
            properties: { sheetId: db.sheet_id, title: `${db.sheet_title}__deleted_${stamp}`, hidden: true },
            fields: "title,hidden",
          },
        },
      ]);
    }
    invalidateSheetList();
  }
  await t.databases.remove(db.id);
  engines.delete(db.id);
  await audit(principal, opts.purge ? "database.purge" : "database.delete", slug, null, ip);
}

export async function compactDatabase(principal: Principal, slug: string, ip?: string) {
  requireGlobal(principal, "databases:write");
  const db = await findDatabase(slug);
  const res = await engineFor(db).compact();
  await audit(principal, "database.compact", slug, res, ip);
  return res;
}

/** Spreadsheet-wide usage against Google's 10M cell limit. */
export async function spreadsheetUsage() {
  const sheets = await listSheets(true);
  const cells = sheets.reduce((n, s) => n + s.rowCount * s.columnCount, 0);
  return { tabs: sheets.length, cells, cellLimit: 10_000_000, url: getDriver().spreadsheetUrl() };
}

