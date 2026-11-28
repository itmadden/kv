/** A raw cell value as returned by the Sheets API with UNFORMATTED_VALUE rendering. */
export type CellValue = string | number | boolean | null | undefined;

export interface SheetInfo {
  sheetId: number;
  title: string;
  index: number;
  rowCount: number;
  columnCount: number;
  hidden?: boolean;
}

/** Subset of the Sheets API `CellData` we write. */
export interface CellData {
  userEnteredValue?: { stringValue?: string; numberValue?: number; boolValue?: boolean };
}

export interface RowData {
  values?: CellData[];
}

/** Subset of `spreadsheets.batchUpdate` request types the app uses. */
export type SheetsRequest =
  | {
      addSheet: {
        properties: {
          sheetId?: number;
          title: string;
          hidden?: boolean;
          gridProperties?: { rowCount?: number; columnCount?: number; frozenRowCount?: number };
        };
      };
    }
  | { deleteSheet: { sheetId: number } }
  | {
      updateSheetProperties: {
        properties: { sheetId: number; title?: string; hidden?: boolean };
        fields: string;
      };
    }
  | {
      deleteDimension: {
        range: { sheetId: number; dimension: "ROWS" | "COLUMNS"; startIndex: number; endIndex: number };
      };
    }
  | { appendCells: { sheetId: number; rows: RowData[]; fields: string } }
  | { appendDimension: { sheetId: number; dimension: "ROWS" | "COLUMNS"; length: number } }
  | {
      updateCells: {
        start: { sheetId: number; rowIndex: number; columnIndex: number };
        rows: RowData[];
        fields: string;
      };
    };

export interface BatchUpdateReply {
  addSheet?: { properties: { sheetId: number; title: string } };
}

/**
 * Minimal storage driver. The Google implementation talks to the Sheets REST API;
 * the memory implementation emulates the same semantics for local dev and tests.
 *
 * All writes go through `batchUpdate`, which Google applies atomically: either
 * every request in the batch is applied or none are.
 */
export interface SheetsDriver {
  readonly kind: "google" | "memory";
  listSheets(): Promise<SheetInfo[]>;
  /** Reads ranges in A1 notation. Rows are returned with trailing empty cells trimmed. */
  batchGet(ranges: string[]): Promise<CellValue[][][]>;
  batchUpdate(requests: SheetsRequest[]): Promise<BatchUpdateReply[]>;
  spreadsheetUrl(sheetId?: number): string;
}

export class SheetsError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = "SheetsError";
  }
}

export function isSheetsError(e: unknown): e is SheetsError {
  return e instanceof Error && e.name === "SheetsError" && typeof (e as SheetsError).status === "number";
}

// ---------------------------------------------------------------------------
// Helpers to build cell data
// ---------------------------------------------------------------------------

export function cell(v: string | number | boolean | null | undefined): CellData {
  if (v === null || v === undefined || v === "") return {};
  if (typeof v === "number") return { userEnteredValue: { numberValue: v } };
  if (typeof v === "boolean") return { userEnteredValue: { boolValue: v } };
  // stringValue is always stored literally — never parsed as a formula.
  return { userEnteredValue: { stringValue: v } };
}

export function rowOf(values: (string | number | boolean | null | undefined)[]): RowData {
  return { values: values.map(cell) };
}

export function quoteTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

export function columnLetter(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function cellString(v: CellValue): string {
  if (v === null || v === undefined) return "";
  return String(v);
}

export function cellNumber(v: CellValue, fallback = 0): number {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}
