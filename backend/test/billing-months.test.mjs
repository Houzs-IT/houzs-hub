// A month with no card statement is "not known", not zero, and newer months stay pickable. Test records only.
import { after, before, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const frontend = fileURLToPath(new URL("../../frontend/", import.meta.url));
const requireFrontend = createRequire(join(frontend, "package.json"));
const { build } = createRequire(requireFrontend.resolve("vite"))("esbuild");

const SCREENS = `
  import { createElement } from "react";
  import { renderToStaticMarkup } from "react-dom/server";
  import { MemoryRouter } from "react-router-dom";
  import { SystemsOverview } from "./systems";
  import { Trend } from "./StatementCharts";
  export { billingWorkbook } from "./billing-export";
  export const showOverview = (data, system = "") =>
    renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ["/?system=" + system] }, createElement(SystemsOverview, { data, setData() {}, canEdit: false })));
  export const showTrend = (data) => renderToStaticMarkup(createElement(Trend, { data }));
`;

const charge = { id: 1, registerId: "ZZ-1", vendor: "ZZTEST", usedFor: "testing", systemCode: "ZZ", company: "ZZ Co", serviceType: "", billed: "monthly", amount: 10, currency: "USD", status: "confirmed", module: "", card: "", splits: [] };
const billing = (lines) => ({
  charges: [charge], systems: [{ code: "ZZ", name: "ZZ System" }], cards: [], accounts: [], lines, invoiceLines: [], projectRefs: [], workspaces: [], moduleUsage: [],
  invoices: [{ id: 1, vendor: "ZZTEST", invoiceNo: "ZZ", invoiceDate: "2026-11-04", total: 10, currency: "USD", chargeId: 1, statementLineId: null }],
  usage: [{ month: "2026-12", vendor: "Anthropic", workspaceId: "zz", usd: 1, currency: "USD" }],
});
const october = { id: 1, txnDate: "2026-10-05", card: "", description: "ZZTEST", registerId: "ZZ-1", amountMyr: 45, notes: "", checkedByHand: 0 };

const text = (markup) => markup.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
const listed = (markup) => [...markup.matchAll(/<option value="(\d{4}-\d{2})"/g)].map((option) => option[1]);
const rowOf = (markup, start) => markup.split("<tr").map(text).find((row) => row.includes(`|${start}|`));

describe("billing months with no card statement", () => {
  let screens;
  let folder;
  before(async () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-02T10:00:00+08:00") });
    folder = mkdtempSync(join(tmpdir(), "billing-months-"));
    const outfile = join(folder, "screens.cjs");
    await build({
      stdin: { contents: SCREENS, resolveDir: join(frontend, "src/pages/billing"), loader: "tsx" },
      bundle: true, platform: "node", format: "cjs", jsx: "automatic", outfile, logLevel: "silent",
      define: { "process.env.NODE_ENV": '"production"' },
      external: ["pdfjs-dist", "pdfjs-dist/*"],
    });
    screens = createRequire(import.meta.url)(outfile);
  });
  after(() => {
    mock.timers.reset();
    if (folder) rmSync(folder, { recursive: true, force: true });
  });

  test("the month list has usage, invoice and current months, and opens on the newest statement", () => {
    const markup = screens.showOverview(billing([october]));
    assert.deepEqual(listed(markup), ["2027-01", "2026-12", "2026-11", "2026-10"]);
    assert.match(markup, /<option value="2026-10" selected="">/);
    assert.match(text(markup), /No statement yet for Nov 2026, Dec 2026, Jan 2027\./);
    assert.match(text(markup), /\|Paid in Oct 2026\|RM\s?45\.00\|/);
  });

  test("the Overview never shows a month with no statement as zero", () => {
    const allSystems = screens.showOverview(billing([]));
    assert.match(text(allSystems), /\|Paid in Jan 2027\|No statement yet\|/);
    assert.match(rowOf(allSystems, "Total"), /^[^%]*No statement yet[^%]*$/);
    assert.doesNotMatch(rowOf(allSystems, "Total"), /RM\s?0\.00/);
    const oneSystem = text(screens.showOverview(billing([]), "ZZ"));
    assert.match(oneSystem, /\|Paid in Jan 2027\|No statement yet\|no statement yet for the month before\|/);
    assert.doesNotMatch(oneSystem, /RM\s?0\.00/);
  });

  test("Trend says so, without amounts, share, change or bar", () => {
    const markup = screens.showTrend(billing([october]));
    for (const month of ["Nov 2026", "Dec 2026", "Jan 2027"]) {
      assert.equal(rowOf(markup, month).replace(/^[^|]*/, ""), `|${month}|No statement yet|`);
    }
    assert.match(rowOf(markup, "Oct 2026"), /RM\s?45\.00/);
  });

  test("the Excel file says so too", () => {
    const octoberBilling = billing([october]);
    const sheets = screens.billingWorkbook({
      data: octoberBilling, month: "2026-11", before: "2026-10",
      paid: (charge, month) => (month === "2026-10" ? 45 : 0),
      totalsFor: (code) => ({ services: 0, open: 0, paid: 0, before: code === "ZZ" ? 45 : 0, use: 0, usd: 0, myr: 0 }),
      unmatched: { now: 0, before: 0, lines: 0 },
    });
    const rows = (name) => sheets.find((sheet) => sheet.name === name).rows;
    const row = (name, first) => rows(name).find((cells) => (cells[0]?.v ?? cells[0]) === first);
    assert.equal(row("Summary", "Paid in Nov 2026")[1], "No statement yet");
    const system = row("Summary", "ZZ System");
    assert.deepEqual([system[2], system[3].v, system[4].v], ["No statement yet", 45, null]);
    const vendor = row("By vendor", "ZZTEST");
    assert.deepEqual([vendor[1], vendor[2].v, vendor[3].v], ["No statement yet", "-", 45]);
    assert.equal(row("Charges", "ZZ-1").at(-2), "No statement yet");
  });
});
