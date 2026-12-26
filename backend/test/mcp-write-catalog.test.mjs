import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppRoutes } from "./support/load-app.mjs";
import { catalogEntryFor, checkChanges, fillPath, HIGH_SWITCH, MODULE_LABELS, moduleSwitchKey, WRITE_CATALOG, WRITE_MODULES, writableEntryFor } from "../src/services/mcp/write-catalog.ts";
import { GENERIC_ACTION_TOOLS, WRAPPER_ENTRY, WRAPPERS } from "../src/services/mcp/write-wrappers.ts";
import { SWITCH_KEYS } from "../src/services/mcp/write-actions.ts";

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
// The portal forwards /api/v1/meetings/* to the meetings code; /directory and /public are refused there (routes/portal/meetings.ts).
const SYS_MEETINGS = "/api/v1/sys/meetings";
const PORTAL_MEETINGS = "/api/v1/meetings";
const NOT_FORWARDED = [/^\/directory/, /^\/public/];

// Hono keeps a param's own pattern (":id{[0-9]+}", ":token{[0-9a-f]{64}}"); the catalog writes ":id".
function plainPath(path) {
  let plain = "";
  for (let i = 0; i < path.length; i++) {
    if (path[i] !== "{") {
      plain += path[i];
      continue;
    }
    let depth = 1;
    while (depth > 0 && ++i < path.length) depth += path[i] === "{" ? 1 : path[i] === "}" ? -1 : 0;
  }
  return plain;
}

async function registeredWrites() {
  const { routes } = await loadAppRoutes();
  const seen = new Map();
  for (const route of routes) {
    if (!WRITE_METHODS.has(route.method)) continue;
    const path = plainPath(route.path);
    seen.set(`${route.method} ${path}`, { method: route.method, path });
    if (path.startsWith(`${SYS_MEETINGS}/`)) {
      const rest = path.slice(SYS_MEETINGS.length);
      if (!NOT_FORWARDED.some((pattern) => pattern.test(rest))) seen.set(`${route.method} ${PORTAL_MEETINGS}${rest}`, { method: route.method, path: PORTAL_MEETINGS + rest });
    }
  }
  return [...seen.values()];
}

const catalogKey = (entry) => `${entry.method} ${entry.path}`;

test("ratchet: every write route the app registers has a catalog entry (normal, high or excluded)", async () => {
  const writes = await registeredWrites();
  assert.ok(writes.length >= 90, `found ${writes.length} write routes`);
  const catalogKeys = new Set(WRITE_CATALOG.map(catalogKey));
  const missing = writes.map((route) => `${route.method} ${route.path}`).filter((key) => !catalogKeys.has(key));
  assert.deepEqual(missing, [], "add these to backend/src/services/mcp/write-catalog.ts");
});

test("ratchet: no catalog entry for a route that no longer exists", async () => {
  const registered = new Set((await registeredWrites()).map((route) => `${route.method} ${route.path}`));
  assert.deepEqual(WRITE_CATALOG.map(catalogKey).filter((key) => !registered.has(key)), []);
});

test("catalog: ids and routes are unique, snake case, and each entry is complete", () => {
  const ids = WRITE_CATALOG.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length, "unique ids");
  assert.equal(new Set(WRITE_CATALOG.map(catalogKey)).size, WRITE_CATALOG.length, "one entry per route");
  for (const entry of WRITE_CATALOG) {
    assert.match(entry.id, /^[a-z][a-z0-9_]*$/, entry.id);
    assert.ok(["normal", "high", "excluded"].includes(entry.tier), entry.id);
    assert.ok(entry.summary.length > 4, `${entry.id} summary`);
    assert.ok(entry.module, `${entry.id} module`);
    if (entry.tier === "excluded") assert.ok(entry.reason, `${entry.id} needs a reason`);
    else {
      assert.ok(entry.needs === null || entry.needs.every((group) => group.length > 0), `${entry.id} needs`);
      assert.ok(MODULE_LABELS[entry.module], `${entry.id}: module ${entry.module} has a label for the admin page`);
      if (entry.read) assert.ok(entry.read.path.startsWith("/api/v1/"), `${entry.id} read`);
      if (entry.kind === "update" || entry.kind === "delete") assert.ok(entry.read || entry.id === "billing_workspace_update", `${entry.id} has a before read`);
    }
  }
});

