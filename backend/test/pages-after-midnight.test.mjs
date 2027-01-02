// A page left open from 31 December 23:59 to 1 January, Malaysia time, moves to the new day and month. Test records only.
import { after, afterEach, before, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installTinyDom } from "./support/tiny-dom.mjs";

const frontend = fileURLToPath(new URL("../../frontend/", import.meta.url));
const requireFrontend = createRequire(join(frontend, "package.json"));
const { build } = createRequire(requireFrontend.resolve("vite"))("esbuild");

const SCREENS = `
  import { act, createElement } from "react";
  import { createRoot } from "react-dom/client";
  import { MemoryRouter } from "react-router-dom";
  import { HubContext } from "./components/hub-context";
  import ReportsPage from "./pages/tickets/reports";
  import GroupReportPage from "./pages/ai-connector/GroupReportPage";
  import BillingPage from "./pages/billing/BillingPage";
  export { act };
  export { today } from "./pages/billing/statement-parse";
  const PAGES = { ReportsPage, GroupReportPage, BillingPage };
  const hub = { me: { perms: ["billing_view"] }, systems: [], version: 0 };
  export const openPage = async (pageName) => {
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    const page = createElement(HubContext.Provider, { value: hub }, createElement(PAGES[pageName]));
    await act(async () => root.render(createElement(MemoryRouter, null, page)));
    return () => act(async () => root.unmount());
  };
`;

const BILLING = { charges: [], systems: [], cards: [], accounts: [], lines: [], invoiceLines: [], projectRefs: [], workspaces: [], moduleUsage: [], invoices: [], usage: [] };
const GROUP = { configured: true, schedule: "", systems: [], reports: [] };

const findAll = (node, tagName) => [...(node.nodeName === tagName ? [node] : []), ...node.childNodes.flatMap((child) => findAll(child, tagName))];
const readProps = (node) => node[Object.keys(node).find((key) => key.startsWith("__reactProps$"))];

describe("pages left open over midnight", () => {
  let screens;
  let folder;
  let tinyDom;
  let closePage;
  const asked = [];
  const settle = () => screens.act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
  const open = async (pageName) => {
    closePage = await screens.openPage(pageName);
    await settle();
  };
  const passMinute = async () => {
    await screens.act(async () => mock.timers.tick(60_000));
    await settle();
  };
  const monthInput = () => readProps(findAll(document.body, "INPUT").find((input) => readProps(input).type === "month"));
  const monthOptions = () => findAll(document.body, "OPTION").map((option) => readProps(option).value).filter((month) => /^\d{4}-\d{2}$/.test(month));

  before(async () => {
    tinyDom = installTinyDom();
    folder = mkdtempSync(join(tmpdir(), "after-midnight-"));
    const outfile = join(folder, "screens.cjs");
    await build({
      stdin: { contents: SCREENS, resolveDir: join(frontend, "src"), loader: "tsx" },
      bundle: true, platform: "node", format: "cjs", jsx: "automatic", outfile, logLevel: "silent",
      define: { "process.env.NODE_ENV": '"test"', "import.meta.env": "{}" },
      external: ["pdfjs-dist", "pdfjs-dist/*"],
    });
    screens = createRequire(import.meta.url)(outfile);
    globalThis.fetch = async (address) => {
      const path = String(address);
      asked.push(path);
      if (path.includes("/tickets/report")) return Response.json({ error: "ZZTEST" }, { status: 500 });
      return Response.json(path.includes("group-report") ? GROUP : BILLING);
    };
  });
  beforeEach(() => {
    asked.length = 0;
    mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-12-31T23:59:00+08:00") });
  });
  afterEach(async () => {
    await closePage?.();
    closePage = undefined;
    mock.timers.reset();
  });
  after(() => rmSync(folder, { recursive: true, force: true }));

  test("the tickets report asks again for the new month", async () => {
    await open("ReportsPage");
    const reportsAsked = () => asked.filter((path) => path.includes("/tickets/report?range=this")).length;
    assert.equal(reportsAsked(), 1);
    await passMinute();
    assert.equal(reportsAsked(), 2);
  });

  test("the group report lets January be picked and moves on from November", async () => {
    await open("GroupReportPage");
    assert.deepEqual([monthInput().value, monthInput().max], ["2026-11", "2026-12"]);
    await passMinute();
    assert.deepEqual([monthInput().value, monthInput().max], ["2026-12", "2027-01"]);
  });

  test("a month somebody picked stays picked", async () => {
    await open("GroupReportPage");
    await screens.act(async () => monthInput().onChange({ target: { value: "2026-05" } }));
    await passMinute();
    assert.equal(monthInput().value, "2026-05");
  });

  test("the billing month list gains January", async () => {
    await open("BillingPage");
    assert.deepEqual(monthOptions(), ["2026-12"]);
    await passMinute();
    assert.ok(monthOptions().includes("2027-01"));
  });

  test("a computer that slept through midnight moves on when the page is looked at", async () => {
    await open("GroupReportPage");
    mock.timers.reset();
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-01T09:00:00+08:00") });
    await screens.act(async () => tinyDom.fireOnWindow("focus"));
    assert.equal(monthInput().max, "2027-01");
  });

  test("a new statement line before 8 am is dated today, not yesterday", async () => {
    mock.timers.setTime(Date.parse("2027-01-01T07:00:00+08:00"));
    assert.equal(screens.today(), "2027-01-01");
  });
});
