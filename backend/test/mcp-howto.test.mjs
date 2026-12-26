import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOWTO_GUIDES, HOWTO_TOOLS, NO_GUIDE_NOTE, matchErrors, redactQuestion, runHowtoTool, screenForLabels, screenForPath, whereIs } from "../src/services/mcp/howto/index.ts";
import { GLOSSARY, MODULES, ONBOARDING } from "../src/services/mcp/howto/reference.ts";
import { ERRORS } from "../src/services/mcp/howto/errors.ts";
import { SCREENS } from "../src/services/mcp/howto/screens.ts";
import { PAGE_GATES, canOpenPage, gateForPage, hubLink } from "../src/services/mcp/howto/types.ts";
import { TOOL_NEEDS } from "../src/services/mcp/visibility.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const FRONT = join(here, "../../frontend/src");
const BACK = join(here, "../src");

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const entryPath = join(dir, entry);
    if (statSync(entryPath).isDirectory()) walk(entryPath, out);
    else if (/\.(tsx?|jsx?)$/.test(entry) && !/\.test\./.test(entry)) out.push(entryPath);
  }
  return out;
}

const frontRaw = walk(FRONT).map((f) => readFileSync(f, "utf8")).join("\n");
const frontCollapsed = frontRaw.replace(/\s+/g, " ");
const frontJsx = frontCollapsed.replace(/>\s+/g, ">").replace(/\s+</g, "<");
// Labels split over JSX lines still match.
const labelInFrontend = (label) => {
  const l = label.replace(/\s+/g, " ").trim();
  return !!l && (frontRaw.includes(l) || frontCollapsed.includes(l) || frontJsx.includes(l));
};
const backendCorpus = walk(BACK)
  .filter((f) => !/^mcp-howto/.test(basename(f)))
  .map((f) => readFileSync(f, "utf8"))
  .join("\n");

