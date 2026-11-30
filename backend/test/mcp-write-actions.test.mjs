import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACTION_ALLOWLIST,
  ACTION_PERMISSION,
  ACTIONS_PER_DAY,
  actionBodyAllowed,
  allowlistedAction,
  armConfirmedAction,
  cancelAction,
  confirmAction,
  isAllowlisted,
  myDayStartIso,
  proposeAction,
  resolveAssignee,
  takeConfirmedAction,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TICKET_TYPES,
  TOOL_ACTION,
  WRITE_ACTIONS,
} from "../src/services/mcp/write-actions.ts";
import {
  AnswerCache,
  PROMPT_TOOLS,
  ROLE_PROMPTS,
  rolePromptText,
  TOOL_NEEDS,
  toolAllowed,
  withHubLinks,
} from "../src/services/mcp/visibility.ts";

const O = "https://support.example";
const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const connectorSource = () => ["index", "oauth", "shared", "tools"].map((part) => src(`../src/routes/mcp/connector/${part}.ts`)).join("\n");
const NOW = Date.parse("2026-11-27T02:00:00Z"); // 10:00 Malaysia

function memStore(on = {}) {
  const rows = new Map();
  const sw = { main: false, ticket: false, ticket_comment: false, ticket_update: false, ...on };
  return {
    rows,
    sw,
    async switches() {
      return { ...sw };
    },
    async confirmedSince(userId, sinceIso) {
      return [...rows.values()].filter((r) => r.userId === userId && r.usedAt && r.usedAt >= sinceIso).length;
    },
    async create(newRow) {
      rows.set(newRow.id, { ...newRow, payload: structuredClone(newRow.payload), usedAt: null, cancelledAt: null });
    },
    async peekKind(id, tokenId, userId, nowIso) {
      const row = rows.get(id);
      return row && row.tokenId === tokenId && row.userId === userId && !row.usedAt && !row.cancelledAt && row.expiresAt > nowIso ? row.kind : null;
    },
    async claim(id, tokenId, userId, nowIso) {
      const row = rows.get(id);
      if (!row || row.tokenId !== tokenId || row.userId !== userId || row.usedAt || row.cancelledAt || row.expiresAt <= nowIso) return null;
      row.usedAt = nowIso;
      return { kind: row.kind, payload: row.payload, summary: row.summary };
    },
    async finish(id, status, note) {
      const row = rows.get(id);
      if (row) Object.assign(row, { status, note, payload: {} });
    },
    async cancel(id, tokenId, userId, nowIso) {
      const row = rows.get(id);
      if (!row || row.tokenId !== tokenId || row.userId !== userId || row.usedAt || row.cancelledAt) return false;
      row.cancelledAt = nowIso;
      return true;
    },
  };
}

function fakeHub(perms = ["it"]) {
  const hub = {
    perms,
    writes: [],
    tickets: new Map([["HC-0042", { code: "HC-0042", title: "Printer offline", status: "open", assigneeId: null }]]),
    systems: [
      { code: "HC", name: "Houzs Century", active: 1 },
      { code: "OLD", name: "Retired", active: 0 },
    ],
    users: [
      { id: 7, name: "Alice Tan" },
      { id: 9, name: "Ben Lim" },
      { id: 11, name: "Ben Ong" },
    ],
  };
  const deny = { status: 403, body: { error: "You do not have permission for this" } };
  hub.read = async (path) => {
    if (path === "/api/v1/dev/systems") return { status: 200, body: { systems: hub.systems } };
    if (path === "/api/v1/dev/users") return { status: 200, body: { users: hub.users } };
    if (!hub.perms.includes("it")) return { status: 403, body: { error: "Not available to your role" } };
    const ticketMatch = path.match(/^\/api\/v1\/dev\/tickets\/([^/]+)$/);
    if (ticketMatch) {
      const ticket = hub.tickets.get(decodeURIComponent(ticketMatch[1]));
      return ticket ? { status: 200, body: { ticket: { ...ticket } } } : { status: 404, body: { error: "Not found" } };
    }
    return { status: 404, body: { error: "Not found" } };
  };
  hub.write = async (actionId, req) => {
    if (!takeConfirmedAction(actionId, "tok1", req.method, req.path)) return { status: 403, body: { error: "The AI Connector is read-only" } };
    if (!hub.perms.includes("it")) return deny;
    hub.writes.push(req);
    if (req.method === "POST" && req.path === "/api/v1/dev/tickets") {
      const code = "HC-0043";
      hub.tickets.set(code, { code, title: req.body.title, status: "open", assigneeId: null });
      return { status: 201, body: { code } };
    }
    const code = req.path.split("/")[5];
    const ticket = hub.tickets.get(code);
    if (!ticket) return { status: 404, body: { error: "Not found" } };
    if (req.method === "PATCH") {
      if (req.body.status) ticket.status = req.body.status;
      if (req.body.assignee_id !== undefined) ticket.assigneeId = req.body.assignee_id;
      return { status: 200, body: { ok: true } };
    }
    return { status: 201, body: { ok: true, event_id: 1 } };
  };
  return hub;
}

