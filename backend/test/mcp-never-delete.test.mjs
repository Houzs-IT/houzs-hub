import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isDeleteEntry,
  keepChildren,
  mayAct,
  NEVER_DELETE_REASON,
  neverDeleteRefusal,
  switchRefusal,
  WRITE_CATALOG,
  WRITE_MODULES,
  writableEntryFor,
} from "../src/services/mcp/write-catalog.ts";
import { approveAction, CARD_FORMAT, confirmAction, listWriteActions, proposeChange } from "../src/services/mcp/write-actions.ts";

// The owner's rule: the AI connector never deletes anything. Delete, remove, trash, discard, archive and hide are all
// excluded, no switch or tier turns them back on, and propose / confirm refuse them again at run time.
const ALL_ON = { main: true, high: true, modules: Object.fromEntries(WRITE_MODULES.map((module) => [module, true])) };
const DELETE_WORDS = /delete|remove|trash|discard|(?<!un)archive|(?<!un)hide|hidden|purge|destroy|erase|wipe|dispos(?:e|al)/i;
const CLOSED = [
  "tickets_delete",
  "tickets_comment_delete",
  "users_delete",
  "roles_delete",
  "health_target_delete",
  "accounts_delete",
  "billing_line_delete",
  "billing_charge_delete",
  "billing_card_delete",
  "billing_invoice_delete",
];

test("never delete: no delete, remove, trash, discard, archive or hide action is writable", () => {
  const writable = WRITE_CATALOG.filter((entry) => entry.tier !== "excluded");
  const deleting = writable.filter((entry) => entry.method === "DELETE" || entry.kind === "delete" || DELETE_WORDS.test(entry.id) || DELETE_WORDS.test(entry.path));
  assert.deepEqual(deleting.map((entry) => entry.id), [], "move these to excluded with the never-delete reason");
  for (const entry of writable) {
    assert.equal(isDeleteEntry(entry), false, entry.id);
    for (const key of Object.keys(entry.body ?? {})) assert.doesNotMatch(key, /^(is_?)?(deleted?|trash(ed)?|archived?|removed?|discard(ed)?|hidden|hide|purged?)(_?at)?$/i, `${entry.id}.${key}`);
  }
});

test("never delete: the closed entries are excluded with the owner's reason", () => {
  for (const id of CLOSED) {
    const entry = WRITE_CATALOG.find((candidate) => candidate.id === id);
    assert.ok(entry, id);
    assert.equal(entry.tier, "excluded", id);
    assert.equal(entry.reason, NEVER_DELETE_REASON, id);
  }
  for (const entry of WRITE_CATALOG.filter((candidate) => candidate.method === "DELETE")) assert.equal(entry.tier, "excluded", entry.id);
});

test("never delete: every switch and the high tier on cannot re-enable one, even if its tier were changed", () => {
  for (const entry of WRITE_CATALOG.filter(isDeleteEntry)) {
    for (const tier of ["normal", "high", "excluded"]) {
      const forced = { ...entry, tier };
      assert.match(switchRefusal(forced, ALL_ON) ?? "", new RegExp(NEVER_DELETE_REASON), `${entry.id} as ${tier}`);
      assert.equal(mayAct(forced, ["it", "users", "roles", "billing_edit", "accounts_edit", "health_edit", "delete_tickets"], ALL_ON), false, entry.id);
    }
    const sample = entry.path.replace(/:([A-Za-z]+)/g, "1");
    assert.equal(writableEntryFor(entry.method, sample), null, `${entry.method} ${sample}`);
  }
  const listed = listWriteActions(["it", "users", "roles", "billing_edit", "accounts_edit", "health_edit", "delete_tickets"], ALL_ON, undefined, {});
  assert.deepEqual(listed.actions.map((action) => action.action_id).filter((id) => DELETE_WORDS.test(id)), []);
});

