import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  catalogEntry,
  checkChanges,
  isRolesEntry,
  mayAct,
  NEVER_ROLES_REASON,
  neverRolesRefusal,
  switchRefusal,
  WRITE_CATALOG,
  WRITE_MODULES,
} from "../src/services/mcp/write-catalog.ts";
import { approveAction, CARD_FORMAT, confirmAction, listWriteActions, proposeChange } from "../src/services/mcp/write-actions.ts";

// The owner's rule, his answer on 2026-12-24: close changing role permissions. The AI connector never changes who may
// do what, neither a user's roles nor a role's own permissions. No switch or tier turns it back on, and a proposal
// stored before the rule is refused again at confirm and at approve.
const ALL_ON = { main: true, high: true, modules: Object.fromEntries(WRITE_MODULES.map((module) => [module, true])) };
const ALL_PERMS = ["it", "users", "roles", "billing_edit", "accounts_edit", "health_edit", "delete_tickets"];
const CLOSED = ["roles_create", "roles_update"];

test("never roles: no writable action takes a role or permission field", () => {
  for (const entry of WRITE_CATALOG.filter((candidate) => candidate.tier !== "excluded")) {
    assert.equal(isRolesEntry(entry), false, `${entry.id} writes roles or permissions: close it with NEVER_ROLES_REASON`);
  }
});

test("never roles: the roles register's own actions are excluded with the owner's reason", () => {
  for (const id of CLOSED) {
    const entry = catalogEntry(id);
    assert.ok(entry, id);
    assert.equal(entry.tier, "excluded", id);
    assert.equal(entry.reason, NEVER_ROLES_REASON, id);
  }
  // The whole roles register: nothing under /admin/roles is writable, whatever the method.
  for (const entry of WRITE_CATALOG.filter((candidate) => candidate.path.includes("/roles"))) {
    assert.equal(entry.tier, "excluded", entry.id);
  }
  assert.equal(WRITE_MODULES.includes("roles"), false, "roles has no switch of its own any more");
});

test("never roles: users_update offers the display name only, and names the permission the route needs", () => {
  const entry = catalogEntry("users_update");
  assert.deepEqual(Object.keys(entry.body ?? {}), ["name"], "roles is left out");
  // The route refuses a name change unless the person holds users, so the card may not promise roles alone.
  assert.deepEqual(entry.needs, [["users"]]);
  assert.doesNotMatch(entry.summary, /\broles?\b(?!.*in the hub only)/i, "the summary may not offer a role change");
  const refused = checkChanges(entry, { roles: ["admin"] });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /cannot change Roles\. It can change: Name\./);
  assert.deepEqual(checkChanges(entry, { name: "ZZTEST Bob" }), { ok: true, body: { name: "ZZTEST Bob" } });
});

test("never roles: no switch and no tier re-enables a role change", () => {
  for (const id of CLOSED) {
    const entry = catalogEntry(id);
    for (const tier of ["normal", "high", "excluded"]) {
      const forced = { ...entry, tier };
      assert.ok((switchRefusal(forced, ALL_ON) ?? "").includes(NEVER_ROLES_REASON), `${id} as ${tier}`);
      assert.equal(mayAct(forced, ALL_PERMS, ALL_ON), false, `${id} as ${tier}`);
    }
  }
  const listed = listWriteActions(ALL_PERMS, ALL_ON, undefined, {});
  assert.deepEqual(listed.actions.map((action) => action.action_id).filter((id) => /^roles_/.test(id)), []);
  assert.equal(listed.actions.some((action) => action.action_id === "users_update"), true, "the display name change stays");
});

test("never roles: the run-time refusal catches the roles path and a role field anywhere in the changes", () => {
  assert.match(neverRolesRefusal("/api/v1/dev/admin/roles/admin") ?? "", /never changes roles or permissions/);
  assert.match(neverRolesRefusal("/api/v1/dev/admin/roles") ?? "", /never changes roles or permissions/);
  for (const body of [{ roles: ["admin"] }, { permissions: ["users"] }, { permAllow: "billing_edit" }, { perm_deny: "it" }, { perms: [] }, { role: "admin" }, { user: { roles: ["admin"] } }, { rows: [{ permissions: ["it"] }] }]) {
    assert.match(neverRolesRefusal("/api/v1/dev/admin/users/7", body) ?? "", /never changes roles or permissions/, JSON.stringify(body));
  }
  for (const body of [{ name: "ZZTEST Bob" }, { active: false }, { title: "roles are wrong" }, { hosts: [4] }]) {
    assert.equal(neverRolesRefusal("/api/v1/dev/admin/users/7", body), null, JSON.stringify(body));
  }
});

function makeStore(row, created) {
  return {
    async switches() {
      return structuredClone(ALL_ON);
    },
    async create(newRow) {
      created.push(newRow);
    },
    async peek() {
      return row;
    },
    async peekAwaiting() {
      return row;
    },
    async finish() {},
    async markAwaiting() {
      return true;
    },
    async claim() {
      return { ok: true, row };
    },
    async countToday() {
      return 0;
    },
  };
}