const deps = (store, hub, over = {}) => ({
  store,
  tokenId: "tok1",
  userId: 7,
  userName: "Alice Tan",
  origin: O,
  read: hub.read,
  write: (id, req) => {
    armConfirmedAction(id, "tok1", req.method, req.path);
    return hub.write(id, req);
  },
  now: () => NOW,
  ...over,
});

const ALL_ON = { main: true, ticket: true, ticket_comment: true, ticket_update: true };

test("propose: stores one pending action and writes nothing to the hub", async () => {
  for (const [kind, args] of [
    ["ticket", { system: "hc", title: "VPN down", description: "Since 9 am", priority: "high" }],
    ["ticket_comment", { code: "HC-0042", body: "Checking the cable" }],
    ["ticket_update", { code: "HC-0042", status: "closed", assignee: "me" }],
  ]) {
    const store = memStore(ALL_ON);
    const hub = fakeHub();
    const outcome = await proposeAction(deps(store, hub), kind, args);
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    assert.match(outcome.confirmationId, /^mcpa_[a-f0-9]{24}$/);
    assert.equal(hub.writes.length, 0, `${kind}: nothing written`);
    assert.equal(store.rows.size, 1);
    assert.equal(hub.tickets.get("HC-0042").status, "open");
  }
});

test("propose: summaries say what will happen; defaults and validation", async () => {
  const store = memStore(ALL_ON);
  const hub = fakeHub();
  const proposal = await proposeAction(deps(store, hub), "ticket", { system: "HC", title: "VPN down" });
  assert.match(proposal.summary, /Houzs Century \(HC\)/);
  assert.match(proposal.summary, /Priority: medium\. Type: bug\. Reporter: Alice Tan/);
  const confirmation = await proposeAction(deps(store, hub), "ticket_comment", { code: "hc-0042", body: "Hi" });
  assert.match(confirmation.summary, /internal \(IT only\)/);
  const pub = await proposeAction(deps(store, hub), "ticket_comment", { code: "HC-0042", body: "Hi", visibility: "public" });
  assert.match(pub.warnings.join(" "), /reporter will see/);
  const u = await proposeAction(deps(store, hub), "ticket_update", { code: "HC-0042", status: "close", assignee: "Alice" });
  assert.match(u.summary, /Assignee: nobody → Alice Tan/);
  assert.match(u.summary, /Status: Open → Closed/);

  const bad = async (kind, args, re) => {
    const outcome = await proposeAction(deps(store, hub), kind, args);
    assert.equal(outcome.ok, false, JSON.stringify(args));
    assert.match(outcome.text, re);
  };
  await bad("ticket", { system: "OLD", title: "x" }, /No active system OLD/);
  await bad("ticket", { system: "HC", title: "" }, /title/);
  await bad("ticket", { system: "HC", title: "x", priority: "urgent!" }, /Priority/);
  await bad("ticket_comment", { code: "HC-9999", body: "x" }, /No ticket HC-9999/);
  await bad("ticket_comment", { code: "HC-0042", body: "   " }, /comment text/);
  await bad("ticket_update", { code: "HC-0042" }, /status and \/ or an assignee/);
  await bad("ticket_update", { code: "HC-0042", status: "open" }, /Nothing to change/);
  await bad("ticket_update", { code: "HC-0042", assignee: "Ben" }, /matches 2 people/);
  await bad("ticket_update", { code: "HC-0042", status: "deleted" }, /Status is one of/);
});