test("catalog: risk rules hold (deletes, cancels, money, users and roles are high; new users and the sign-in email are excluded)", () => {
  const writable = WRITE_CATALOG.filter((entry) => entry.tier !== "excluded");
  for (const entry of writable) {
    if (entry.method === "DELETE" || entry.kind === "delete" || /cancel/.test(entry.id)) assert.equal(entry.tier, "high", entry.id);
    if (["users", "roles"].includes(entry.module)) assert.equal(entry.tier, "high", entry.id);
    if (entry.module === "billing" && entry.id !== "billing_usage_refresh") assert.equal(entry.tier, "high", `${entry.id}: money`);
  }
  const account = writable.find((entry) => entry.id === "account_update");
  assert.deepEqual(Object.keys(account.body), ["name"], "the sign-in email is never changed through the AI");
  for (const id of ["users_create", "ai_connector_approve", "ai_connector_reject", "account_password", "users_reset_password", "auth_login", "mcp_oauth_token", "meetings_files", "ai_connector_switches"]) {
    assert.equal(WRITE_CATALOG.find((entry) => entry.id === id).tier, "excluded", id);
  }
  for (const entry of WRITE_CATALOG.filter((candidate) => candidate.path.startsWith("/api/v1/sys/") || candidate.path.startsWith("/api/mcp") || candidate.path.startsWith("/api/v1/auth/"))) {
    assert.equal(entry.tier, "excluded", entry.id);
  }
});

test("fence: only non-excluded catalog routes, with safe targets", () => {
  assert.equal(writableEntryFor("PATCH", "/api/v1/dev/tickets/ZZ-0042")?.id, "tickets_update");
  assert.equal(writableEntryFor("POST", "/api/v1/dev/tickets/reorder")?.id, "tickets_reorder");
  assert.equal(writableEntryFor("POST", "/api/v1/meetings/meetings/12/cancel")?.id, "meetings_cancel");
  assert.equal(writableEntryFor("POST", "/api/v1/meetings/meetings/12/end")?.id, "meetings_start_end");
  for (const [method, path] of [
    ["POST", "/api/v1/dev/me/password"],
    ["POST", "/api/v1/dev/admin/users/3/reset-password"],
    ["POST", "/api/v1/auth/login"],
    ["POST", "/api/v1/sys/tickets"],
    ["POST", "/api/v1/ai-connector/admin/actions"],
    ["POST", "/api/v1/ai-connector/admin/actions/all"],
    ["POST", "/api/v1/meetings/meetings/12/files"],
    ["POST", "/api/v1/meetings/meetings/12/delete"],
    ["PATCH", "/api/v1/dev/tickets/../admin/users/1"],
    ["PATCH", "/api/v1/dev/tickets/ZZ-1/extra"],
    ["GET", "/api/v1/dev/tickets/ZZ-1"],
  ]) assert.equal(writableEntryFor(method, path), null, `${method} ${path}`);
  assert.equal(catalogEntryFor("POST", "/api/v1/auth/login")?.tier, "excluded");
  const update = WRITE_CATALOG.find((entry) => entry.id === "tickets_update");
  assert.equal(fillPath(update, { code: "ZZ-0042" }), "/api/v1/dev/tickets/ZZ-0042");
  assert.equal(fillPath(update, { code: "../admin" }), null);
  assert.equal(fillPath(update, { code: "ZZ/1" }), null);
  const startEnd = WRITE_CATALOG.find((entry) => entry.id === "meetings_start_end");
  assert.equal(fillPath(startEnd, { id: "5", act: "delete" }), null);
});

