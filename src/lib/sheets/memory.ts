import fs from "node:fs";
import {
  SheetsError,
  type BatchUpdateReply,
  type CellData,
  type CellValue,
  type SheetInfo,
  type SheetsDriver,
  type SheetsRequest,
} from "./types";
import { metrics } from "./metrics";

interface MemSheet {
  sheetId: number;
  title: string;
  hidden?: boolean;
  rowCount: number;
  columnCount: number;
  /** rows[r][c] — sparse, may be shorter than rowCount/columnCount */
  rows: CellValue[][];
}

interface MemState {
  nextSheetId: number;
  sheets: MemSheet[];
}

/**
 * An in-process emulation of the subset of the Google Sheets API that the app
 * uses, including atomic batchUpdate semantics. Used for local development
 * (KV_SHEETS_DRIVER=memory) and for tests. Optionally persists to a JSON file.
 */
export class MemorySheetsDriver implements SheetsDriver {
  readonly kind = "memory" as const;
  private state: MemState;
  /** Artificial latency to surface race conditions in tests. */
  latencyMs = 0;

  constructor(private readonly file?: string) {
    this.state = { nextSheetId: 1, sheets: [] };
    if (file && fs.existsSync(file)) {
      try {
        this.state = JSON.parse(fs.readFileSync(file, "utf8")) as MemState;
      } catch {
        /* start fresh */
      }
    }
  }

  private persist() {
    if (this.file) fs.writeFileSync(this.file, JSON.stringify(this.state));
  }

  private async tick() {
    if (this.latencyMs) await new Promise((r) => setTimeout(r, this.latencyMs));
  }

  spreadsheetUrl(sheetId?: number): string {
    return `memory://spreadsheet${sheetId !== undefined ? `#gid=${sheetId}` : ""}`;
  }

  async listSheets(): Promise<SheetInfo[]> {
    metrics.record("read");
    await this.tick();
    return this.state.sheets.map((s, index) => ({
      sheetId: s.sheetId,
      title: s.title,
      index,
      hidden: s.hidden,
      rowCount: s.rowCount,
      columnCount: s.columnCount,
    }));
  }

  async batchGet(ranges: string[]): Promise<CellValue[][][]> {
    metrics.record("read");
    await this.tick();
    return ranges.map((r) => this.readRange(r));
  }

  private readRange(range: string): CellValue[][] {
    const { title, c1, r1, c2, r2 } = parseA1(range);
    const sheet = this.state.sheets.find((s) => s.title === title);
    if (!sheet) throw new SheetsError(`Unable to parse range: ${range}`, 400, false);
    const lastRow = Math.min(r2 ?? Number.MAX_SAFE_INTEGER, sheet.rows.length - 1);
    const out: CellValue[][] = [];
    for (let r = r1; r <= lastRow; r++) {
      const row = sheet.rows[r] ?? [];
      const slice: CellValue[] = [];
      const end = Math.min(c2 ?? Number.MAX_SAFE_INTEGER, row.length - 1);
      for (let c = c1; c <= end; c++) slice.push(row[c] ?? "");
      while (slice.length && (slice[slice.length - 1] === "" || slice[slice.length - 1] == null)) slice.pop();
      out.push(slice);
    }
    while (out.length && out[out.length - 1].length === 0) out.pop();
    return out;
  }

  async batchUpdate(requests: SheetsRequest[]): Promise<BatchUpdateReply[]> {
    metrics.record("write");
    await this.tick();
    // Atomic: apply to a deep copy, commit only if every request succeeds.
    const draft: MemState = structuredClone(this.state);
    const replies: BatchUpdateReply[] = [];
    for (const req of requests) replies.push(applyRequest(draft, req));
    this.state = draft;
    this.persist();
    return replies;
  }

  /** Test helper */
  dump(): MemState {
    return structuredClone(this.state);
  }
}

function getSheet(state: MemState, sheetId: number): MemSheet {
  const s = state.sheets.find((x) => x.sheetId === sheetId);
  if (!s) throw new SheetsError(`No grid with id: ${sheetId}`, 400, false);
  return s;
}

function cellToValue(c: CellData | undefined): CellValue {
  const v = c?.userEnteredValue;
  if (!v) return "";
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.numberValue !== undefined) return v.numberValue;
  if (v.boolValue !== undefined) return v.boolValue;
  return "";
}

function lastDataRow(sheet: MemSheet): number {
  for (let r = sheet.rows.length - 1; r >= 0; r--) {
    if ((sheet.rows[r] ?? []).some((v) => v !== "" && v != null)) return r;
  }
  return -1;
}