test("confirm: ONE write through the hub's own route; a second confirm does nothing", async () => {
  const store = memStore(ALL_ON);
  const hub = fakeHub();
  const proposal = await proposeAction(deps(store, hub), "ticket_update", { code: "HC-0042", status: "in_progress", assignee: "me" });
  const c1 = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(c1.ok, true, c1.text);
  assert.match(c1.text, /Done: updated HC-0042\. https:\/\/support\.example\/tickets\/HC-0042/);
  assert.deepEqual(hub.writes, [{ method: "PATCH", path: "/api/v1/dev/tickets/HC-0042", body: { assignee_id: 7, status: "in_progress" } }]);
  assert.equal(c1.target, "ticket_update:HC-0042");
  const c2 = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(c2.ok, false);
  assert.equal(c2.status, 404);
  assert.equal(hub.writes.length, 1, "single use");
});

test("confirm: create and comment hit POST routes with only the screen's fields", async () => {
  const store = memStore(ALL_ON);
  const hub = fakeHub();
  const proposal = await proposeAction(deps(store, hub), "ticket", { system: "HC", title: "VPN down", description: "since 9", priority: "high", type: "bug" });
  const confirmation = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.match(confirmation.text, /ticket HC-0043 created/);
  assert.equal(confirmation.target, "ticket:HC-0043");
  const q = await proposeAction(deps(store, hub), "ticket_comment", { code: "HC-0042", body: "On it" });
  await confirmAction(deps(store, hub), q.confirmationId);
  assert.deepEqual(hub.writes, [
    { method: "POST", path: "/api/v1/dev/tickets", body: { system_code: "HC", title: "VPN down", description: "since 9", type: "bug", priority: "high", reporter_name: "Alice Tan" } },
    { method: "POST", path: "/api/v1/dev/tickets/HC-0042/comments", body: { body: "On it", visibility: "internal" } },
  ]);
  for (const row of store.rows.values()) assert.deepEqual(row.payload, {});
});

test("confirm: another token or person, expiry, cancel", async () => {
  const store = memStore(ALL_ON);
  const hub = fakeHub();
  const proposal = await proposeAction(deps(store, hub), "ticket_comment", { code: "HC-0042", body: "x" });
  assert.equal((await confirmAction(deps(store, hub, { tokenId: "tok2" }), proposal.confirmationId)).status, 404);
  assert.equal((await confirmAction(deps(store, hub, { userId: 9 }), proposal.confirmationId)).status, 404);
  assert.equal((await confirmAction(deps(store, hub, { now: () => NOW + 11 * 60_000 }), proposal.confirmationId)).status, 404);
  assert.equal((await cancelAction(deps(store, hub), proposal.confirmationId)).ok, true);
  assert.equal((await confirmAction(deps(store, hub), proposal.confirmationId)).status, 404);
  assert.equal((await cancelAction(deps(store, hub), proposal.confirmationId)).ok, false);
  assert.equal((await confirmAction(deps(store, hub), "nonsense")).status, 400);
  assert.equal(hub.writes.length, 0);
});

