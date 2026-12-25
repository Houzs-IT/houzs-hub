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
  assert.match(proposal.summary, /Opens at: 9:00 AM → 8:00 AM/, proposal.summary);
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
  assert.match(proposal.summary, /Video: Google Meet → Zoom/, proposal.summary);
  assert.match(proposal.summary, /Video link: https:\/\/meet\.example\/zztest → https:\/\/zoom\.example\/zztest/, proposal.summary);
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
  assert.match(proposal.summary, /Status: Open → Done/, proposal.summary);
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
  assert.match(proposal.summary, /Comment: ZZTEST note/, proposal.summary);
  const outcome = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(hub.tickets.get("ZZ-0042").status, "open", "a comment alone moves nothing");
});

test("tickets_pickup: the card names the assignee and status it will leave behind", async () => {
  const hub = fakeHub();
  const proposal = await proposeChange(deps(memStore(), hub), "tickets_pickup", "ZZ-0042", {});
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.summary, /Status \(now\): Open/, proposal.summary);
  assert.match(proposal.summary, /Assignee \(now\): \(empty\)/, proposal.summary);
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
  assert.match(proposal.text, /replace the whole meeting room/, proposal.text);
  assert.match(proposal.text, /Opens at \(now 9:00 AM\)/, proposal.text);
  assert.match(proposal.text, /Gap between meetings \(minutes\) \(now 10\)/, proposal.text);
  assert.equal(hub.rooms.get(1).open_from, 9, "nothing written");
});

test("rooms_update: every field sent, so the card can show the whole change", async () => {
  const store = memStore();
  const hub = fakeHub(["it", "meeting_rooms"]);
  const proposal = await proposeChange(deps(store, hub), "rooms_update", "1", { ...ROOM_SETTINGS, seats: 12 });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.summary, /Seats: 10 → 12/, proposal.summary);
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
  assert.match(proposal.summary, /ticket ZZ-0042 \("ZZTEST printer offline"\)/, proposal.summary);
  assert.ok(!/ZZ-0042 "ZZ-0042"/.test(proposal.summary), proposal.summary);
});

// The route replaces the whole invoice, so every field is sent.
const INVOICE_SETTINGS = { invoiceNo: "ZZTEST-8", vendor: "ZZTEST vendor", invoiceDate: "2026-12-01", currency: "USD", total: 150, billTo: "", periodFrom: null, periodTo: null, chargeId: null, statementLineId: null };

test("billing_invoice_update: the card reads the invoice's own lines, not (none)", async () => {
  const hub = fakeHub(["it", "billing_edit"]);
  const store = memStore(switchesOn({ high: true }));
  const lines = [{ description: "ZZTEST seat", projectRef: "", amount: 100, kind: "charge" }, { description: "ZZTEST extra seat", projectRef: "", amount: 50, kind: "charge" }];
  const proposal = await proposeChange(deps(store, hub), "billing_invoice_update", "8", { ...INVOICE_SETTINGS, notes: "ZZTEST note", lines });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.ok(!/Lines: (none|\(empty\))/.test(proposal.summary), proposal.summary);
  assert.match(proposal.summary, /ZZTEST seat/, proposal.summary);
  assert.equal(Array.isArray(proposal.before.lines), true, JSON.stringify(proposal.before));
});

test("billing_invoice_update: a line changed by someone else since the summary is refused", async () => {
  const hub = fakeHub(["it", "billing_edit"]);
  const store = memStore(switchesOn({ high: true }));
  const lines = [{ description: "ZZTEST seat", projectRef: "", amount: 100, kind: "charge" }, { description: "ZZTEST extra seat", projectRef: "", amount: 50, kind: "charge" }];
  const asPerson = deps(store, hub);
  const proposal = await proposeChange(asPerson, "billing_invoice_update", "8", { ...INVOICE_SETTINGS, notes: "ZZTEST note", lines });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  await confirmAction(asPerson, proposal.confirmationId);
  hub.invoiceLines = [{ id: 3, invoiceId: 8, description: "ZZTEST seat", projectRef: "", amount: 250, kind: "charge" }];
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
  assert.match(proposal.summary, /Seats: 4 → 6/, proposal.summary);
});