function makeDeps(store, writes) {
  return {
    store,
    tokenId: "tok1",
    userId: 7,
    userName: "ZZTEST Alice",
    perms: ALL_PERMS,
    origin: "https://support.example",
    read: async () => ({ status: 200, body: { users: [{ id: 9, name: "ZZTEST Bob", email: "bob@example.test", username: "zztestbob", active: 1, roles: ["developer"], permAllow: "", permDeny: "", lockedUntil: null }] } }),
    write: async (id, req) => {
      writes.push(req);
      return { status: 200, body: { user: { id: 9, name: "ZZTEST Bob" } } };
    },
    audit: async () => {},
    now: () => Date.parse("2026-12-24T02:00:00Z"),
  };
}

test("never roles: propose_change refuses the role actions and a role field, and stores nothing", async () => {
  for (const id of CLOSED) {
    const writes = [];
    const created = [];
    const outcome = await proposeChange(makeDeps(makeStore(null, created), writes), id, "admin", {});
    assert.equal(outcome.ok, false, id);
    assert.equal(outcome.status, 403, id);
    assert.ok(outcome.text.includes(NEVER_ROLES_REASON), id);
    assert.equal(created.length, 0, id);
    assert.equal(writes.length, 0, id);
  }
  const writes = [];
  const created = [];
  const withRoles = await proposeChange(makeDeps(makeStore(null, created), writes), "users_update", "9", { name: "ZZTEST Bob", roles: ["admin"] });
  assert.equal(withRoles.ok, false, "roles alongside a name change is refused");
  assert.equal(created.length, 0);
  assert.equal(writes.length, 0);
});

test("never roles: a proposal carrying roles is refused at confirm and at approve, and nothing is written", async () => {
  const payload = { path: "/api/v1/dev/admin/users/9", params: { id: "9" }, label: "9", body: { name: "ZZTEST Bob", roles: ["admin"] }, seen: {} };
  for (const firstConfirmedAt of [null, "2026-12-24T01:59:00Z"]) {
    const writes = [];
    const row = { kind: "users_update", tier: "high", payload, summary: "x", firstConfirmedAt };
    const confirmed = await confirmAction(makeDeps(makeStore(row, []), writes), "mcpa_0123456789abcdef01234567");
    assert.equal(confirmed.ok, false);
    assert.equal(confirmed.status, 403);
    assert.ok(confirmed.text.includes(NEVER_ROLES_REASON), confirmed.text);
    const approved = await approveAction(makeDeps(makeStore(row, []), writes), "mcpa_0123456789abcdef01234567");
    assert.equal(approved.ok, false);
    assert.equal(approved.status, 403);
    assert.ok(approved.text.includes(NEVER_ROLES_REASON), approved.text);
    assert.equal(writes.length, 0, "nothing reaches the route");
  }
});

test("never roles: approving a display name change still writes, and sends no roles", async () => {
  const writes = [];
  const row = { kind: "users_update", tier: "high", payload: { cardFormat: CARD_FORMAT, path: "/api/v1/dev/admin/users/9", params: { id: "9" }, label: "9", body: { name: "ZZTEST Bobby" }, seen: { name: "ZZTEST Bob" } }, summary: "x", firstConfirmedAt: "2026-12-24T01:59:00Z" };
  const approved = await approveAction(makeDeps(makeStore(row, []), writes), "mcpa_0123456789abcdef01234567");
  assert.equal(approved.ok, true, approved.text);
  assert.deepEqual(writes.map((req) => req.body), [{ name: "ZZTEST Bobby" }]);
});

// What the hub itself tells people the AI may change, in the connector's own instructions, the how-to guides and the
// AI Connector page. A role change may not be offered anywhere, and the guide's "never goes through the AI" list says so.
const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("never roles: nothing the hub tells people offers a role change", () => {
  const texts = {
    "routes/mcp/connector/index.ts": source("routes/mcp/connector/index.ts"),
    "services/mcp/howto/guides-hub.ts": source("services/mcp/howto/guides-hub.ts"),
    "services/mcp/howto/screens.ts": source("services/mcp/howto/screens.ts"),
    "routes/mcp/admin-dashboard.ts": source("routes/mcp/admin-dashboard.ts"),
    "docs/ai-connector-page-spec.md": readFileSync(new URL("../../docs/ai-connector-page-spec.md", import.meta.url), "utf8"),
  };
  // Not the words "Users and roles" themselves, which name the hub's own admin page in the how-to guides, but a
  // high-risk sentence that still offers a role change as something the person can approve.
  for (const [name, text] of Object.entries(texts)) {
    assert.doesNotMatch(text, /high[- ]risk[^".\n]*\broles\b/i, `${name} still offers a role change as a high-risk action`);
  }
  assert.match(texts["services/mcp/howto/guides-hub.ts"], /Roles and permissions, switching an account on or off, passwords, sign-in/, "the guide's never list names roles first");
});