test("confirm: an update is refused if the ticket changed since the summary", async () => {
  const store = memStore(ALL_ON);
  const hub = fakeHub();
  const proposal = await proposeAction(deps(store, hub), "ticket_update", { code: "HC-0042", status: "closed" });
  hub.tickets.get("HC-0042").assigneeId = 9;
  const confirmation = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(confirmation.status, 409);
  assert.match(confirmation.text, /changed by someone/);
  assert.equal(hub.writes.length, 0);
});

test("confirm: daily cap", async () => {
  const store = memStore(ALL_ON);
  const hub = fakeHub();
  for (let i = 0; i < ACTIONS_PER_DAY; i++) store.rows.set(`x${i}`, { userId: 7, usedAt: new Date(NOW - 60_000).toISOString() });
  store.rows.set("yesterday", { userId: 7, usedAt: new Date(NOW - 11 * 3600_000).toISOString() }); // 23:00 MYT the day before
  const proposal = await proposeAction(deps(store, hub), "ticket_comment", { code: "HC-0042", body: "x" });
  const confirmation = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(confirmation.status, 429);
  assert.match(confirmation.text, new RegExp(`limit of ${ACTIONS_PER_DAY}`));
  assert.equal(hub.writes.length, 0);
  assert.equal(myDayStartIso(NOW), "2026-11-26T16:00:00.000Z");
});

test("switches: main off or the action's own switch off refuses propose and confirm", async () => {
  const hub = fakeHub();
  assert.match((await proposeAction(deps(memStore({ ...ALL_ON, main: false }), hub), "ticket", { system: "HC", title: "x" })).text, /AI actions are switched off/);
  assert.match((await proposeAction(deps(memStore({ ...ALL_ON, ticket: false }), hub), "ticket", { system: "HC", title: "x" })).text, /"Create IT tickets" is switched off/);

  const store = memStore(ALL_ON);
  const proposal = await proposeAction(deps(store, hub), "ticket_update", { code: "HC-0042", status: "closed" });
  store.sw.ticket_update = false;
  const confirmation = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(confirmation.status, 403);
  assert.match(confirmation.text, /switched off/);
  store.sw.ticket_update = true;
  assert.equal((await confirmAction(deps(store, hub), proposal.confirmationId)).ok, true);
  store.sw.main = false;
  const p2 = { confirmationId: "mcpa_" + "a".repeat(24) };
  assert.match((await confirmAction(deps(store, hub), p2.confirmationId)).text, /AI actions are switched off/);
  assert.equal(hub.writes.length, 1);
});

test("switches: every action defaults OFF (no settings row = off)", async () => {
  const switches = await memStore().switches();
  assert.deepEqual(switches, { main: false, ticket: false, ticket_comment: false, ticket_update: false });
  const real = src("../src/services/mcp/write-actions.ts");
  assert.match(real, /const off = \{ main: false, ticket: false, ticket_comment: false, ticket_update: false \}/);
  assert.match(src("../src/db/migrations/025_mcp_write_actions.sql"), /enabled integer NOT NULL DEFAULT 0/);
});

test("permission: without IT tickets the hub refuses the read at propose and the write at confirm", async () => {
  const store = memStore(ALL_ON);
  const noIt = fakeHub([]);
  const proposal = await proposeAction(deps(store, noIt), "ticket_comment", { code: "HC-0042", body: "x" });
  assert.equal(proposal.ok, false);
  assert.equal(proposal.status, 403);
  assert.match(proposal.text, /do not have permission for ticket HC-0042/);

  const hub = fakeHub(["it"]);
  const q = await proposeAction(deps(store, hub), "ticket", { system: "HC", title: "x" });
  hub.perms = [];
  const confirmation = await confirmAction(deps(store, hub), q.confirmationId);
  assert.equal(confirmation.ok, false);
  assert.equal(confirmation.status, 403);
  assert.equal(confirmation.text, "Not done - the hub refused: You do not have permission for this");
  assert.equal(hub.writes.length, 0);
});