test("catalog: changes are checked against the entry's own fields and types", () => {
  const update = WRITE_CATALOG.find((entry) => entry.id === "tickets_update");
  assert.deepEqual(checkChanges(update, { status: "closed", assignee_id: null }), { ok: true, body: { status: "closed", assignee_id: null } });
  assert.match(checkChanges(update, { reporter_external_id: "x" }).message, /cannot change Reporter external id/);
  assert.match(checkChanges(update, { status: "gone" }).message, /one of/);
  assert.match(checkChanges(update, { assignee_id: "7" }).message, /whole number/);
  assert.match(checkChanges(update, {}).message, /at least one thing/);
  assert.match(checkChanges(update, ["x"]).message, /which fields to change/);
  const meeting = WRITE_CATALOG.find((entry) => entry.id === "meetings_create");
  assert.match(checkChanges(meeting, { title: "ZZTEST", start: "2026-12-14T10:00:00+08:00", end: "2026-12-14T11:00:00+08:00", guestEmails: ["a@example.com"] }).message, /Guest emails/);
  assert.match(checkChanges(meeting, { title: "ZZTEST", start: "tomorrow", end: "2026-12-14T11:00:00+08:00" }).message, /time zone/);
});

test("switches: one per module plus one for high risk, all keys known to the admin route", () => {
  assert.ok(SWITCH_KEYS.includes(HIGH_SWITCH));
  for (const module of WRITE_MODULES) assert.ok(SWITCH_KEYS.includes(moduleSwitchKey(module)), module);
  assert.equal(moduleSwitchKey("tickets"), "mcp.write.tickets");
});

test("tools: every tool carries MCP annotations; reads are read-only, writes are not", async () => {
  const { tools } = await loadAppRoutes();
  // report_wrong_answer files a ticket, so it is not a read either.
  const writeTools = new Set([...GENERIC_ACTION_TOOLS.map((tool) => tool.name), "report_wrong_answer"].filter((name) => name !== "list_write_actions"));
  for (const tool of tools) {
    assert.ok(tool.annotations && typeof tool.annotations.readOnlyHint === "boolean", `${tool.name} annotations`);
    if (writeTools.has(tool.name)) {
      assert.equal(tool.annotations.readOnlyHint, false, tool.name);
      assert.equal(typeof tool.annotations.destructiveHint, "boolean", tool.name);
    } else assert.equal(tool.annotations.readOnlyHint, true, tool.name);
  }
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  assert.equal(byName.confirm_action.annotations.destructiveHint, true);
  assert.equal(byName.propose_change.annotations.destructiveHint, false);
  assert.equal(byName.propose_ticket_update.annotations.destructiveHint, false);
  assert.equal(byName.propose_meeting_cancel.annotations.destructiveHint, true, "high tier");
  assert.equal(byName.propose_meeting_booking.annotations.openWorldHint, true, "emails attendees");
  assert.equal(byName.list_write_actions.annotations.readOnlyHint, true);
  for (const wrapper of WRAPPERS) assert.ok(WRITE_CATALOG.some((entry) => entry.id === wrapper.actionId && entry.tier !== "excluded"), wrapper.tool);
  assert.ok(Object.keys(WRAPPER_ENTRY).length >= 10);
});

test("counts: total, normal, high, excluded and per module (for the PR body)", async () => {
  const count = (tier, module) => WRITE_CATALOG.filter((entry) => entry.tier === tier && (!module || entry.module === module)).length;
  const modules = [...new Set(WRITE_CATALOG.map((entry) => entry.module))];
  const perModule = Object.fromEntries(modules.map((module) => [module, { normal: count("normal", module), high: count("high", module), excluded: count("excluded", module) }]));
  assert.equal(count("normal") + count("high") + count("excluded"), WRITE_CATALOG.length);
  assert.equal(WRITE_CATALOG.length, (await registeredWrites()).length);
  assert.ok(perModule.tickets.normal >= 5 && perModule.tickets.excluded >= 2);
});