const ROUTES = [...readFileSync(join(FRONT, "main.tsx"), "utf8").matchAll(/path="([^"]+)"/g)].map((m) => m[1]).filter((p) => p !== "*");
const routeExists = (page) => {
  const segs = page.split("?")[0].split("/");
  return ROUTES.some((route) => {
    const rs = route.split("/");
    return rs.length === segs.length && rs.every((s, i) => s.startsWith(":") || segs[i].startsWith(":") || s === segs[i]);
  });
};
const quoted = (t) => [...(t ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
const ids = new Set(HOWTO_GUIDES.map((g) => g.id));
const O = "https://support.example";

test("guides: unique ids and every SOP field filled", () => {
  assert.equal(ids.size, HOWTO_GUIDES.length);
  assert.ok(HOWTO_GUIDES.length >= 25, String(HOWTO_GUIDES.length));
  for (const g of HOWTO_GUIDES) {
    for (const field of ["title", "purpose", "who", "permission", "page", "sidebar", "undo", "workedExample", "contact"]) assert.ok(String(g[field]).trim(), `${g.id}.${field}`);
    for (const field of ["keywords", "prerequisites", "steps", "checkBefore", "result", "warnings", "commonMistakes", "related"]) assert.ok(Array.isArray(g[field]), `${g.id}.${field}`);
    assert.ok(g.steps.length >= 2, `${g.id} steps`);
    assert.ok(g.keywords.length >= 3, `${g.id} keywords`);
    assert.ok(g.result.length && g.warnings.length && g.commonMistakes.length && g.prerequisites.length, `${g.id} lists`);
    assert.ok(Array.isArray(g.approvals) && Array.isArray(g.deadlines) && Array.isArray(g.fields), g.id);
    assert.ok(g.steps.some((s) => s.highlight && s.page), `${g.id}: at least one step links with ?highlight=`);
  }
});

test("guides: every page path exists in the frontend router", () => {
  const bad = [];
  for (const g of HOWTO_GUIDES) {
    if (!routeExists(g.page)) bad.push(`${g.id}: ${g.page}`);
    for (const step of g.steps) if (step.page && !routeExists(step.page)) bad.push(`${g.id} step: ${step.page}`);
  }
  assert.deepEqual(bad, []);
});

test("guides: every quoted label, highlight and field label exists in frontend/src", () => {
  const bad = [];
  for (const g of HOWTO_GUIDES) {
    const labels = [...g.fields.map((f) => f.label)];
    for (const step of g.steps) {
      labels.push(...quoted(step.do), ...quoted(step.check), ...quoted(step.then));
      if (step.highlight) labels.push(step.highlight);
    }
    for (const l of labels) if (!labelInFrontend(l)) bad.push(`${g.id}: "${l}"`);
  }
  assert.deepEqual(bad, []);
});

test("guides: related / nextStep point at real guides; flows are click by click with roles", () => {
  const bad = [];
  for (const g of HOWTO_GUIDES) {
    for (const relatedId of g.related) if (!ids.has(relatedId)) bad.push(`${g.id} related ${relatedId}`);
    if (g.nextStep && !ids.has(g.nextStep)) bad.push(`${g.id} nextStep ${g.nextStep}`);
    if (g.kind === "flow") assert.ok(g.steps.length >= 6 && g.steps.every((s) => s.role), `${g.id}: a flow names who does each step`);
  }
  assert.deepEqual(bad, []);
  assert.ok(HOWTO_GUIDES.filter((g) => g.kind === "flow").length >= 2);
});

test("guides: English only outside keywords", () => {
  const bad = HOWTO_GUIDES.filter((g) => /[㐀-鿿]/.test(JSON.stringify({ ...g, keywords: [] }))).map((g) => g.id);
  assert.deepEqual(bad, []);
});

test("guides: the scope asked for is covered", () => {
  for (const id of ["report-it-problem", "follow-up-ticket", "triage-ticket", "assign-ticket", "change-ticket-status", "close-ticket", "use-sla-view", "book-meeting-room", "check-system-health", "view-system-billing", "connect-ai-connector", "morning-brief-settings", "group-report", "add-user", "manage-roles", "manage-user-access"])
    assert.ok(ids.has(id), id);
});

test("module overview: pages exist, sidebar and page labels exist in frontend/src", () => {
  const bad = [];
  for (const moduleEntry of MODULES) {
    if (!labelInFrontend(moduleEntry.sidebar)) bad.push(`${moduleEntry.id}: sidebar "${moduleEntry.sidebar}"`);
    for (const keyPage of moduleEntry.keyPages) {
      if (!routeExists(keyPage.path)) bad.push(`${moduleEntry.id}: ${keyPage.path}`);
      if (!labelInFrontend(keyPage.label)) bad.push(`${moduleEntry.id}: "${keyPage.label}"`);
    }
  }
  assert.deepEqual(bad, []);
  assert.equal(new Set(MODULES.map((m) => m.id)).size, MODULES.length);
});

test("glossary: unique terms, pages exist, English definitions, the asked terms are there", () => {
  assert.equal(new Set(GLOSSARY.map((t) => t.term.toLowerCase())).size, GLOSSARY.length);
  assert.deepEqual(GLOSSARY.filter((t) => (t.page && !routeExists(t.page)) || /[㐀-鿿]/.test(t.definition)).map((t) => t.term), []);
  for (const term of ["SLA", "Priority", "Module", "System"]) assert.ok(GLOSSARY.some((g) => g.term === term), term);
});

test("onboarding: every guide id and page exists", () => {
  const bad = [];
  for (const onboarding of ONBOARDING)
    for (const day of onboarding.days) {
      for (const g of day.guides) if (!ids.has(g)) bad.push(`${onboarding.role}: ${g}`);
      for (const page of day.pages) if (!routeExists(page)) bad.push(`${onboarding.role}: ${page}`);
    }
  assert.deepEqual(bad, []);
});

test("explain_error: every match string is the backend's own text", () => {
  const bad = [];
  for (const errorEntry of ERRORS) for (const matchText of errorEntry.match) if (!backendCorpus.includes(matchText)) bad.push(`${errorEntry.id}: "${matchText}"`);
  assert.deepEqual(bad, []);
  assert.equal(new Set(ERRORS.map((e) => e.id)).size, ERRORS.length);
});

test("screen map: every path is a route, every action / tab label exists, guides are real", () => {
  const bad = [];
  for (const screen of SCREENS) {
    if (!routeExists(screen.path)) bad.push(screen.path);
    for (const action of screen.actions) {
      if (!labelInFrontend(action.label)) bad.push(`${screen.path}: "${action.label}"`);
      if (action.guide && !ids.has(action.guide)) bad.push(`${screen.path}: guide ${action.guide}`);
    }
    for (const tab of screen.tabs) if (!labelInFrontend(tab)) bad.push(`${screen.path}: tab "${tab}"`);
  }
  assert.deepEqual(bad, []);
  for (const route of ROUTES.filter((x) => !["/", "/login", "/forgot-password", "/reset-password", "/ai-connect", "/book/:code", "/accounts"].includes(x))) {
    assert.ok(SCREENS.some((s) => s.path === route), `screen for ${route}`);
    assert.ok(Object.hasOwn(PAGE_GATES, route), `gate for ${route}`);
  }
});

const as = (perms) => ({ user: { perms }, origin: O });
const call = (perms, name, args) => JSON.parse(runHowtoTool(as(perms), name, args).result.content[0].text);

test("RBAC: page gates mirror the portal (Layout.tsx / need(...))", () => {
  assert.equal(canOpenPage("/tickets", { perms: [] }), false);
  assert.equal(canOpenPage("/tickets/HC-1", { perms: ["it"] }), true);
  assert.equal(canOpenPage("/notifications", { perms: ["it"] }), false, "needs it AND notifications");
  assert.equal(canOpenPage("/notifications", { perms: ["it", "notifications"] }), true);
  assert.equal(canOpenPage("/users", { perms: ["roles"] }), true);
  assert.equal(canOpenPage("/roles", { perms: ["users"] }), false);
  assert.equal(canOpenPage("/billing?tab=accounts", { perms: ["billing_view"] }), false, "Account ownership has its own permission");
  assert.equal(canOpenPage("/billing?tab=register", { perms: ["accounts_view"] }), false);
  assert.equal(canOpenPage("/billing?tab=register", { perms: ["billing_view"] }), true);
  assert.equal(canOpenPage("/group-report", { perms: ["users"] }), false);
  assert.equal(canOpenPage("/meetings", { perms: [] }), true);
  assert.equal(canOpenPage("/nope", { perms: ["it", "users", "roles"] }), false, "unknown page = closed");
  assert.deepEqual(gateForPage("/health"), { kind: "perm", any: ["health_view", "health_edit"] });
});

test("RBAC: how_to says canDo false (with the no-permission note) for a person without the permission", () => {
  const no = call([], "how_to", { topic: "triage-ticket" }).guides[0];
  assert.equal(no.canDo, false);
  assert.match(no.note, /don't have permission/);
  assert.equal(call(["it"], "how_to", { topic: "triage-ticket" }).guides[0].canDo, true);
  assert.equal(call([], "how_to", { topic: "manage-meeting-rooms" }).guides[0].canDo, false);
  assert.equal(call(["meeting_rooms"], "how_to", { topic: "manage-meeting-rooms" }).guides[0].canDo, true);
  assert.equal(call(["health_view"], "how_to", { topic: "add-health-check" }).guides[0].canDo, false);
  assert.equal(call(["billing_view"], "how_to", { topic: "add-billing-charge" }).guides[0].canDo, false);
  assert.equal(call(["roles"], "how_to", { topic: "add-user" }).guides[0].canDo, false);
  assert.equal(call([], "how_to", { topic: "book-meeting-room" }).guides[0].canDo, true);
});

test("explain_screen / where_is: actions the person cannot use carry no link", () => {
  const screen = call(["it"], "explain_screen", { path: `${O}/tickets?selected=HC-1` }).screen;
  assert.equal(screen.path, "/tickets");
  const del = screen.actions.find((a) => a.label === "Delete");
  assert.equal(del.canUse, false);
  assert.equal(del.link, undefined);
  assert.equal(screen.actions.find((a) => a.label === "Pick up").link, `${O}/tickets?highlight=Pick%20up`);
  const w = call([], "where_is", { thing: "Add charge" }).results[0];
  assert.equal(w.path, "/billing");
  assert.equal(w.canUse, false);
  assert.equal(call(["billing_edit"], "where_is", { thing: "Add charge" }).results[0].link, `${O}/billing?highlight=Add%20charge`);
});

test("how_to: finds the right guide from plain words (English, Malay, Chinese)", () => {
  const top = (q) => call(["it"], "how_to", { question: q }).guides[0].id;
  assert.equal(top("how do I open a ticket for someone who called"), "report-it-problem");
  assert.equal(top("book a meeting room"), "book-meeting-room");
  assert.equal(top("reset password for a user"), "manage-user-access");
  assert.equal(top("turn on the morning brief"), "morning-brief-settings");
  assert.equal(top("what is past sla"), "use-sla-view");
  assert.equal(top("订会议室"), "book-meeting-room");
  assert.equal(top("tukar status tiket"), "change-ticket-status");
});

test("how_to: steps carry ?highlight= links and press labels; the id topic returns one guide", () => {
  const g = call(["it"], "how_to", { topic: "report-it-problem" }).guides[0];
  assert.equal(g.link, `${O}/tickets`);
  assert.equal(g.steps[0].link, `${O}/tickets?highlight=New%20ticket`);
  assert.equal(g.steps[0].press, "New ticket");
  assert.equal(g.need, undefined, "internal gate not leaked");
  assert.equal(hubLink(O, "/billing?tab=register", "Add charge"), `${O}/billing?tab=register&highlight=Add%20charge`);
  assert.equal(hubLink(O, "/tickets/:code", "Reply"), null);
});

test("gap log: an unanswered question is logged as no-guide, redacted", () => {
  const result = runHowtoTool(as(["it"]), "how_to", { question: "zzqx frobnicate the wibble for ali@example.com 0123456789" });
  assert.equal(result.note, NO_GUIDE_NOTE);
  assert.doesNotMatch(result.target, /example\.com|0123456789/);
  assert.equal(JSON.parse(result.result.content[0].text).matched, false);
  assert.equal(runHowtoTool(as([]), "glossary", { term: "qwertyuiop" }).note, NO_GUIDE_NOTE);
  assert.equal(runHowtoTool(as([]), "explain_error", { text: "zz yy xx" }).note, NO_GUIDE_NOTE);
  assert.equal(runHowtoTool(as([]), "where_is", { thing: "qqqzzz" }).note, NO_GUIDE_NOTE);
  assert.equal(runHowtoTool(as([]), "glossary", { term: "SLA" }).note, "");
  assert.equal(redactQuestion("mail me at a@b.co or +60 12-345 6789"), "mail me at [email] or [number]");
});

test("explain_error, glossary, module_overview, onboarding answer", () => {
  assert.equal(matchErrors("Error: Someone active must still be able to manage roles")[0].id, "lockout");
  assert.equal(matchErrors("Boardroom can be booked for at most 4 hours at a time.")[0].id, "room-rules");
  assert.match(call([], "glossary", { term: "sla" }).terms[0].definition, /24 hours/);
  const moduleOverview = call([], "module_overview", { module: "Meetings" }).modules[0];
  assert.equal(moduleOverview.id, "meetings");
  assert.equal(moduleOverview.canOpen, true);
  assert.equal(call([], "module_overview", { module: "IT" }).modules[0].canOpen, false);
  const ob = call(["it"], "onboarding", { role: "it-staff" });
  assert.equal(ob.days.length, 5);
  assert.ok(ob.days[0].guides.every((g) => g.title));
  assert.equal(screenForLabels(["Book a meeting room", "Today", "Guest links"]).path, "/meetings");
  assert.equal(screenForPath("/").path, "/tickets");
  assert.equal(whereIs("Pick up")[0].action.label, "Pick up");
});

test("tools: listed for everyone, read-only, wired into routes/mcp/connector/ and the admin gap log", () => {
  for (const toolName of HOWTO_TOOLS) {
    assert.ok(Object.hasOwn(TOOL_NEEDS, toolName.name) && TOOL_NEEDS[toolName.name] === null, toolName.name);
    assert.equal(toolName.annotations.readOnlyHint, true);
  }
  const mcp = readdirSync(join(BACK, "routes/mcp/connector")).map((part) => readFileSync(join(BACK, "routes/mcp/connector", part), "utf8")).join("\n");
  assert.match(mcp, /\.\.\.HOWTO_TOOLS/);
  assert.match(mcp, /isHowtoTool\(name\)\) return runHowtoTool/);
  assert.match(mcp, /\$\{HOWTO_INSTRUCTIONS\}/);
  assert.match(readFileSync(join(BACK, "routes/mcp/admin-dashboard.ts"), "utf8"), /WHERE note = \?[\s\S]*NO_GUIDE_NOTE/);
  assert.ok(labelInFrontend("Questions with no guide yet"));
});