test("rooms_update: closures kept for the person show no change on the card", async () => {
  const store = memStore();
  const hub = fakeHub(["it", "meeting_rooms"]);
  const { closures, ...settingsWithoutClosures } = ROOM_SETTINGS;
  const proposal = await proposeChange(deps(store, hub), "rooms_update", "1", { ...settingsWithoutClosures, seats: 12 });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.ok(!/Closed dates:/.test(proposal.summary), proposal.summary);
  const outcome = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.deepEqual(hub.rooms.get(1).closures, [{ id: 1, from: "2026-12-25", to: "2026-12-25", reason: "ZZTEST holiday" }]);
});

test("meetings_start_end: the card says start or end in words, and that ending cannot be undone", async () => {
  const hub = fakeHub(["it", "meeting_rooms"]);
  const ending = await proposeChange(deps(memStore(), hub), "meetings_start_end", { id: "40", act: "end" }, {});
  assert.equal(ending.ok, true, JSON.stringify(ending));
  assert.match(ending.summary, /^End meeting "ZZTEST standup", /m, ending.summary);
  assert.ok(!/40\/end/.test(ending.summary), "the act is not part of the meeting's name");
  assert.ok(ending.warnings.some((warning) => /cannot be started again/.test(warning)), JSON.stringify(ending.warnings));
  assert.ok(ending.warnings.some((warning) => /first five minutes/.test(warning)), "the room is not freed for a meeting ended in its first five minutes");
  const starting = await proposeChange(deps(memStore(), hub), "meetings_start_end", { id: "40", act: "start" }, {});
  assert.equal(starting.ok, true, JSON.stringify(starting));
  assert.match(starting.summary, /^Start meeting /m, starting.summary);
  assert.ok(!starting.warnings.some((warning) => /cannot be started again/.test(warning)), JSON.stringify(starting.warnings));
});

test("meetings_update: the following scope says it reaches the later meetings in the series", async () => {
  const hub = fakeHub(["it", "meeting_rooms"]);
  const series = await proposeChange(deps(memStore(), hub), "meetings_update", "42", { scope: "following", notes: "ZZTEST moved" });
  assert.equal(series.ok, true, JSON.stringify(series));
  assert.match(series.summary, /every later meeting in its series/, series.summary);
  const single = await proposeChange(deps(memStore(), hub), "meetings_update", "40", { scope: "following", notes: "ZZTEST moved" });
  assert.equal(single.ok, true, JSON.stringify(single));
  assert.match(single.summary, /not part of a repeating series/, single.summary);
});

test("notifications_read: the card says all of them when no id is given", async () => {
  const hub = fakeHub(["it", "notifications"]);
  const all = await proposeChange(deps(memStore(), hub), "notifications_read", "me", {});
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.match(all.summary, /Every unread notification of yours, not one\./, all.summary);
  const one = await proposeChange(deps(memStore(), hub), "notifications_read", "me", { id: 12 });
  assert.equal(one.ok, true, JSON.stringify(one));
  assert.ok(!/Every unread notification/.test(one.summary), one.summary);
});

test("meetings_notifications_read: the card says every meeting notification, not one", async () => {
  const proposal = await proposeChange(deps(memStore(), fakeHub(["it", "meeting_rooms"])), "meetings_notifications_read", "me", {});
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.summary, /Every unread meeting notification of yours, not one\./, proposal.summary);
});

test("health_check_now: calling every system from outside is warned about as leaving the hub", async () => {
  const proposal = await proposeChange(deps(memStore(), fakeHub(["it", "health_edit"])), "health_check_now", "all", {});
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.ok(proposal.warnings.some((warning) => /outside the IT Hub/.test(warning)), JSON.stringify(proposal.warnings));
});

