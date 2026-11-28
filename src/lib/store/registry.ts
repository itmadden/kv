import { getDriver, rowOf, type SheetInfo, type SheetsRequest } from "@/lib/sheets";

/**
 * Caches the spreadsheet's tab list (title -> sheetId) per instance and
 * provides helpers to create tabs with a header row atomically.
 */
const g = globalThis as unknown as {
  __kvSheetList?: { at: number; sheets: SheetInfo[] } | null;
  __kvSheetListPromise?: Promise<SheetInfo[]> | null;
  __kvSheetListStartedAt?: number;
  __kvSheetListInvalidatedAt?: number;
};

const TTL_MS = 60_000;

export async function listSheets(fresh = false): Promise<SheetInfo[]> {
  const now = Date.now();
  const cached = g.__kvSheetList;
  if (!fresh && cached && now - cached.at < TTL_MS) return cached.sheets;
  // A fresh read may only join an in-flight request that started after it was
  // asked for; an older one may predate tabs we just created.
  const inFlightUsable = g.__kvSheetListPromise && (!fresh || (g.__kvSheetListStartedAt ?? 0) >= now);
  if (!inFlightUsable) {
    g.__kvSheetListStartedAt = now;
    const p: Promise<SheetInfo[]> = getDriver()
      .listSheets()
      .then((sheets) => {
        // Don't let a response that started before an invalidation repopulate the cache.
        if (now >= (g.__kvSheetListInvalidatedAt ?? 0)) g.__kvSheetList = { at: Date.now(), sheets };
        return sheets;
      })
      .finally(() => {
        if (g.__kvSheetListPromise === p) g.__kvSheetListPromise = null;
      });
    g.__kvSheetListPromise = p;
  }
  return g.__kvSheetListPromise!;
}

export function invalidateSheetList() {
  g.__kvSheetList = null;
  g.__kvSheetListInvalidatedAt = Date.now();
}

export async function findSheet(title: string): Promise<SheetInfo | undefined> {
  let s = (await listSheets()).find((x) => x.title === title);
  if (!s) s = (await listSheets(true)).find((x) => x.title === title);
  return s;
}

export function randomSheetId(): number {
  // Google accepts any non-negative int32 that's unused.
  return 100_000 + Math.floor(Math.random() * 2_000_000_000);
}

export function addSheetRequests(opts: {
  sheetId: number;
  title: string;
  header: (string | number)[];
  extraHeaderCells?: { columnIndex: number; value: string }[];
  hidden?: boolean;
  columnCount?: number;
}): SheetsRequest[] {
  const columnCount = opts.columnCount ?? Math.max(opts.header.length, 1);
  const reqs: SheetsRequest[] = [
    {
      addSheet: {
        properties: {
          sheetId: opts.sheetId,
          title: opts.title,
          hidden: opts.hidden,
          // Keep the grid small: the whole spreadsheet is capped at 10M cells.
          gridProperties: { rowCount: 2, columnCount, frozenRowCount: 1 },
        },
      },
    },
    {
      updateCells: {
        start: { sheetId: opts.sheetId, rowIndex: 0, columnIndex: 0 },
        rows: [rowOf(opts.header)],
        fields: "userEnteredValue",
      },
    },
  ];
  for (const c of opts.extraHeaderCells ?? []) {
    reqs.push({
      updateCells: {
        start: { sheetId: opts.sheetId, rowIndex: 0, columnIndex: c.columnIndex },
        rows: [rowOf([c.value])],
        fields: "userEnteredValue",
      },
    });
  }
  return reqs;
}
