import { test } from "node:test";
import assert from "node:assert/strict";
import { approveAction, confirmAction, proposeChange } from "../src/services/mcp/write-actions.ts";
import { catalogEntry, paramNames, WRITE_CATALOG } from "../src/services/mcp/write-catalog.ts";
import { deps, fakeHub, memStore, switchesOn } from "./support/mcp-action-harness.mjs";

// The card an approver reads must name the record's real values. Synthetic records only (ZZTEST / ZZ- codes).

const ROOM_SETTINGS = {
  name: "ZZTEST Boardroom",
  seats: 10,
  location: "ZZTEST HQ",
  address: "1 ZZTEST Street",
  floor: "Level 3",
  equipment: ["screen"],
  days: [1, 2, 3, 4, 5],
  openFrom: 8,
  openTo: 18,
  color: "#0b8043",
  bufferMin: 10,
  maxHours: 4,
  advanceDays: 30,
  active: true,
  closures: [{ id: 1, from: "2026-12-25", to: "2026-12-25", reason: "ZZTEST holiday" }],
};

test("rooms_update: the card reads the room's own hours, not (none)", async () => {
  const hub = fakeHub(["it", "meeting_rooms"]);
  const proposal = await proposeChange(deps(memStore(), hub), "rooms_update", "1", ROOM_SETTINGS);
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.summary, /openFrom: 9 → 8/, proposal.summary);
  assert.equal(proposal.before.openFrom, 9);
  // Only the hour really changed: a field already on that value is left off the card.
  assert.ok(!("openTo" in proposal.after), `openTo is unchanged: ${proposal.summary}`);
  assert.ok(!("bufferMin" in proposal.after), `bufferMin is unchanged: ${proposal.summary}`);
  assert.ok(!("days" in proposal.after), `days is unchanged: ${proposal.summary}`);
});

test("rooms_update: a room changed by someone else between propose and confirm is refused", async () => {
  const store = memStore();
  const hub = fakeHub(["it", "meeting_rooms"]);
  const proposal = await proposeChange(deps(store, hub), "rooms_update", "1", ROOM_SETTINGS);
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  hub.rooms.get(1).open_from = 7;
  const outcome = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.status, 409, outcome.text);
  assert.match(outcome.text, /changed by someone/);
  assert.equal(hub.writes.length, 0, "nothing written");
});

test("meetings_update: the card reads the meeting's own video link, not (none)", async () => {
  const hub = fakeHub(["it"]);
  const proposal = await proposeChange(deps(memStore(), hub), "meetings_update", "40", { videoType: "zoom", videoUrl: "https://zoom.example/zztest" });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.summary, /videoType: meet → zoom/, proposal.summary);
  assert.match(proposal.summary, /videoUrl: https:\/\/meet\.example\/zztest → https:\/\/zoom\.example\/zztest/, proposal.summary);
});

test("meetings_update: the card never offers repeat, which the change route ignores", () => {
  const entry = catalogEntry("meetings_update");
  assert.ok(!("repeat" in (entry.body ?? {})), "meetings_update must not offer repeat");
  assert.ok(!("repeatUntil" in (entry.body ?? {})), "meetings_update must not offer repeatUntil");
  assert.ok("repeat" in (catalogEntry("meetings_create").body ?? {}), "meetings_create does take repeat");
});

test("tickets_comment_add: a status riding on a comment shows the ticket's real status", async () => {
  const store = memStore();
  const hub = fakeHub();
  const proposal = await proposeChange(deps(store, hub), "tickets_comment_add", "ZZ-0042", { body: "ZZTEST fixed", visibility: "internal", status: "resolved" });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.summary, /status: open → resolved/, proposal.summary);
  assert.equal(proposal.before.status, "open");
});

test("tickets_comment_add: a ticket moved by someone else between propose and confirm is refused", async () => {
  const store = memStore();
  const hub = fakeHub();
  const proposal = await proposeChange(deps(store, hub), "tickets_comment_add", "ZZ-0042", { body: "ZZTEST fixed", visibility: "internal", status: "resolved" });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  hub.tickets.get("ZZ-0042").status = "closed";
  const outcome = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.status, 409, outcome.text);
  assert.equal(hub.writes.length, 0, "nothing written");
});

