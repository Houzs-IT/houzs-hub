import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALL_PAGES_MAX_PAGES, ALL_PAGES_MAX_ROWS, joinedReply, pageShape, readAllPages } from "../src/services/mcp/all-pages.ts";

const rowsOf = (from, n) => Array.from({ length: n }, (_, i) => ({ id: from + i }));
function pagedList(totalRows, size, withTotal = true) {
  const asked = [];
  const read = async (page) => {
    asked.push(page);
    const start = (page - 1) * size;
    const n = Math.max(0, Math.min(size, totalRows - start));
    return { ok: true, value: { data: rowsOf(start + 1, n), ...(withTotal ? { total: totalRows } : {}), page } };
  };
  return { read, asked };
}

test("all_pages: pageShape finds the row list and the total", () => {
  assert.deepEqual(pageShape({ data: [1, 2], tags: [1], total: 9 }), { rows: [1, 2], key: "data", total: 9 });
  assert.deepEqual(pageShape([1, 2, 3]), { rows: [1, 2, 3], key: null, total: null });
  assert.equal(pageShape({ ok: true }), null);
});

test("all_pages: reads every page of a 120-row list in pages of 50 and stops at the total", async () => {
  const l = pagedList(120, 50);
  const r = await readAllPages(l.read, 1);
  assert.equal(r.rows.length, 120);
  assert.deepEqual(l.asked, [1, 2, 3]);
  const j = joinedReply(r);
  assert.equal(j.data.length, 120);
  assert.equal(j.allPages.total, 120);
  assert.equal(j.allPages.nextPage, null);
});

test("all_pages: an exact multiple without a total stops on the empty page", async () => {
  const l = pagedList(100, 50, false);
  const r = await readAllPages(l.read, 1);
  assert.equal(r.rows.length, 100);
  assert.deepEqual(l.asked, [1, 2, 3]);
});

test("all_pages: an endpoint that ignores page is read once, rows not doubled", async () => {
  const r = await readAllPages(async () => ({ ok: true, value: { data: rowsOf(1, 50) } }), 1);
  assert.equal(r.rows.length, 50);
  assert.match(r.stoppedBecause, /ignores the page parameter/);
});

test("all_pages: row cap and page cap, with where to continue", async () => {
  const big = await readAllPages(pagedList(ALL_PAGES_MAX_ROWS + 2000, 500).read, 1);
  assert.equal(big.rows.length, ALL_PAGES_MAX_ROWS);
  assert.equal(joinedReply(big).allPages.nextPage, ALL_PAGES_MAX_ROWS / 500 + 1);
  const many = await readAllPages(pagedList(100000, 10, false).read, 1);
  assert.equal(many.pagesRead, ALL_PAGES_MAX_PAGES);
});

test("all_pages: stopAfter ends early once the caller has what it needs", async () => {
  const l = pagedList(1000, 100);
  const r = await readAllPages(l.read, 1, (pageRows) => pageRows[pageRows.length - 1].id >= 300);
  assert.equal(r.rows.length, 300);
  assert.deepEqual(l.asked, [1, 2, 3]);
  assert.equal(joinedReply(r).allPages.nextPage, null);
});

test("all_pages: one cap for every list tool, export included", () => {
  const daily = readFileSync(new URL("../src/services/mcp/daily-tools.ts", import.meta.url), "utf8");
  assert.match(daily, /export const EXPORT_ROW_CAP = ALL_PAGES_MAX_ROWS;/);
  const tools = readFileSync(new URL("../src/routes/mcp/connector/tools.ts", import.meta.url), "utf8");
  assert.ok(!/for \(let page = 1; ; page\+\+\)/.test(tools), "no hand-rolled paging loop beside readAllPages");
});

test("all_pages: a refusal on page 1 passes through; a non-list is refused", async () => {
  const no = await readAllPages(async () => ({ ok: false, status: 403, message: "Not available to your role", note: "no permission" }), 1);
  assert.equal(no.ok, false);
  assert.equal(no.status, 403);
  const notList = await readAllPages(async () => ({ ok: true, value: { status: "ok" } }), 1);
  assert.equal(notList.ok, false);
  assert.equal(notList.status, 400);
});