test("fence: only the three ticket routes, and only the screen's fields", () => {
  assert.deepEqual(ACTION_ALLOWLIST.map((a) => `${a.method} ${a.path}`), ["POST /api/v1/dev/tickets", "POST /api/v1/dev/tickets/:code/comments", "PATCH /api/v1/dev/tickets/:code"]);
  assert.equal(isAllowlisted("PATCH", "/api/v1/dev/tickets/HC-0042"), true);
  for (const [httpMethod, requestPath] of [
    ["DELETE", "/api/v1/dev/tickets/HC-0042"],
    ["DELETE", "/api/v1/dev/tickets/HC-0042/comments/5"],
    ["POST", "/api/v1/dev/tickets/HC-0042/pickup"],
    ["POST", "/api/v1/dev/tickets/reorder"],
    ["PATCH", "/api/v1/dev/tickets/HC-0042/comments/5"],
    ["POST", "/api/v1/dev/billing/charges"],
    ["PATCH", "/api/v1/dev/accounts/1"],
    ["POST", "/api/v1/dev/admin/users"],
    ["PATCH", "/api/v1/dev/tickets/../admin/users/1"],
  ]) assert.equal(isAllowlisted(httpMethod, requestPath), false, `${httpMethod} ${requestPath}`);
  assert.equal(allowlistedAction("ticket_update", "HC-0042/../x"), null);
  assert.equal(allowlistedAction("delete_ticket", "HC-0042"), null);

  assert.equal(actionBodyAllowed("ticket_update", { status: "closed" }), true);
  assert.equal(actionBodyAllowed("ticket_update", { assignee_id: null }), true);
  assert.equal(actionBodyAllowed("ticket_update", { priority: "high" }), false);
  assert.equal(actionBodyAllowed("ticket_update", { module: "x", status: "open" }), false);
  assert.equal(actionBodyAllowed("ticket_update", { status: "gone" }), false);
  assert.equal(actionBodyAllowed("ticket_update", { assignee_id: "7" }), false);
  assert.equal(actionBodyAllowed("ticket_update", {}), false);
  assert.equal(actionBodyAllowed("ticket_comment", { body: "x", visibility: "internal" }), true);
  assert.equal(actionBodyAllowed("ticket_comment", { body: "x", visibility: "internal", status: "closed" }), false);
  assert.equal(actionBodyAllowed("ticket", { system_code: "HC", title: "t", reporter_name: "A" }), true);
  assert.equal(actionBodyAllowed("ticket", { system_code: "HC", title: "t", reporter_name: "A", reporter_external_id: "x" }), false);
  assert.equal(actionBodyAllowed("ticket", ["x"]), false);
});

test("fence: an armed write passes once, for its own token + method + path only", () => {
  armConfirmedAction("mcpa_1", "tokA", "PATCH", "/api/v1/dev/tickets/HC-1");
  assert.equal(takeConfirmedAction("mcpa_1", "tokB", "PATCH", "/api/v1/dev/tickets/HC-1"), false);
  assert.equal(takeConfirmedAction("mcpa_1", "tokA", "PATCH", "/api/v1/dev/tickets/HC-1"), false);
  armConfirmedAction("mcpa_2", "tokA", "PATCH", "/api/v1/dev/tickets/HC-1");
  assert.equal(takeConfirmedAction("mcpa_2", "tokA", "DELETE", "/api/v1/dev/tickets/HC-1"), false);
  armConfirmedAction("mcpa_3", "tokA", "PATCH", "/api/v1/dev/tickets/HC-1");
  assert.equal(takeConfirmedAction("mcpa_3", "tokA", "PATCH", "/api/v1/dev/tickets/HC-1"), true);
  assert.equal(takeConfirmedAction("mcpa_3", "tokA", "PATCH", "/api/v1/dev/tickets/HC-1"), false);
  armConfirmedAction("mcpa_4", "tokA", "DELETE", "/api/v1/dev/tickets/HC-1");
  assert.equal(takeConfirmedAction("mcpa_4", "tokA", "DELETE", "/api/v1/dev/tickets/HC-1"), false);
  assert.equal(takeConfirmedAction(undefined, "tokA", "PATCH", "/api/v1/dev/tickets/HC-1"), false);
});