test("tickets_comment_add: a comment with no status still proposes and carries out", async () => {
  const store = memStore();
  const hub = fakeHub();
  const proposal = await proposeChange(deps(store, hub), "tickets_comment_add", "ZZ-0042", { body: "ZZTEST note", visibility: "internal" });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.summary, /body: \(none\) → ZZTEST note/, proposal.summary);
  const outcome = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(hub.tickets.get("ZZ-0042").status, "open", "a comment alone moves nothing");
});

test("tickets_pickup: the card names the assignee and status it will leave behind", async () => {
  const hub = fakeHub();
  const proposal = await proposeChange(deps(memStore(), hub), "tickets_pickup", "ZZ-0042", {});
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.summary, /status \(now\): open/, proposal.summary);
  assert.match(proposal.summary, /assigneeId \(now\): \(empty\)/, proposal.summary);
});

test("ratchet: every field an action can change names a key its before read really returns", () => {
  const wrong = [];
  for (const entry of WRITE_CATALOG) {
    if (entry.tier === "excluded" || !entry.read || !entry.body) continue;
    const known = entry.read.recordKeys;
    assert.ok(known, `${entry.id}: its read needs recordKeys, the keys the GET route really answers with`);
    for (const [key, spec] of Object.entries(entry.body)) {
      const field = spec.field ?? key;
      if (!known.includes(field) && !(entry.read.notOnRecord ?? []).includes(key)) wrong.push(`${entry.id}.${key} looks for "${field}"`);
    }
    for (const watched of entry.read.watch ?? []) if (!known.includes(watched)) wrong.push(`${entry.id} watches "${watched}"`);
  }
  assert.deepEqual(wrong, [], "these fields would read as (none) and slip past the changed-since-the-summary check");
});

test("ratchet: a read's recordKeys are field paths, not sentences or placeholders", () => {
  for (const entry of WRITE_CATALOG) {
    if (entry.tier === "excluded" || !entry.read?.recordKeys) continue;
    for (const name of entry.read.recordKeys) assert.match(name, /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/, `${entry.id}: ${name}`);
  }
});

test("ratchet: an action that reads a record before it writes shows that record on the card", async () => {
  const silent = [];
  const targets = { code: "ZZ-0042", id: "40" };
  for (const entry of WRITE_CATALOG) {
    if (entry.tier === "excluded" || entry.kind !== "action" || !entry.read) continue;
    const names = paramNames(entry.path);
    if (names.some((name) => !(name in targets) && name !== "act")) continue;
    const target = Object.fromEntries(names.map((name) => [name, name === "act" ? "end" : targets[name]]));
    const proposal = await proposeChange(deps(memStore(switchesOn({ high: true })), fakeHub(["it", "meeting_rooms"])), entry.id, target, {});
    if (proposal.ok && !/\(now\): /.test(proposal.summary)) silent.push(entry.id);
  }
  assert.deepEqual(silent, [], "these show no value of the record they read, so the approver cannot see the row");
});

test("rooms_update: a part of the room's settings is refused, naming what the write would reset", async () => {
  const hub = fakeHub(["it", "meeting_rooms"]);
  const proposal = await proposeChange(deps(memStore(), hub), "rooms_update", "1", { name: "ZZTEST Boardroom", seats: 12 });
  assert.equal(proposal.ok, false, JSON.stringify(proposal));
  assert.equal(proposal.status, 400);
  assert.match(proposal.text, /replaces the whole meeting room/, proposal.text);
  assert.match(proposal.text, /openFrom \(now 9\)/, proposal.text);
  assert.match(proposal.text, /bufferMin \(now 10\)/, proposal.text);
  assert.equal(hub.rooms.get(1).open_from, 9, "nothing written");
});

