import {
  cellNumber,
  cellString,
  getDriver,
  quoteTitle,
  rowOf,
  type CellValue,
  type RowData,
  type SheetsRequest,
} from "@/lib/sheets";
import { AppError } from "@/lib/errors";
import { sleep } from "@/lib/util/mutex";

/*
 * Storage layout of a database tab
 * --------------------------------
 *   Row 1:  key | value | version | created_at | updated_at | expires_at | metadata | (H empty) | I1 = control JSON
 *   Row 2+: one row per key. `value` and `metadata` are JSON text.
 *
 * Concurrency model
 * -----------------
 * - Reads are served from a per-instance snapshot of the whole tab (one API
 *   read), cached for `cacheTtlMs`. `consistent: true` forces a fresh read.
 * - Writes are queued and group-committed: every flush does one fresh read and
 *   then ONE atomic `spreadsheets.batchUpdate` containing all queued writes.
 *   New keys use `appendCells` (serialized server-side, so concurrent
 *   instances never clobber each other's new rows); existing keys use
 *   `updateCells` on their row; deletes clear the row (rows never shift).
 * - If two instances race to create the same key, both rows survive; readers
 *   pick the winner deterministically (highest version, then updated_at, then
 *   row) and the next write clears the losers.
 * - Compaction (which shifts rows) takes a lease in the control cell; writers
 *   wait for the lease, and refuse to write from a read older than 1.5s.
 */

export const KV_HEADER = ["key", "value", "version", "created_at", "updated_at", "expires_at", "metadata"];
const NUM_COLS = KV_HEADER.length;
const CONTROL_COL = 8; // column I
export const KV_COLUMN_COUNT = CONTROL_COL + 1;

export const LIMITS = {
  keyLength: 1024,
  valueChars: 49_000, // Google Sheets cell limit is 50,000 characters
  metadataChars: 4_000,
  batchOps: 500,
  listLimit: 1000,
};

export interface KvEntry {
  key: string;
  value: unknown;
  version: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  metadata: Record<string, unknown> | null;
}

export interface KvEntryInfo extends Omit<KvEntry, "value"> {
  size: number;
}

interface StoredRow {
  row: number; // 0-based sheet row index; -1 if unknown (appended since last fresh read)
  key: string;
  raw: string; // JSON text of the value
  version: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  metadata: string;
}

interface Control {
  generation: number;
  lockUntil: number;
  lockOwner?: string;
}

interface Snapshot {
  loadedAt: number;
  control: Control;
  rows: Map<string, StoredRow>; // winner per key (may be expired)
  dupes: StoredRow[];
  emptyRows: number;
  lastRow: number;
  sortedKeys: string[] | null;
}

export type KvOp =
  | { op: "get"; key: string }
  | {
      op: "set";
      key: string;
      value: unknown;
      ttl?: number | null; // seconds; null = no expiry
      expiresAt?: string | null;
      keepTtl?: boolean;
      metadata?: Record<string, unknown> | null;
      ifVersion?: number; // 0 = must not exist
      ifNotExists?: boolean;
      ifExists?: boolean;
    }
  | {
      op: "update";
      key: string;
      ttl?: number | null;
      expiresAt?: string | null;
      metadata?: Record<string, unknown> | null;
      ifVersion?: number;
    }
  | { op: "delete"; key: string; ifVersion?: number }
  | { op: "incr"; key: string; by?: number; ttl?: number | null; ifVersion?: number };

export type KvOpResult =
  | { ok: true; op: KvOp["op"]; key: string; entry: KvEntry | null; deleted?: boolean }
  | { ok: false; op: KvOp["op"]; key: string; error: { code: string; message: string } };

interface Unit {
  ops: KvOp[];
  atomic: boolean;
  resolve: (r: KvOpResult[]) => void;
  reject: (e: unknown) => void;
}

const WRITE_READ_MAX_AGE_MS = 1500;
const COMPACTION_LEASE_MS = 20_000;
const COMPACTION_SETTLE_MS = 2_000;

