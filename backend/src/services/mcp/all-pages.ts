// The one all_pages rule: every list tool reads through readAllPages, capped here.
export const ALL_PAGES_MAX_ROWS = 5000;
export const ALL_PAGES_MAX_PAGES = 40;

const TOTAL_KEYS = ["total", "totalCount", "total_count", "count", "totalRows", "total_rows"] as const;

export type PageShape = { rows: unknown[]; key: string | null; total: number | null };

export function pageShape(body: unknown): PageShape | null {
  if (Array.isArray(body)) return { rows: body, key: null, total: null };
  if (!body || typeof body !== "object") return null;
  const bodyRecord = body as Record<string, unknown>;
  let key: string | null = null;
  for (const [entryKey, entryValue] of Object.entries(bodyRecord)) {
    if (Array.isArray(entryValue) && (key === null || entryValue.length > (bodyRecord[key] as unknown[]).length)) key = entryKey;
  }
  if (key === null) return null;
  let total: number | null = null;
  for (const totalKey of TOTAL_KEYS) {
    const totalValue = bodyRecord[totalKey];
    if (typeof totalValue === "number" && Number.isFinite(totalValue) && totalValue >= 0) {
      total = totalValue;
      break;
    }
  }
  return { rows: bodyRecord[key] as unknown[], key, total };
}

export type PageRead = { ok: true; value: unknown } | { ok: false; message: string; status: number; note: string };

export type AllPagesResult =
  | { ok: true; rows: unknown[]; key: string | null; total: number | null; pagesRead: number; firstPage: number; stoppedBecause: string; first: unknown }
  | { ok: false; message: string; status: number; note: string };

// stopAfter: the caller already has what it needs (e.g. a newest-first list has gone past its date range).
export async function readAllPages(read: (page: number) => Promise<PageRead>, startPage: number, stopAfter?: (pageRows: unknown[]) => boolean): Promise<AllPagesResult> {
  const rows: unknown[] = [];
  let shape: PageShape | null = null;
  let first: unknown = null;
  let firstKey = "";
  let pageSize = 0;
  let pagesRead = 0;
  let stoppedBecause = "last page reached";
  for (let page = startPage; ; page++) {
    if (pagesRead >= ALL_PAGES_MAX_PAGES) {
      stoppedBecause = `page cap (${ALL_PAGES_MAX_PAGES} pages) reached`;
      break;
    }
    const pageRead = await read(page);
    if (!pageRead.ok) {
      if (pagesRead === 0) return pageRead;
      stoppedBecause = `page ${page} failed: ${pageRead.message}`;
      break;
    }
    const currentShape = pageShape(pageRead.value);
    if (!currentShape) {
      if (pagesRead === 0) return { ok: false, status: 400, message: "This endpoint does not return a list, so all_pages cannot page it. Call erp_get without all_pages.", note: "all_pages: not a list" };
      stoppedBecause = `page ${page} was not a list`;
      break;
    }
    pagesRead++;
    if (pagesRead === 1) {
      shape = currentShape;
      first = pageRead.value;
      pageSize = currentShape.rows.length;
      firstKey = currentShape.rows.length ? JSON.stringify(currentShape.rows[0]) : "";
    } else if (currentShape.rows.length && JSON.stringify(currentShape.rows[0]) === firstKey) {
      stoppedBecause = "this endpoint ignores the page parameter: the first page is all it gives";
      pagesRead--;
      break;
    }
    rows.push(...currentShape.rows);
    if (rows.length >= ALL_PAGES_MAX_ROWS) {
      rows.length = ALL_PAGES_MAX_ROWS;
      stoppedBecause = `row cap (${ALL_PAGES_MAX_ROWS} rows) reached`;
      break;
    }
    if (currentShape.rows.length === 0 || currentShape.rows.length < pageSize) break;
    if (stopAfter?.(currentShape.rows)) {
      stoppedBecause = "the rest is outside what was asked";
      break;
    }
    if (shape?.total !== null && shape?.total !== undefined && rows.length >= shape.total) break;
  }
  return { ok: true, rows, key: shape?.key ?? null, total: shape?.total ?? null, pagesRead, firstPage: startPage, stoppedBecause, first };
}

export const endedEarly = (stoppedBecause: string): boolean => /cap|failed|not a list/.test(stoppedBecause);

export function joinedReply(allPagesResult: Extract<AllPagesResult, { ok: true }>): unknown {
  const allPages = { rowsRead: allPagesResult.rows.length, total: allPagesResult.total, pagesRead: allPagesResult.pagesRead, fromPage: allPagesResult.firstPage, nextPage: endedEarly(allPagesResult.stoppedBecause) ? allPagesResult.firstPage + allPagesResult.pagesRead : null, stoppedBecause: allPagesResult.stoppedBecause };
  if (allPagesResult.key === null) return { allPages, rows: allPagesResult.rows };
  const rest = { ...(allPagesResult.first as Record<string, unknown>) };
  rest[allPagesResult.key] = allPagesResult.rows;
  return { allPages, ...rest };
}