test("rooms_update: every field sent, so the card can show the whole change", async () => {
  const store = memStore();
  const hub = fakeHub(["it", "meeting_rooms"]);
  const proposal = await proposeChange(deps(store, hub), "rooms_update", "1", { ...ROOM_SETTINGS, seats: 12 });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.summary, /seats: 10 → 12/, proposal.summary);
  const outcome = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(hub.rooms.get(1).seats, 12);
  assert.equal(hub.rooms.get(1).open_from, 8, "the hours it sent");
  assert.equal(hub.rooms.get(1).buffer_min, 10, "the buffer it kept");
  assert.equal(hub.rooms.get(1).closures.length, 1, "the closure it kept");
});

test("the card names the record, not the id it already shows twice", async () => {
  const proposal = await proposeChange(deps(memStore(), fakeHub()), "tickets_pickup", "ZZ-0042", {});
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.summary, /ticket ZZ-0042 "ZZTEST printer offline"/, proposal.summary);
  assert.ok(!/ZZ-0042 "ZZ-0042"/.test(proposal.summary), proposal.summary);
});

test("billing_invoice_update: the card reads the invoice's own lines, not (none)", async () => {
  const hub = fakeHub(["it", "billing_edit"]);
  const store = memStore(switchesOn({ high: true }));
  const lines = [{ description: "ZZTEST seat", projectRef: "", amount: 100, kind: "line" }, { description: "ZZTEST extra seat", projectRef: "", amount: 50, kind: "line" }];
  const proposal = await proposeChange(deps(store, hub), "billing_invoice_update", "8", { notes: "ZZTEST note", lines });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.ok(!/lines: \(none\)/.test(proposal.summary), proposal.summary);
  assert.match(proposal.summary, /ZZTEST seat/, proposal.summary);
  assert.equal(Array.isArray(proposal.before.lines), true, JSON.stringify(proposal.before));
});

test("billing_invoice_update: a line changed by someone else since the summary is refused", async () => {
  const hub = fakeHub(["it", "billing_edit"]);
  const store = memStore(switchesOn({ high: true }));
  const lines = [{ description: "ZZTEST seat", projectRef: "", amount: 100, kind: "line" }, { description: "ZZTEST extra seat", projectRef: "", amount: 50, kind: "line" }];
  const asPerson = deps(store, hub);
  const proposal = await proposeChange(asPerson, "billing_invoice_update", "8", { notes: "ZZTEST note", lines });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  await confirmAction(asPerson, proposal.confirmationId);
  hub.invoiceLines = [{ id: 3, invoiceId: 8, description: "ZZTEST seat", projectRef: "", amount: 250, kind: "line" }];
  const outcome = await approveAction(deps(store, hub, { tokenId: "", audits: asPerson.audits, audit: asPerson.audit }), proposal.confirmationId);
  assert.equal(outcome.ok, false, JSON.stringify(outcome));
  assert.equal(outcome.status, 409, outcome.text);
  assert.match(outcome.text, /changed by someone/, outcome.text);
});

test("rooms_update: a room with no closures is proposed without restating closures", async () => {
  const hub = fakeHub(["it", "meeting_rooms"]);
  const { closures, ...settingsWithoutClosures } = ROOM_SETTINGS;
  const proposal = await proposeChange(deps(memStore(), hub), "rooms_update", "2", { ...settingsWithoutClosures, name: "ZZTEST Huddle", seats: 6 });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.summary, /seats: 4 → 6/, proposal.summary);
});

test("rooms_update: closures kept for the person show no change on the card", async () => {
  const store = memStore();
  const hub = fakeHub(["it", "meeting_rooms"]);
  const { closures, ...settingsWithoutClosures } = ROOM_SETTINGS;
  const proposal = await proposeChange(deps(store, hub), "rooms_update", "1", { ...settingsWithoutClosures, seats: 12 });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.ok(!/closures:/.test(proposal.summary), proposal.summary);
  const outcome = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.deepEqual(hub.rooms.get(1).closures, [{ id: 1, from: "2026-12-25", to: "2026-12-25", reason: "ZZTEST holiday" }]);
});
