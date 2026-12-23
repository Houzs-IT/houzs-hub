import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HELP_SHOTS } from "../src/services/mcp/howto/help-shots-data.ts";
import { annotatedHtml, livePage, mayUse, noPermissionText, resolveShot, SHOW_ME_TOOL, showMeContent, showMeText, TEST_DATA_NOTE } from "../src/services/mcp/show-me.ts";
import { HOWTO_GUIDES } from "../src/services/mcp/howto/index.ts";
import { SCREENS } from "../src/services/mcp/howto/screens.ts";
import { TOOL_NEEDS } from "../src/services/mcp/visibility.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const SHOTS_DIR = join(here, "../../frontend/public/help-shots");
const FRONT = join(here, "../../frontend/src");
const O = "https://support.example";
const walk = (dir, out = []) => {
  for (const entry of readdirSync(dir)) {
    const entryPath = join(dir, entry);
    if (statSync(entryPath).isDirectory()) walk(entryPath, out);
    else if (/\.(tsx?|jsx?)$/.test(entry) && !/\.test\./.test(entry)) out.push(entryPath);
  }
  return out;
};
const front = walk(FRONT).map((f) => readFileSync(f, "utf8")).join("\n");
const frontFlat = front.replace(/\s+/g, " ");
const inFrontend = (l) => front.includes(l) || frontFlat.includes(l);
const pages = Object.keys(HELP_SHOTS);

test("screenshots: every file exists, is WebP, small, and nothing else is in the folder", () => {
  assert.ok(pages.length >= 15, String(pages.length));
  for (const pagePath of pages) {
    const shotPath = join(SHOTS_DIR, HELP_SHOTS[pagePath].file);
    assert.ok(existsSync(shotPath), `missing ${shotPath}`);
    const shotBytes = readFileSync(shotPath);
    assert.equal(shotBytes.subarray(0, 4).toString("ascii"), "RIFF", shotPath);
    assert.equal(shotBytes.subarray(8, 12).toString("ascii"), "WEBP", shotPath);
    assert.ok(shotBytes.length < 200_000, `${shotPath} is ${shotBytes.length} bytes`);
  }
  const files = new Set(pages.map((p) => HELP_SHOTS[p].file));
  assert.deepEqual(readdirSync(SHOTS_DIR).filter((f) => !files.has(f)), [], "stale screenshot files");
});

test("boxes stay fresh: every boxed label exists in frontend/src and every box lies inside its picture", () => {
  const bad = [];
  for (const pagePath of pages) {
    const shot = HELP_SHOTS[pagePath];
    for (const [label, [x, y, w, h]] of Object.entries(shot.boxes)) {
      if (!inFrontend(label)) bad.push(`${pagePath}: "${label}" no longer in frontend/src - re-capture`);
      if (!(x >= 0 && y >= 0 && w > 1 && h > 1 && x + w <= shot.w && y + h <= shot.h)) bad.push(`${pagePath}: "${label}" box out of the picture`);
    }
  }
  assert.deepEqual(bad, []);
});

test("coverage: every portal screen has a picture; most guide steps with a button resolve to a box", () => {
  for (const screen of SCREENS.filter((x) => !x.path.includes(":"))) assert.ok(pages.some((p) => p.split("?")[0] === screen.path), `no screenshot of ${screen.path}`);
  let ok = 0;
  let all = 0;
  const missing = [];
  for (const g of HOWTO_GUIDES)
    g.steps.forEach((st, i) => {
      if (!st.page || !st.highlight) return;
      all++;
      const hit = resolveShot({ guide_id: g.id, step: i + 1 });
      if ("error" in hit) missing.push(`${g.id}#${i + 1} ${st.highlight}`);
      else ok++;
    });
  // Some buttons sit below the fold or only appear for a person without access (e.g. Request access).
  assert.ok(ok / all >= 0.8, `only ${ok}/${all} guide buttons have a box; missing: ${missing.join("; ")}`);
});

test("resolveShot: by guide step, by path + label, by label; unknown gives an error", () => {
  const g = resolveShot({ guide_id: "report-it-problem", step: 1 });
  assert.equal(g.label, "New ticket");
  assert.equal(resolveShot({ path: `${O}/billing?tab=register`, label: "Add charge" }).label, "Add charge");
  assert.equal(resolveShot({ label: "Pick up" }).page, "/tickets");
  assert.ok("error" in resolveShot({ guide_id: "no-such-guide" }));
  assert.ok("error" in resolveShot({ label: "zzzz no such button" }));
});