export function validateKey(key: unknown): string {
  if (typeof key !== "string" || key.length === 0) throw new AppError("invalid_key", "Key must be a non-empty string");
  if (key.length > LIMITS.keyLength) throw new AppError("invalid_key", `Key exceeds ${LIMITS.keyLength} characters`);
  if (/[\u0000-\u001f\u007f]/.test(key)) throw new AppError("invalid_key", "Key must not contain control characters");
  return key;
}

function encodeValue(value: unknown): string {
  if (value === undefined) throw new AppError("invalid_value", "Value is required");
  let raw: string;
  try {
    raw = JSON.stringify(value);
  } catch {
    throw new AppError("invalid_value", "Value must be JSON-serializable");
  }
  if (raw.length > LIMITS.valueChars) {
    throw new AppError(
      "payload_too_large",
      `Serialized value is ${raw.length} characters; the maximum is ${LIMITS.valueChars} (Google Sheets cell limit)`,
    );
  }
  return raw;
}

function encodeMetadata(m: Record<string, unknown> | null | undefined): string {
  if (m === null || m === undefined) return "";
  if (typeof m !== "object" || Array.isArray(m)) throw new AppError("invalid_value", "metadata must be an object");
  const raw = JSON.stringify(m);
  if (raw.length > LIMITS.metadataChars) {
    throw new AppError("payload_too_large", `metadata exceeds ${LIMITS.metadataChars} characters`);
  }
  return raw === "{}" ? "" : raw;
}

function resolveExpiry(opts: { ttl?: number | null; expiresAt?: string | null }, now: number): string | undefined {
  if (opts.ttl !== undefined) {
    if (opts.ttl === null || opts.ttl === 0) return "";
    if (typeof opts.ttl !== "number" || !Number.isFinite(opts.ttl) || opts.ttl < 0) {
      throw new AppError("bad_request", "ttl must be a positive number of seconds");
    }
    return new Date(now + opts.ttl * 1000).toISOString();
  }
  if (opts.expiresAt !== undefined) {
    if (opts.expiresAt === null || opts.expiresAt === "") return "";
    const t = Date.parse(opts.expiresAt);
    if (Number.isNaN(t)) throw new AppError("bad_request", "expiresAt must be an ISO 8601 timestamp");
    return new Date(t).toISOString();
  }
  return undefined;
}

function isExpired(r: StoredRow, now: number): boolean {
  return !!r.expiresAt && Date.parse(r.expiresAt) <= now;
}

function toEntry(r: StoredRow): KvEntry {
  let value: unknown = null;
  try {
    value = r.raw === "" ? null : JSON.parse(r.raw);
  } catch {
    value = r.raw; // hand-edited cell that isn't JSON: surface as a string
  }
  let metadata: Record<string, unknown> | null = null;
  if (r.metadata) {
    try {
      metadata = JSON.parse(r.metadata);
    } catch {
      metadata = null;
    }
  }
  return {
    key: r.key,
    value,
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    expiresAt: r.expiresAt || null,
    metadata,
  };
}

function toInfo(r: StoredRow): KvEntryInfo {
  const { value: _v, ...rest } = toEntry(r);
  void _v;
  return { ...rest, size: r.raw.length };
}

function rowValues(r: StoredRow): RowData {
  return rowOf([r.key, r.raw, r.version, r.createdAt, r.updatedAt, r.expiresAt || null, r.metadata || null]);
}

const EMPTY_ROW: RowData = rowOf(new Array(NUM_COLS).fill(null));

function isWinner(a: StoredRow, b: StoredRow): boolean {
  if (a.version !== b.version) return a.version > b.version;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt;
  return a.row > b.row;
}

export interface EngineTarget {
  id: string;
  sheetTitle: string;
  sheetId: number;
  cacheTtlMs: number;
}

export class KvEngine {
  private snapshot: Snapshot | null = null;
  private loading: Promise<Snapshot> | null = null;
  private loadingStartedAt = 0;
  private queue: Unit[] = [];
  private flushing: Promise<void> | null = null;
  private readonly instanceId = Math.random().toString(36).slice(2);

  constructor(public target: EngineTarget) {}

  private get range() {
    return `${quoteTitle(this.target.sheetTitle)}!A1:I`;
  }

  // ---------------------------------------------------------------- loading