test("fence: devAuth lets an hbmcp_ token write only through takeConfirmedAction", () => {
  const auth = src("../src/middleware/dev-auth.ts");
  assert.match(auth, /if \(isWrite && !actionId\) return c\.json\(\{ error: "The AI Connector is read-only" \}, 403\)/);
  assert.match(auth, /if \(isWrite && !takeConfirmedAction\(actionId, tokenId, c\.req\.method, c\.req\.path\)\)/);
  const mcp = connectorSource();
  assert.equal((mcp.match(/armConfirmedAction\(/g) ?? []).length, 1, "armed in exactly one place (innerAction)");
});

test("status / priority / type lists match db/schema.ts", () => {
  const schema = src("../src/db/schema.ts");
  const readNameList = (name) => JSON.parse(`[${schema.match(new RegExp(`export const ${name} = \\[([^\\]]*)\\]`))[1].replace(/\s+/g, " ").replace(/,\s*$/, "")}]`);
  assert.deepEqual(readNameList("TICKET_STATUSES"), [...TICKET_STATUSES]);
  assert.deepEqual(readNameList("TICKET_PRIORITIES"), [...TICKET_PRIORITIES]);
  assert.deepEqual(readNameList("TICKET_TYPES"), [...TICKET_TYPES]);
});

test("resolveAssignee: me, none, id, unique name", () => {
  const users = [{ id: 7, name: "Alice Tan" }, { id: 9, name: "Ben Lim" }];
  assert.deepEqual(resolveAssignee("me", users, 7), { id: 7, name: "Alice Tan" });
  assert.deepEqual(resolveAssignee("none", users, 7), { id: null, name: "nobody" });
  assert.deepEqual(resolveAssignee("9", users, 7), { id: 9, name: "Ben Lim" });
  assert.deepEqual(resolveAssignee("ben", users, 7), { id: 9, name: "Ben Lim" });
  assert.match(resolveAssignee("42", users, 7).error, /No active hub user/);
});

const WRITE_META = { toolAction: TOOL_ACTION, permission: ACTION_PERMISSION, actions: WRITE_ACTIONS };
const listFor = (perms, sw = { main: false }) => Object.keys({ ...TOOL_NEEDS, ...Object.fromEntries(Object.keys(TOOL_ACTION).map((k) => [k, 1])), confirm_action: 1, cancel_action: 1 }).filter((n) => toolAllowed(n, perms, sw, WRITE_META));

test("P1: tools follow the hub permissions; write tools only while switched on", () => {
  const staff = listFor([]);
  const HELP = ["explain_error", "explain_screen", "glossary", "how_to", "module_overview", "onboarding", "show_me", "where_is"];
  assert.deepEqual(staff.sort(), ["daily_brief", "erp_get", ...HELP, "list_endpoints", "list_modules", "meetings_today", "whoami"].sort());
  const it = listFor(["it"]);
  for (const toolName of ["ticket_summary", "tickets_today", "search", "fetch", "export_excel", "data_gaps"]) assert.ok(it.includes(toolName), toolName);
  assert.ok(!it.includes("health_summary"));
  assert.ok(listFor(["health_view"]).includes("health_summary"));
  assert.ok(listFor(["billing_view"]).includes("data_gaps"));
  for (const toolName of ["propose_ticket", "confirm_action", "cancel_action"]) assert.ok(!it.includes(toolName), `${toolName} hidden while off`);

  const on = listFor(["it"], { main: true, ticket: true, ticket_comment: false, ticket_update: false });
  assert.ok(on.includes("propose_ticket") && on.includes("confirm_action") && on.includes("cancel_action"));
  assert.ok(!on.includes("propose_ticket_comment") && !on.includes("propose_ticket_update"));
  assert.ok(!listFor(["it"], { main: false, ticket: true }).includes("propose_ticket"), "main switch gates all");
  assert.ok(!listFor([], ALL_ON).includes("propose_ticket"), "no IT tickets permission: hidden even when on");
  assert.ok(!listFor([], ALL_ON).includes("confirm_action"));
});