function applyRequest(state: MemState, req: SheetsRequest): BatchUpdateReply {
  if ("addSheet" in req) {
    const p = req.addSheet.properties;
    if (state.sheets.some((s) => s.title === p.title)) {
      throw new SheetsError(`A sheet with the name "${p.title}" already exists.`, 400, false);
    }
    if (p.sheetId !== undefined && state.sheets.some((s) => s.sheetId === p.sheetId)) {
      throw new SheetsError(`A sheet with id ${p.sheetId} already exists.`, 400, false);
    }
    const sheet: MemSheet = {
      sheetId: p.sheetId ?? state.nextSheetId++,
      title: p.title,
      hidden: p.hidden,
      rowCount: p.gridProperties?.rowCount ?? 1000,
      columnCount: p.gridProperties?.columnCount ?? 26,
      rows: [],
    };
    state.sheets.push(sheet);
    return { addSheet: { properties: { sheetId: sheet.sheetId, title: sheet.title } } };
  }
  if ("deleteSheet" in req) {
    getSheet(state, req.deleteSheet.sheetId);
    state.sheets = state.sheets.filter((s) => s.sheetId !== req.deleteSheet.sheetId);
    return {};
  }
  if ("updateSheetProperties" in req) {
    const p = req.updateSheetProperties.properties;
    const s = getSheet(state, p.sheetId);
    if (p.title !== undefined) s.title = p.title;
    if (p.hidden !== undefined) s.hidden = p.hidden;
    return {};
  }
  if ("deleteDimension" in req) {
    const { sheetId, dimension, startIndex, endIndex } = req.deleteDimension.range;
    const s = getSheet(state, sheetId);
    if (dimension !== "ROWS") throw new SheetsError("Only ROWS supported in memory driver", 400, false);
    if (endIndex - startIndex >= s.rowCount) {
      throw new SheetsError("You can't delete all the rows on the sheet.", 400, false);
    }
    s.rows.splice(startIndex, endIndex - startIndex);
    s.rowCount -= endIndex - startIndex;
    return {};
  }
  if ("appendCells" in req) {
    const s = getSheet(state, req.appendCells.sheetId);
    let r = lastDataRow(s) + 1;
    for (const row of req.appendCells.rows) {
      s.rows[r] = (row.values ?? []).map(cellToValue);
      r++;
    }
    s.rowCount = Math.max(s.rowCount, r);
    return {};
  }
  if ("appendDimension" in req) {
    const s = getSheet(state, req.appendDimension.sheetId);
    if (req.appendDimension.dimension === "ROWS") s.rowCount += req.appendDimension.length;
    else s.columnCount += req.appendDimension.length;
    return {};
  }
  if ("updateCells" in req) {
    const { start, rows } = req.updateCells;
    const s = getSheet(state, start.sheetId);
    rows.forEach((row, i) => {
      const r = start.rowIndex + i;
      if (r >= s.rowCount) throw new SheetsError(`Range exceeds grid limits. Max rows: ${s.rowCount}`, 400, false);
      const existing = s.rows[r] ?? [];
      if (start.columnIndex + (row.values ?? []).length > s.columnCount) {
        throw new SheetsError(`Range exceeds grid limits. Max columns: ${s.columnCount}`, 400, false);
      }
      (row.values ?? []).forEach((c, j) => {
        existing[start.columnIndex + j] = cellToValue(c);
      });
      s.rows[r] = existing;
    });
    return {};
  }
  throw new SheetsError(`Unsupported request: ${Object.keys(req)[0]}`, 400, false);
}

/** Parses `'Title'!A1:I` style ranges into zero-based indices. */
export function parseA1(range: string): { title: string; r1: number; c1: number; r2?: number; c2?: number } {
  const bang = range.lastIndexOf("!");
  if (bang < 0) throw new SheetsError(`Unable to parse range: ${range}`, 400, false);
  let title = range.slice(0, bang);
  if (title.startsWith("'") && title.endsWith("'")) title = title.slice(1, -1).replace(/''/g, "'");
  const ref = range.slice(bang + 1);
  const [a, b] = ref.split(":");
  const pa = parseRef(a);
  const pb = b ? parseRef(b) : pa;
  return { title, c1: pa.col ?? 0, r1: pa.row ?? 0, c2: pb.col, r2: pb.row };
}

function parseRef(ref: string): { col?: number; row?: number } {
  const m = /^([A-Z]*)(\d*)$/.exec(ref.toUpperCase());
  if (!m) throw new SheetsError(`Unable to parse range ref: ${ref}`, 400, false);
  let col: number | undefined;
  if (m[1]) {
    col = 0;
    for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
    col -= 1;
  }
  const row = m[2] ? Number(m[2]) - 1 : undefined;
  return { col, row };
}