  private parse(rows: CellValue[][]): Snapshot {
    let control: Control = { generation: 0, lockUntil: 0 };
    const controlRaw = cellString(rows[0]?.[CONTROL_COL]);
    if (controlRaw) {
      try {
        control = { generation: 0, lockUntil: 0, ...JSON.parse(controlRaw) };
      } catch {
        /* ignore malformed control cell */
      }
    }
    const map = new Map<string, StoredRow>();
    const dupes: StoredRow[] = [];
    let lastRow = 0;
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r] ?? [];
      const key = cellString(row[0]);
      if (!key) continue;
      lastRow = r;
      const rawCell = row[1];
      const stored: StoredRow = {
        row: r,
        key,
        // Hand-entered numbers/bools come back typed; JSON-encode them.
        raw: typeof rawCell === "string" ? rawCell : rawCell === undefined || rawCell === null ? "null" : JSON.stringify(rawCell),
        version: Math.max(1, Math.floor(cellNumber(row[2], 1))),
        createdAt: cellString(row[3]),
        updatedAt: cellString(row[4]),
        expiresAt: cellString(row[5]),
        metadata: cellString(row[6]),
      };
      const existing = map.get(key);
      if (!existing) map.set(key, stored);
      else if (isWinner(stored, existing)) {
        dupes.push(existing);
        map.set(key, stored);
      } else dupes.push(stored);
    }
    // Trailing empty rows are not returned by the API; count only interior gaps.
    const emptyRows = Math.max(0, lastRow - map.size - dupes.length);
    return { loadedAt: Date.now(), control, rows: map, dupes, emptyRows, lastRow, sortedKeys: null };
  }

  private load(): Promise<Snapshot> {
    const startedAt = Date.now();
    const p = getDriver()
      .batchGet([this.range])
      .then(([rows]) => {
        const snap = this.parse(rows);
        this.snapshot = snap;
        return snap;
      });
    this.loading = p;
    this.loadingStartedAt = startedAt;
    p.finally(() => {
      if (this.loading === p) this.loading = null;
    }).catch(() => undefined);
    return p;
  }

  /** A snapshot loaded by a read that started at/after `since`. */
  private loadSince(since: number): Promise<Snapshot> {
    if (this.loading && this.loadingStartedAt >= since) return this.loading;
    return this.load();
  }

  async read(opts: { consistent?: boolean } = {}): Promise<Snapshot> {
    const now = Date.now();
    const s = this.snapshot;
    if (!opts.consistent && s && now - s.loadedAt < this.target.cacheTtlMs) return s;
    if (!opts.consistent && this.loading) return this.loading;
    return this.loadSince(now);
  }

  invalidate() {
    this.snapshot = null;
  }

  // ------------------------------------------------------------------ reads

  async get(key: string, opts: { consistent?: boolean } = {}): Promise<KvEntry | null> {
    validateKey(key);
    const snap = await this.read(opts);
    const r = snap.rows.get(key);
    if (!r || isExpired(r, Date.now())) return null;
    return toEntry(r);
  }

  async getMany(keys: string[], opts: { consistent?: boolean } = {}): Promise<(KvEntry | null)[]> {
    keys.forEach(validateKey);
    const snap = await this.read(opts);
    const now = Date.now();
    return keys.map((k) => {
      const r = snap.rows.get(k);
      return r && !isExpired(r, now) ? toEntry(r) : null;
    });
  }

  async list(opts: {
    prefix?: string;
    cursor?: string; // exclusive: return keys > cursor
    limit?: number;
    values?: boolean;
    consistent?: boolean;
    allowedPrefixes?: string[] | null; // null = unrestricted
    /** Only return keys with no further delimiter after the prefix ("files in this folder"). */
    delimiter?: string;
  }): Promise<{ items: (KvEntry | KvEntryInfo)[]; cursor: string | null }> {
    const snap = await this.read({ consistent: opts.consistent });
    if (!snap.sortedKeys) snap.sortedKeys = [...snap.rows.keys()].sort(compareKeys);
    const now = Date.now();
    const prefix = opts.prefix ?? "";
    const limit = Math.min(Math.max(1, opts.limit ?? 100), LIMITS.listLimit);
    const keys = snap.sortedKeys;
    // Binary search the start position.
    const startKey = opts.cursor && opts.cursor >= prefix ? opts.cursor : prefix;
    let lo = 0;
    let hi = keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compareKeys(keys[mid], startKey) < 0) lo = mid + 1;
      else hi = mid;
    }
    const items: (KvEntry | KvEntryInfo)[] = [];
    let hasMore = false;
    for (let i = lo; i < keys.length; i++) {
      const k = keys[i];
      if (!k.startsWith(prefix)) break;
      if (opts.cursor && compareKeys(k, opts.cursor) <= 0) continue;
      if (opts.allowedPrefixes && !opts.allowedPrefixes.some((p) => k.startsWith(p))) continue;
      if (opts.delimiter && k.slice(prefix.length).includes(opts.delimiter)) continue;
      const r = snap.rows.get(k);
      if (!r || isExpired(r, now)) continue;
      if (items.length === limit) {
        hasMore = true;
        break;
      }
      items.push(opts.values ? toEntry(r) : toInfo(r));
    }
    return { items, cursor: hasMore ? items[items.length - 1].key : null };
  }

  /**
   * Groups keys by the next path segment after `prefix` (like S3 "folders"),
   * for the explorer's tree view.
   */
  async folders(opts: { prefix?: string; delimiter: string; consistent?: boolean; allowedPrefixes?: string[] | null }) {
    const snap = await this.read({ consistent: opts.consistent });
    const prefix = opts.prefix ?? "";
    const now = Date.now();
    const groups = new Map<string, number>();
    let leaves = 0;
    for (const [k, r] of snap.rows) {
      if (!k.startsWith(prefix) || isExpired(r, now)) continue;
      if (opts.allowedPrefixes && !opts.allowedPrefixes.some((p) => k.startsWith(p))) continue;
      const rest = k.slice(prefix.length);
      const idx = rest.indexOf(opts.delimiter);
      if (idx >= 0) {
        const folder = prefix + rest.slice(0, idx + opts.delimiter.length);
        groups.set(folder, (groups.get(folder) ?? 0) + 1);
      } else leaves++;
    }
    return {
      folders: [...groups.entries()].sort((a, b) => compareKeys(a[0], b[0])).map(([p, count]) => ({ prefix: p, count })),
      leafCount: leaves,
    };
  }

  async stats(opts: { consistent?: boolean } = {}) {
    const snap = await this.read(opts);
    const now = Date.now();
    let live = 0;
    let expired = 0;
    let bytes = 0;
    for (const r of snap.rows.values()) {
      if (isExpired(r, now)) expired++;
      else {
        live++;
        bytes += r.key.length + r.raw.length + r.metadata.length;
      }
    }
    return {
      keys: live,
      expired,
      duplicates: snap.dupes.length,
      emptyRows: snap.emptyRows,
      usedRows: snap.lastRow,
      bytes,
      generation: snap.control.generation,
      compacting: snap.control.lockUntil > now,
      loadedAt: new Date(snap.loadedAt).toISOString(),
      reclaimableRows: expired + snap.dupes.length + snap.emptyRows,
    };
  }

  // ----------------------------------------------------------------- writes

  /** Executes a list of ops. Reads-only batches are served from the snapshot. */
  async execute(ops: KvOp[], opts: { atomic?: boolean; consistent?: boolean } = {}): Promise<KvOpResult[]> {
    if (ops.length === 0) return [];
    if (ops.length > LIMITS.batchOps) throw new AppError("bad_request", `A batch may contain at most ${LIMITS.batchOps} operations`);
    for (const op of ops) validateKey(op.key);
    if (ops.every((o) => o.op === "get")) {
      const entries = await this.getMany(ops.map((o) => o.key), { consistent: opts.consistent });
      return ops.map((o, i) => ({ ok: true as const, op: o.op, key: o.key, entry: entries[i] }));
    }
    // Validate payloads up-front so a bad op never reaches the queue.
    for (const op of ops) {
      if (op.op === "set") encodeValue(op.value);
      if ((op.op === "set" || op.op === "update") && op.metadata !== undefined) encodeMetadata(op.metadata);
    }
    return new Promise<KvOpResult[]>((resolve, reject) => {
      this.queue.push({ ops, atomic: !!opts.atomic, resolve, reject });
      this.scheduleFlush();
    });
  }

  async set(key: string, value: unknown, opts: Omit<Extract<KvOp, { op: "set" }>, "op" | "key" | "value"> = {}) {
    return unwrap((await this.execute([{ op: "set", key, value, ...opts }]))[0]);
  }

  async delete(key: string, opts: { ifVersion?: number } = {}) {
    const r = (await this.execute([{ op: "delete", key, ...opts }]))[0];
    unwrap(r);
    return r.ok ? !!r.deleted : false;
  }

  async incr(key: string, by = 1, opts: { ttl?: number | null; ifVersion?: number } = {}) {
    return unwrap((await this.execute([{ op: "incr", key, by, ...opts }]))[0]);
  }

  private scheduleFlush() {
    if (this.flushing) return;
    this.flushing = (async () => {
      // Tiny window so concurrent requests in this instance share one commit.
      await sleep(3);
      while (this.queue.length) {
        const units = this.queue.splice(0);
        try {
          await this.flush(units);
        } catch (e) {
          this.invalidate();
          for (const u of units) u.reject(e);
        }
      }
    })().finally(() => {
      this.flushing = null;
      if (this.queue.length) this.scheduleFlush();
    });
  }

  private async freshForWrite(): Promise<Snapshot> {
    for (let attempt = 0; attempt < 6; attempt++) {
      const snap = await this.loadSince(Date.now());
      const now = Date.now();
      if (snap.control.lockUntil > now && snap.control.lockOwner !== this.instanceId) {
        await sleep(Math.min(snap.control.lockUntil - now, 3000) + 50);
        continue;
      }
      return snap;
    }
    throw new AppError("unavailable", "Database is being compacted; try again shortly");
  }

  private async flush(units: Unit[]): Promise<void> {
    const snap = await this.freshForWrite();
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    // Working view: key -> row (null = deleted in this flush)
    const working = new Map<string, StoredRow | null>();
    const lookup = (k: string): StoredRow | null => {
      if (working.has(k)) return working.get(k)!;
      const r = snap.rows.get(k);
      return r ?? null;
    };
    const live = (r: StoredRow | null) => (r && !isExpired(r, now) ? r : null);

    const unitResults: KvOpResult[][] = [];
    for (const unit of units) {
      const staged = new Map<string, StoredRow | null>();
      const get = (k: string) => (staged.has(k) ? staged.get(k)! : lookup(k));
      const results: KvOpResult[] = [];
      let failed = false;

      for (const op of unit.ops) {
        const res = applyOp(op, get, live, now, nowIso);
        results.push(res.result);
        if (!res.result.ok) {
          failed = true;
          if (unit.atomic) break;
          continue;
        }
        if (res.write !== undefined) staged.set(op.key, res.write);
      }

      if (unit.atomic && failed) {
        const firstErr = results.find((r) => !r.ok);
        unitResults.push(
          unit.ops.map((op, i) =>
            results[i] && !results[i].ok
              ? results[i]
              : {
                  ok: false as const,
                  op: op.op,
                  key: op.key,
                  error: {
                    code: "aborted",
                    message: `Transaction aborted: ${firstErr && !firstErr.ok ? firstErr.error.message : "an operation failed"}`,
                  },
                },
          ),
        );
        continue;
      }
      for (const [k, v] of staged) working.set(k, v);
      unitResults.push(results);
    }

    // Build one atomic batchUpdate.
    const sheetId = this.target.sheetId;
    const requests: SheetsRequest[] = [];
    const appended: StoredRow[] = [];
    for (const [key, next] of working) {
      const prev = snap.rows.get(key);
      if (next === null) {
        if (prev) requests.push(updateRow(sheetId, prev.row, EMPTY_ROW));
      } else if (prev) {
        requests.push(updateRow(sheetId, prev.row, rowValues(next)));
      } else {
        appended.push(next);
      }
    }
    // Opportunistically clear rows that lost a creation race.
    for (const d of snap.dupes) requests.push(updateRow(sheetId, d.row, EMPTY_ROW));
    if (appended.length) {
      requests.push({ appendCells: { sheetId, rows: appended.map(rowValues), fields: "userEnteredValue" } });
    }

    if (requests.length) {
      if (Date.now() - snap.loadedAt > WRITE_READ_MAX_AGE_MS) {
        // Our view may predate a compaction lease; re-validate before writing.
        const again = await this.freshForWrite();
        if (again.control.generation !== snap.control.generation) {
          // Rows may have moved. Retry the whole flush against the new layout.
          return this.flush(units);
        }
      }
      await getDriver().batchUpdate(requests);
    }

    // Apply to the cached snapshot (read-your-writes within this instance).
    const s = this.snapshot === snap ? snap : (this.snapshot ?? snap);
    for (const [key, next] of working) {
      const prev = s.rows.get(key);
      if (next === null) s.rows.delete(key);
      else s.rows.set(key, { ...next, row: prev ? prev.row : -1 });
    }
    s.dupes = [];
    s.sortedKeys = null;
    this.snapshot = s;

    units.forEach((u, i) => u.resolve(unitResults[i]));
  }

  // ------------------------------------------------------------- compaction

  /**
   * Rewrites the tab: drops expired keys, duplicate and empty rows, and sorts
   * keys. Takes a lease so concurrent writers on other instances pause.
   */
  async compact(): Promise<{ before: number; after: number; removedRows: number }> {
    // Drain our own queue first.
    while (this.flushing) await this.flushing;
    const sheetId = this.target.sheetId;
    const initial = await this.freshForWrite();
    const lease: Control = {
      generation: initial.control.generation,
      lockUntil: Date.now() + COMPACTION_LEASE_MS,
      lockOwner: this.instanceId,
    };
    await getDriver().batchUpdate([controlRequest(sheetId, lease)]);
    try {
      await sleep(COMPACTION_SETTLE_MS);
      const snap = await this.loadSince(Date.now());
      if (snap.control.lockOwner !== this.instanceId) {
        throw new AppError("conflict", "Another compaction is in progress");
      }
      const now = Date.now();
      const liveRows = [...snap.rows.values()]
        .filter((r) => !isExpired(r, now))
        .sort((a, b) => compareKeys(a.key, b.key));
      const requests: SheetsRequest[] = [];
      if (liveRows.length) {
        requests.push({
          updateCells: {
            start: { sheetId, rowIndex: 1, columnIndex: 0 },
            rows: liveRows.map(rowValues),
            fields: "userEnteredValue",
          },
        });
      } else if (snap.lastRow >= 1) {
        requests.push(updateRow(sheetId, 1, EMPTY_ROW));
      }
      // Keep at least one non-frozen row; delete everything after the live set.
      const keep = Math.max(liveRows.length, 1);
      const start = 1 + keep;
      const end = snap.lastRow + 1;
      if (end > start) {
        requests.push({ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: start, endIndex: end } } });
      }
      requests.push(controlRequest(sheetId, { generation: snap.control.generation + 1, lockUntil: 0 }));
      await getDriver().batchUpdate(requests);
      this.invalidate();
      return { before: snap.lastRow, after: liveRows.length, removedRows: Math.max(0, snap.lastRow - liveRows.length) };
    } catch (e) {
      // Release the lease on failure.
      await getDriver()
        .batchUpdate([controlRequest(sheetId, { generation: initial.control.generation, lockUntil: 0 })])
        .catch(() => undefined);
      this.invalidate();
      throw e;
    }
  }
}