test("P1: every listed tool in routes/mcp/connector/ has a visibility rule", () => {
  const mcp = connectorSource() + src("../src/services/mcp/period-tools.ts");
  const names = [...mcp.matchAll(/\bname: "([a-z_]+)",\s*\n?\s*title:/g)].map((m) => m[1]);
  assert.ok(names.length >= 15, String(names.length));
  for (const toolName of names) assert.ok(toolName in TOOL_NEEDS || toolName in TOOL_ACTION || toolName === "confirm_action" || toolName === "cancel_action", `no rule for ${toolName}`);
  assert.match(connectorSource(), /You do not have access to this in the hub/);
});

test("P2: role prompts exist, use listed tools, and render", () => {
  assert.deepEqual(ROLE_PROMPTS.map((p) => p.name), ["it_morning_triage", "my_tickets_review", "it_manager_weekly"]);
  for (const prompt of ROLE_PROMPTS) {
    assert.ok(PROMPT_TOOLS[prompt.name]?.length, prompt.name);
    const promptText = rolePromptText(prompt.name, { system: "hc" });
    for (const tool of PROMPT_TOOLS[prompt.name].filter((x) => x !== "daily_brief")) assert.ok(promptText.includes(tool), `${prompt.name} mentions ${tool}`);
  }
  assert.match(rolePromptText("it_morning_triage", { system: "hc;drop" }), /system HCDROP/);
  assert.equal(rolePromptText("nope", {}), null);
  const ok = (n) => toolAllowed(n, [], { main: false }, WRITE_META);
  assert.deepEqual(Object.keys(PROMPT_TOOLS).filter((p) => ok(PROMPT_TOOLS[p][0])), ["daily-brief", "how_do_i", "explain_this_error", "my_first_week"]);
});

test("P3/P5: hub link on the answer and a url on every ticket row", () => {
  const v = withHubLinks("tickets_overdue", { overdue: [{ code: "HC-1", title: "a" }, { code: "HK-2", url: "x" }], bySystem: { HC: 1 } }, O);
  assert.equal(v.hubLink, `${O}/reports`);
  assert.equal(v.overdue[0].url, `${O}/tickets/HC-1`);
  assert.equal(v.overdue[1].url, "x");
  assert.deepEqual(v.bySystem, { HC: 1 });
  assert.equal(withHubLinks("health_summary", {}, O).hubLink, `${O}/health`);
  const mcp = connectorSource();
  assert.match(mcp, /outputSchema: QUICK_OUTPUT_SCHEMA/);
  assert.match(mcp, /structuredContent: value/);
});

test("P4: 60 s per person + permissions + arguments; dropped after a write", () => {
  const cache = new AnswerCache(60_000, 3);
  const cacheKey = AnswerCache.key(7, ["it"], "ticket_summary", { b: 1, a: 2 });
  assert.equal(cacheKey, AnswerCache.key(7, ["it"], "ticket_summary", { a: 2, b: 1 }), "argument order does not matter");
  assert.notEqual(cacheKey, AnswerCache.key(9, ["it"], "ticket_summary", { a: 2, b: 1 }), "per person");
  assert.notEqual(cacheKey, AnswerCache.key(7, ["it", "billing_view"], "ticket_summary", { a: 2, b: 1 }), "per permissions");
  cache.set(cacheKey, "A", 0);
  assert.equal(cache.get(cacheKey, 59_999), "A");
  assert.equal(cache.get(cacheKey, 60_000), null);
  cache.set(cacheKey, "A", 0);
  cache.dropUser(7);
  assert.equal(cache.get(cacheKey, 1), null);
  for (let i = 0; i < 5; i++) cache.set(`9|x|${i}`, i, 0);
  assert.ok(cache.get("9|x|4", 1) === 4);
});