test("RBAC: no picture of a page or button the person may not use", () => {
  const pick = resolveShot({ label: "Pick up" });
  assert.equal(mayUse(pick, { perms: [] }), false);
  assert.equal(mayUse(pick, { perms: ["it"] }), true);
  const del = resolveShot({ path: "/tickets?selected=DA-0042", label: "Delete" });
  assert.equal(mayUse(del, { perms: ["it"] }), false, "Delete needs Delete tickets");
  assert.equal(mayUse(del, { perms: ["it", "delete_tickets"] }), true);
  const charge = resolveShot({ path: "/billing?tab=register", label: "Add charge" });
  assert.equal(mayUse(charge, { perms: ["billing_view"] }), false);
  assert.equal(mayUse(resolveShot({ label: "Book a meeting room" }), { perms: [] }), true);
  assert.match(noPermissionText(pick).note, /don't have permission/);
});

test("answer: the plain WebP image (never SVG), red-box coordinates, the annotated page attached, the live-page link", () => {
  const hit = resolveShot({ path: "/tickets?selected=DA-0042", label: "Pick up" });
  const text = showMeText(hit, O, true);
  const content = showMeContent(hit, text, "UklGRg==", "<p>annotated</p>");
  assert.equal(content[0].type, "text");
  assert.equal(content[1].type, "image");
  assert.equal(content[1].mimeType, "image/webp");
  assert.ok(!content.some((c) => c.type === "image" && /svg/i.test(c.mimeType)));
  const j = JSON.parse(content[0].text);
  assert.deepEqual(j.redBox, { x: hit.box[0], y: hit.box[1], width: hit.box[2], height: hit.box[3], screenshotWidth: 1280, screenshotHeight: 800 });
  assert.equal(j.annotatedFile, "Pick-up-annotated.html");
  assert.equal(content[2].type, "resource");
  assert.equal(content[2].resource.mimeType, "text/html");
  assert.equal(content[2].resource.uri, "houzs-hub-file://screenshot/tickets-selected-DA-0042/Pick-up-annotated.html");
  assert.equal(Buffer.from(content[2].resource.blob, "base64").toString("utf8"), "<p>annotated</p>");
  assert.doesNotMatch(JSON.stringify(content), /\/api\/mcp\/(shot|export)|expires|annotatedImage/);
  assert.doesNotMatch(content[2].resource.uri + j.annotatedFile, /%/);
  assert.equal(j.openThePage, `${O}/tickets?highlight=Pick%20up`, "the demo ticket is not linked");
  assert.equal(j.note, TEST_DATA_NOTE);
  const plainOnly = showMeContent(hit, showMeText(hit, O, false), "A", null);
  assert.equal(plainOnly.length, 2);
  assert.equal(JSON.parse(plainOnly[0].text).annotatedFile, undefined);
  assert.equal(livePage("/billing?tab=register&selected=X"), "/billing?tab=register");
});

test("annotated page: no SVG, no script, escaped caption, box in percent", () => {
  const hit = resolveShot({ label: "Pick up" });
  const html = annotatedHtml(hit, "UklGRg==", 'Press "<b>x</b>"');
  assert.doesNotMatch(html, /<svg|<script|javascript:/i);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(html, /left:\d+(\.\d+)?%;top:\d+(\.\d+)?%/);
  assert.match(html, /data:image\/webp;base64,UklGRg==/);
});

test("wiring: listed for everyone, read-only; the tool sends showMeContent and no link route exists", () => {
  assert.equal(TOOL_NEEDS.show_me, null);
  assert.equal(SHOW_ME_TOOL.annotations.readOnlyHint, true);
  const mcp = readdirSync(join(here, "../src/routes/mcp/connector")).map((part) => readFileSync(join(here, "../src/routes/mcp/connector", part), "utf8")).join("\n");
  const fn = mcp.slice(mcp.indexOf("async function showMeTool"), mcp.indexOf("/** The real I/O for services/mcp/write-actions.ts"));
  assert.match(fn, /showMeContent\(/);
  assert.match(fn, /mayUse\(hit, id\.user\)/);
  assert.doesNotMatch(fn, /svg/i);
  assert.doesNotMatch(mcp, /app\.get\("\/(shot|export)\/:token"/);
  assert.doesNotMatch(mcp, /mcp-exports|EXPORT_TTL|FILES\.put/);
  assert.match(mcp, /if \(name === "show_me"\) return showMeTool/);
});