function updateRow(sheetId: number, rowIndex: number, row: RowData): SheetsRequest {
  return { updateCells: { start: { sheetId, rowIndex, columnIndex: 0 }, rows: [row], fields: "userEnteredValue" } };
}

function controlRequest(sheetId: number, control: Control): SheetsRequest {
  return {
    updateCells: {
      start: { sheetId, rowIndex: 0, columnIndex: CONTROL_COL },
      rows: [rowOf([JSON.stringify(control)])],
      fields: "userEnteredValue",
    },
  };
}

export function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function unwrap(r: KvOpResult): KvEntry | null {
  if (!r.ok) {
    const code = r.error.code;
    const known = ["version_mismatch", "already_exists", "not_found", "not_a_number", "bad_request"] as const;
    throw new AppError(
      (known as readonly string[]).includes(code) ? (code as (typeof known)[number]) : "conflict",
      r.error.message,
    );
  }
  return r.entry;
}

function fail(op: KvOp, code: string, message: string): { result: KvOpResult; write?: undefined } {
  return { result: { ok: false, op: op.op, key: op.key, error: { code, message } } };
}

function checkVersion(op: KvOp & { ifVersion?: number }, current: StoredRow | null) {
  if (op.ifVersion === undefined) return null;
  const v = current ? current.version : 0;
  if (v !== op.ifVersion) {
    return fail(op, "version_mismatch", `Expected version ${op.ifVersion} but current version is ${v}`);
  }
  return null;
}