test("an email is never promised for a change that sends none, and never promised back", async () => {
  // save-meeting.ts mails the people staying only when the time, the room or the video link moved: a notes-only
  // change emails nobody, so the card states the route's own rule instead of promising an email either way.
  const proposal = await proposeChange(deps(memStore(), fakeHub(["it", "meeting_rooms"])), "meetings_update", "40", { notes: "ZZTEST new notes" });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.ok(proposal.warnings.some((warning) => /if this changes the time, the room or the video link/.test(warning)), JSON.stringify(proposal.warnings));
  assert.ok(!proposal.warnings.some((warning) => /^The people in the meeting are emailed/.test(warning)), JSON.stringify(proposal.warnings));
  assert.ok(proposal.warnings.some((warning) => /cannot be called back/.test(warning)), JSON.stringify(proposal.warnings));
  // A health check reaches outside the hub but emails nobody, so it is never warned about as if it did.
  const check = await proposeChange(deps(memStore(), fakeHub(["it", "health_edit"])), "health_check_now", "all", {});
  assert.equal(check.ok, true, JSON.stringify(check));
  assert.ok(!check.warnings.some((warning) => /email|invite/.test(warning)), JSON.stringify(check.warnings));
});

test("a route with no target of its own does not repeat its module as if it were one", async () => {
  const proposal = await proposeChange(deps(memStore(), fakeHub(["it", "notifications"])), "notifications_read", "me", {});
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.ok(!/notification notifications/.test(proposal.summary), proposal.summary);
  assert.match(proposal.summary, /^Mark ticket notifications as read$/m, proposal.summary);
});

test("meetings_create: a repeating booking says it makes one meeting per occurrence", async () => {
  const body = { title: "ZZTEST weekly sync", start: "2027-01-04T02:00:00.000Z", end: "2027-01-04T03:00:00.000Z", roomId: 1, repeat: "weekly", repeatUntil: "2027-06-30" };
  const proposal = await proposeChange(deps(memStore(), fakeHub(["it", "meeting_rooms"])), "meetings_create", "new", body);
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.summary, /One meeting is booked for each repeat \(Every week\) up to 30 Jun 2027, not one meeting/, proposal.summary);
});

// Driven off the catalogue, so a new action that carries one of these fields cannot stay silent about its reach.
test("ratchet: every action whose body widens its reach says so on the card", async () => {
  const quiet = [];
  const widening = { scope: "following", repeat: "weekly" };
  for (const entry of WRITE_CATALOG) {
    if (entry.tier === "excluded" || !entry.body) continue;
    for (const [field, widenTo] of Object.entries(widening)) {
      if (!(field in entry.body)) continue;
      const names = paramNames(entry.path);
      if (names.some((name) => name !== "id")) continue;
      const target = names.length ? "42" : "new";
      const changes = { ...(field === "repeat" ? { title: "ZZTEST", start: "2027-01-04T02:00:00.000Z", end: "2027-01-04T03:00:00.000Z", repeatUntil: "2027-06-30" } : {}), [field]: widenTo };
      const proposal = await proposeChange(deps(memStore(switchesOn({ high: true })), fakeHub(["it", "notifications", "meeting_rooms"])), entry.id, target, changes);
      if (proposal.ok && !/(every later meeting|booked for each repeat)/.test(proposal.summary)) quiet.push(`${entry.id}.${field}`);
    }
  }
  assert.deepEqual(quiet, [], "these reach more rows than the card names");
});

test("ratchet: an action that marks everything read says so on the card", async () => {
  const quiet = [];
  for (const [actionId, perms] of [["notifications_read", ["it", "notifications"]], ["meetings_notifications_read", ["it", "meeting_rooms"]]]) {
    const proposal = await proposeChange(deps(memStore(), fakeHub(perms)), actionId, "me", {});
    if (proposal.ok && !/Every unread/.test(proposal.summary)) quiet.push(actionId);
  }
  assert.deepEqual(quiet, [], "these mark every notification read and the card names one");
});

test("what the hub answers after the write names the record the same way the card did", async () => {
  const store = memStore();
  const hub = fakeHub(["it", "notifications"]);
  const proposal = await proposeChange(deps(store, hub), "notifications_read", "me", {});
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  const outcome = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.ok(!/notification notifications/.test(outcome.text), outcome.text);
});