test("never delete: the run-time refusal catches method DELETE, path words and body flags", () => {
  assert.match(neverDeleteRefusal("DELETE", "/api/v1/dev/tickets/ZZ-1"), /method DELETE/);
  assert.match(neverDeleteRefusal("delete", "/api/v1/dev/tickets/ZZ-1"), /method DELETE/);
  for (const path of ["/api/v1/dev/tickets/ZZ-1/delete", "/api/v1/dev/x/remove", "/a/trash", "/a/discard", "/a/archive", "/a/hide", "/a/purge"]) {
    assert.match(neverDeleteRefusal("POST", path) ?? "", /in the path/, path);
  }
  for (const body of [{ deleted: true }, { trashed: true }, { is_deleted: 1 }, { isArchived: true }, { archived_at: "2026-12-15" }, { hidden: true }, { visible: false }, { status: "deleted" }, { state: "Archived" }, { lines: [{ deleted: true }] }, { nested: { trashed: "yes" } }]) {
    assert.match(neverDeleteRefusal("PATCH", "/api/v1/dev/tickets/ZZ-1", body) ?? "", /in the changes/, JSON.stringify(body));
  }
  for (const body of [{ deleted: false }, { status: "closed" }, { active: false }, { visible: true }, { title: "delete me" }]) {
    assert.equal(neverDeleteRefusal("PATCH", "/api/v1/dev/tickets/ZZ-1", body), null, JSON.stringify(body));
  }
  assert.equal(neverDeleteRefusal("POST", "/api/v1/meetings/meetings/40/cancel", { scope: "one" }), null, "cancel keeps the record");
});

function fakeStore(row) {
  const finished = [];
  return {
    finished,
    async switches() {
      return structuredClone(ALL_ON);
    },
    async create() {
      throw new Error("a delete must never be proposed");
    },
    async peek() {
      return row;
    },
    async peekAwaiting() {
      return row;
    },
    async finish(id, status, note) {
      finished.push({ id, status, note });
    },
    async markAwaiting() {
      throw new Error("never");
    },
    async claim() {
      throw new Error("never");
    },
  };
}

function fakeDeps(store, writes) {
  return {
    store,
    tokenId: "tok1",
    userId: 7,
    userName: "ZZTEST Alice",
    perms: ["it", "users", "roles", "billing_edit", "accounts_edit", "health_edit", "delete_tickets"],
    origin: "https://support.example",
    read: async () => ({ status: 200, body: { ticket: { code: "ZZ-0042", status: "open" }, events: [] } }),
    write: async (id, req) => {
      writes.push(req);
      return { status: 200, body: { ok: true } };
    },
    audit: async () => {},
    now: () => Date.parse("2026-12-15T02:00:00Z"),
  };
}

test("never delete: propose_change refuses every closed entry with every switch on", async () => {
  const writes = [];
  for (const id of CLOSED) {
    const outcome = await proposeChange(fakeDeps(fakeStore(null), writes), id, "1", {});
    assert.equal(outcome.ok, false, id);
    assert.equal(outcome.status, 403, id);
    assert.match(outcome.text, new RegExp(NEVER_DELETE_REASON), id);
  }
  const flagged = await proposeChange(fakeDeps(fakeStore(null), writes), "tickets_update", "ZZ-0042", { status: "deleted" });
  assert.equal(flagged.ok, false, "a status outside the list is refused before anything is stored");
  assert.equal(writes.length, 0);
});

test("never delete: a delete proposal already in the database is refused at confirm and at approve", async () => {
  for (const tier of ["normal", "high"]) {
    const writes = [];
    const row = { kind: "tickets_delete", tier, payload: { path: "/api/v1/dev/tickets/ZZ-0042", params: { code: "ZZ-0042" }, label: "ZZ-0042", body: {} }, summary: "x", firstConfirmedAt: "2026-12-15T01:59:00Z" };
    const store = fakeStore(row);
    const confirmed = await confirmAction(fakeDeps(store, writes), "mcpa_0123456789abcdef01234567");
    assert.equal(confirmed.ok, false);
    const approved = await approveAction(fakeDeps(store, writes), "mcpa_0123456789abcdef01234567");
    assert.equal(approved.ok, false);
    assert.equal(writes.length, 0, tier);
  }
  // A non-delete kind whose stored body carries a delete flag is refused too.
  const writes = [];
  const flagged = { kind: "tickets_update", tier: "normal", payload: { path: "/api/v1/dev/tickets/ZZ-0042", params: { code: "ZZ-0042" }, label: "ZZ-0042", body: { deleted: true } }, summary: "x", firstConfirmedAt: null };
  const outcome = await confirmAction(fakeDeps(fakeStore(flagged), writes), "mcpa_0123456789abcdef01234567");
  assert.equal(outcome.status, 403);
  assert.match(outcome.text, new RegExp(NEVER_DELETE_REASON));
  assert.equal(writes.length, 0);
});