/** Pure function: applies one op against the current view. */
function applyOp(
  op: KvOp,
  get: (k: string) => StoredRow | null,
  live: (r: StoredRow | null) => StoredRow | null,
  now: number,
  nowIso: string,
): { result: KvOpResult; write?: StoredRow | null } {
  const raw = get(op.key);
  const current = live(raw);
  switch (op.op) {
    case "get":
      return { result: { ok: true, op: op.op, key: op.key, entry: current ? toEntry(current) : null } };

    case "set": {
      const vErr = checkVersion(op, current);
      if (vErr) return vErr;
      if (op.ifNotExists && current) return fail(op, "already_exists", `Key "${op.key}" already exists`);
      if (op.ifExists && !current) return fail(op, "not_found", `Key "${op.key}" does not exist`);
      const expiry = resolveExpiry(op, now);
      const next: StoredRow = {
        row: raw?.row ?? -1,
        key: op.key,
        raw: encodeValue(op.value),
        version: current ? current.version + 1 : 1,
        createdAt: current ? current.createdAt : nowIso,
        updatedAt: nowIso,
        expiresAt: expiry !== undefined ? expiry : op.keepTtl && current ? current.expiresAt : "",
        metadata:
          op.metadata !== undefined ? encodeMetadata(op.metadata) : current ? current.metadata : "",
      };
      return { result: { ok: true, op: op.op, key: op.key, entry: toEntry(next) }, write: next };
    }

    case "update": {
      if (!current) return fail(op, "not_found", `Key "${op.key}" does not exist`);
      const vErr = checkVersion(op, current);
      if (vErr) return vErr;
      const expiry = resolveExpiry(op, now);
      const next: StoredRow = {
        ...current,
        version: current.version + 1,
        updatedAt: nowIso,
        expiresAt: expiry !== undefined ? expiry : current.expiresAt,
        metadata: op.metadata !== undefined ? encodeMetadata(op.metadata) : current.metadata,
      };
      return { result: { ok: true, op: op.op, key: op.key, entry: toEntry(next) }, write: next };
    }

    case "delete": {
      const vErr = checkVersion(op, current);
      if (vErr) return vErr;
      // Clearing an expired row is still useful housekeeping.
      return {
        result: { ok: true, op: op.op, key: op.key, entry: null, deleted: !!current },
        write: raw ? null : undefined,
      };
    }

    case "incr": {
      const vErr = checkVersion(op, current);
      if (vErr) return vErr;
      const by = op.by ?? 1;
      if (typeof by !== "number" || !Number.isFinite(by)) return fail(op, "bad_request", "`by` must be a finite number");
      let base = 0;
      if (current) {
        const v = toEntry(current).value;
        if (typeof v !== "number") return fail(op, "not_a_number", `Value at "${op.key}" is not a number`);
        base = v;
      }
      const expiry = resolveExpiry({ ttl: op.ttl }, now);
      const next: StoredRow = {
        row: raw?.row ?? -1,
        key: op.key,
        raw: JSON.stringify(base + by),
        version: current ? current.version + 1 : 1,
        createdAt: current ? current.createdAt : nowIso,
        updatedAt: nowIso,
        expiresAt: expiry !== undefined ? expiry : current ? current.expiresAt : "",
        metadata: current ? current.metadata : "",
      };
      return { result: { ok: true, op: op.op, key: op.key, entry: toEntry(next) }, write: next };
    }
  }
}
