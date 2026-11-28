import {
  cellNumber,
  cellString,
  getDriver,
  quoteTitle,
  rowOf,
  columnLetter,
  type CellValue,
  type SheetsRequest,
} from "@/lib/sheets";
import { findSheet } from "./registry";
import { Mutex } from "@/lib/util/mutex";

export type ColumnType = "string" | "number" | "json" | "bool";

export interface TableDef<T extends { id: string }> {
  title: string;
  columns: { [K in keyof T & string]: ColumnType };
  /** How long reads may be served from the per-instance cache. */
  cacheTtlMs: number;
}

interface Located<T> {
  rowIndex: number; // 0-based sheet row, -1 if unknown (inserted since last fresh read)
  record: T;
}

/**
 * A small typed table stored in one tab of the spreadsheet. Used for system
 * data (users, API keys, databases, …). Reads are cached per instance; every
 * mutation re-reads the tab first so row positions are never stale.
 * Deleted rows are cleared rather than removed so row indices never shift.
 */
export class Table<T extends { id: string }> {
  private cache: { at: number; rows: Located<T>[] } | null = null;
  private loading: Promise<Located<T>[]> | null = null;
  private loadingStartedAt = 0;
  private readonly mutex = new Mutex();
  readonly columnNames: (keyof T & string)[];

  constructor(readonly def: TableDef<T>) {
    this.columnNames = Object.keys(def.columns) as (keyof T & string)[];
  }

  get header(): string[] {
    return this.columnNames;
  }

  private async sheetId(): Promise<number> {
    const s = await findSheet(this.def.title);
    if (!s) throw new Error(`System sheet ${this.def.title} is missing`);
    return s.sheetId;
  }

  private range(): string {
    return `${quoteTitle(this.def.title)}!A1:${columnLetter(this.columnNames.length - 1)}`;
  }

  private parse(row: CellValue[]): T | null {
    const id = cellString(row[0]);
    if (!id) return null;
    const out: Record<string, unknown> = {};
    this.columnNames.forEach((name, i) => {
      const t = this.def.columns[name];
      const v = row[i];
      if (t === "number") out[name] = cellNumber(v, 0);
      else if (t === "bool") out[name] = v === true || v === "TRUE" || v === "true" || v === 1 || v === "1";
      else if (t === "json") {
        const s = cellString(v);
        try {
          out[name] = s ? JSON.parse(s) : null;
        } catch {
          out[name] = null;
        }
      } else out[name] = cellString(v);
    });
    return out as T;
  }

  private serialize(record: T): (string | number | boolean | null)[] {
    return this.columnNames.map((name) => {
      const t = this.def.columns[name];
      const v = (record as Record<string, unknown>)[name];
      if (v === null || v === undefined) return null;
      if (t === "json") return JSON.stringify(v);
      if (t === "number") return Number(v);
      if (t === "bool") return v ? "TRUE" : "";
      return String(v);
    });
  }

  private async load(): Promise<Located<T>[]> {
    const startedAt = Date.now();
    const p = (async () => {
      const [rows] = await getDriver().batchGet([this.range()]);
      const out: Located<T>[] = [];
      for (let r = 1; r < rows.length; r++) {
        const rec = this.parse(rows[r] ?? []);
        if (rec) out.push({ rowIndex: r, record: rec });
      }
      this.cache = { at: Date.now(), rows: out };
      return out;
    })();
    this.loading = p;
    this.loadingStartedAt = startedAt;
    try {
      return await p;
    } finally {
      if (this.loading === p) this.loading = null;
    }
  }

  /** Returns a load that started no earlier than `since` (coalescing concurrent callers). */
  private async loadSince(since: number): Promise<Located<T>[]> {
    if (this.loading && this.loadingStartedAt >= since) return this.loading;
    return this.load();
  }

  async all(opts: { fresh?: boolean } = {}): Promise<T[]> {
    const now = Date.now();
    if (!opts.fresh && this.cache && now - this.cache.at < this.def.cacheTtlMs) {
      return this.cache.rows.map((r) => r.record);
    }
    if (!opts.fresh && this.loading) return (await this.loading).map((r) => r.record);
    return (await this.loadSince(now)).map((r) => r.record);
  }

  async get(id: string, opts: { fresh?: boolean } = {}): Promise<T | null> {
    return (await this.all(opts)).find((r) => r.id === id) ?? null;
  }

  async find(pred: (r: T) => boolean, opts: { fresh?: boolean } = {}): Promise<T | null> {
    return (await this.all(opts)).find(pred) ?? null;
  }

  invalidate() {
    this.cache = null;
  }