// Review of #143: routes that replace child rows wholesale (delete then insert) may not lose any through the connector.
test("never delete: invoice lines, charge splits and room closures on file are never dropped", () => {
  const lines = [{ id: 1, invoiceId: 9, amount: 10 }, { id: 2, invoiceId: 9, amount: 5 }];
  assert.equal(keepChildren("billing_invoice_update", { lines: [] }, lines).ok, false, "lines: [] deletes every line");
  assert.equal(keepChildren("billing_invoice_update", { lines: [{ description: "ZZTEST", amount: 15 }] }, lines).ok, false, "fewer lines");
  assert.equal(keepChildren("billing_invoice_update", { lines: [{ amount: 11 }, { amount: 5 }, { amount: 1 }] }, lines).ok, true, "same or more lines (edited) is fine");

  const splits = [{ systemCode: "erp", percent: 60 }, { systemCode: "hris", percent: 40 }];
  assert.equal(keepChildren("billing_charge_update", { splits: [{ systemCode: "erp", percent: 100 }] }, splits).ok, false, "a split left out");
  assert.equal(keepChildren("billing_charge_update", { splits: [] }, splits).ok, false);
  assert.equal(keepChildren("billing_charge_update", { splitByUsage: true }, splits).ok, false, "split by usage clears the splits");
  assert.equal(keepChildren("billing_charge_update", { systemCode: "erp" }, splits).ok, false, "one system with no split list clears them");
  assert.equal(keepChildren("billing_charge_update", { splits: [{ systemCode: "erp", percent: 50 }, { systemCode: "hris", percent: 50 }] }, splits).ok, true, "percent changes are fine");
  assert.equal(keepChildren("billing_charge_update", { status: "active" }, splits).ok, true, "splits untouched");
  assert.equal(keepChildren("billing_charge_update", { systemCode: "erp" }, []).ok, true, "nothing on file to lose");

  const closures = [{ id: 3, from: "2026-12-24", to: "2026-12-26", reason: "ZZTEST Christmas" }];
  const missing = keepChildren("rooms_update", { name: "ZZTEST Room", seats: 6 }, closures);
  // Kept exactly as the room holds it, so the card shows no change where there is none; readRoom ignores the id.
  assert.deepEqual(missing, { ok: true, body: { name: "ZZTEST Room", seats: 6, closures: [{ id: 3, from: "2026-12-24", to: "2026-12-26", reason: "ZZTEST Christmas" }] } }, "left out means keep");
  assert.equal(keepChildren("rooms_update", { name: "ZZTEST Room", seats: 6, closures: [] }, closures).ok, false);
  assert.equal(keepChildren("rooms_update", { name: "ZZTEST Room", seats: 6, closures: [...closures, { from: "2027-01-01", to: "2027-01-01" }] }, closures).ok, true, "adding one is fine");
});

test("never delete: propose / confirm refuse an invoice update that drops its lines", async () => {
  const created = [];
  const writes = [];
  const billing = { invoices: [{ id: 9, invoiceNo: "ZZ-INV-1", vendor: "ZZTEST", invoiceDate: "2026-12-01", currency: "USD", total: 15 }], invoiceLines: [{ id: 1, invoiceId: 9, amount: 10, kind: "charge" }, { id: 2, invoiceId: 9, amount: 5, kind: "charge" }] };
  const store = { ...fakeStore(null), async create(row) { created.push(row); } };
  const deps = { ...fakeDeps(store, writes), read: async () => ({ status: 200, body: billing }) };
  const dropped = await proposeChange(deps, "billing_invoice_update", "9", { invoiceNo: "ZZ-INV-1", vendor: "ZZTEST", invoiceDate: "2026-12-01", currency: "USD", total: 15, lines: [] });
  assert.equal(dropped.ok, false);
  assert.equal(dropped.status, 403);
  assert.match(dropped.text, new RegExp(NEVER_DELETE_REASON));
  assert.equal(created.length, 0);

  // A proposal stored when the invoice had one line, confirmed after a second was added: refused, nothing written.
  const row = { kind: "billing_invoice_update", tier: "high", payload: { cardFormat: CARD_FORMAT, path: "/api/v1/dev/billing/invoices/9", params: { id: "9" }, label: "9", body: { invoiceNo: "ZZ-INV-1", vendor: "ZZTEST", invoiceDate: "2026-12-01", currency: "USD", total: 15, lines: [{ amount: 15, kind: "charge" }] }, seen: {} }, summary: "x", firstConfirmedAt: null };
  const approveStore = { ...fakeStore(row), async markAwaiting() {}, async claim() { return { ok: true, row }; } };
  const approved = await approveAction({ ...fakeDeps(approveStore, writes), read: async () => ({ status: 200, body: billing }) }, "mcpa_0123456789abcdef01234567");
  assert.equal(approved.ok, false);
  assert.match(approved.text, /never offered through the AI connector \(invoice lines|1 sent/);
  assert.equal(writes.length, 0);
});