  /**
   * Inserts a record. `check` runs against a fresh read under the instance
   * mutex so it can enforce uniqueness constraints.
   */
  async insert(record: T, check?: (existing: T[]) => void): Promise<T> {
    return this.mutex.run(async () => {
      if (check) {
        const rows = await this.loadSince(Date.now());
        check(rows.map((r) => r.record));
      }
      const sheetId = await this.sheetId();
      await getDriver().batchUpdate([
        { appendCells: { sheetId, rows: [rowOf(this.serialize(record))], fields: "userEnteredValue" } },
      ]);
      if (this.cache) this.cache.rows.push({ rowIndex: -1, record });
      return record;
    });
  }

  /** Appends without reading first (for append-only logs). */
  async appendBlind(records: T[]): Promise<void> {
    if (!records.length) return;
    const sheetId = await this.sheetId();
    await getDriver().batchUpdate([
      { appendCells: { sheetId, rows: records.map((r) => rowOf(this.serialize(r))), fields: "userEnteredValue" } },
    ]);
    if (this.cache) for (const record of records) this.cache.rows.push({ rowIndex: -1, record });
  }

  async update(
    id: string,
    patch: Partial<T> | ((current: T, all: T[]) => Partial<T>),
  ): Promise<T | null> {
    return this.mutex.run(async () => {
      const rows = await this.loadSince(Date.now());
      const loc = rows.find((r) => r.record.id === id);
      if (!loc) return null;
      const delta = typeof patch === "function" ? patch(loc.record, rows.map((r) => r.record)) : patch;
      const next = { ...loc.record, ...delta, id: loc.record.id } as T;
      const sheetId = await this.sheetId();
      await getDriver().batchUpdate([
        {
          updateCells: {
            start: { sheetId, rowIndex: loc.rowIndex, columnIndex: 0 },
            rows: [rowOf(this.serialize(next))],
            fields: "userEnteredValue",
          },
        },
      ]);
      loc.record = next;
      return next;
    });
  }

  async remove(id: string): Promise<boolean> {
    return this.removeWhere((r) => r.id === id).then((n) => n > 0);
  }

  async removeWhere(pred: (r: T) => boolean): Promise<number> {
    return this.mutex.run(async () => {
      const rows = await this.loadSince(Date.now());
      const targets = rows.filter((r) => pred(r.record));
      if (!targets.length) return 0;
      const sheetId = await this.sheetId();
      const empty = rowOf(this.columnNames.map(() => null));
      await getDriver().batchUpdate(
        targets.map((t) => ({
          updateCells: {
            start: { sheetId, rowIndex: t.rowIndex, columnIndex: 0 },
            rows: [empty],
            fields: "userEnteredValue",
          },
        })),
      );
      if (this.cache) this.cache.rows = this.cache.rows.filter((r) => !targets.includes(r));
      return targets.length;
    });
  }

  /**
   * Rewrites the tab keeping only records matching `keep`, removing empty
   * rows. Records appended by other instances during the rewrite may be lost,
   * so use only for maintenance of append-mostly tables (e.g. the audit log).
   */
  async rewrite(keep: (r: T) => boolean): Promise<{ kept: number; removed: number }> {
    return this.mutex.run(async () => {
      const [rows] = await getDriver().batchGet([this.range()]);
      const records: T[] = [];
      let lastRow = 0;
      for (let r = 1; r < rows.length; r++) {
        const rec = this.parse(rows[r] ?? []);
        if (!rec) continue;
        lastRow = r;
        records.push(rec);
      }
      const kept = records.filter(keep);
      const sheetId = await this.sheetId();
      const empty = rowOf(this.columnNames.map(() => null));
      const requests: SheetsRequest[] = [];
      if (kept.length) {
        requests.push({
          updateCells: {
            start: { sheetId, rowIndex: 1, columnIndex: 0 },
            rows: kept.map((k) => rowOf(this.serialize(k))),
            fields: "userEnteredValue",
          },
        });
      } else if (lastRow >= 1) {
        requests.push({ updateCells: { start: { sheetId, rowIndex: 1, columnIndex: 0 }, rows: [empty], fields: "userEnteredValue" } });
      }
      // Keep at least one non-frozen row (Google rejects deleting them all).
      const start = 1 + Math.max(kept.length, 1);
      if (lastRow + 1 > start) {
        requests.push({ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: start, endIndex: lastRow + 1 } } });
      }
      if (requests.length) await getDriver().batchUpdate(requests);
      this.cache = null;
      return { kept: kept.length, removed: records.length - kept.length };
    });
  }
}
