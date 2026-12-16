import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  aiConnectorActor,
  approveAction,
  rejectAction,
  redactDeep,
  MAX_SHOWN_VALUE,
  createdIdOf,
  armConfirmedAction,
  cancelAction,
  confirmAction,
  isAllowlisted,
  listWriteActions,
  myDayStartIso,
  proposeChange,
  takeConfirmedAction,
  WRITE_LIMITS,
} from "../src/services/mcp/write-actions.ts";
import { resolveAssignee, runWrapper, TICKET_PRIORITIES, TICKET_STATUSES, TICKET_TYPES, WRAPPER_ENTRY, WRAPPER_FOR_ACTION } from "../src/services/mcp/write-wrappers.ts";
import { HIGH_SWITCH, WRITE_MODULES } from "../src/services/mcp/write-catalog.ts";
import { recordAudit } from "../src/services/audit/audit-core.ts";
import { AnswerCache, PROMPT_TOOLS, ROLE_PROMPTS, rolePromptText, TOOL_NEEDS, toolAllowed, withHubLinks } from "../src/services/mcp/visibility.ts";

// Synthetic records only (ZZTEST / ZZ- codes); nothing here touches a database.
const O = "https://support.example";
const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const connectorSource = () => ["index", "oauth", "shared", "tools"].map((part) => src(`../src/routes/mcp/connector/${part}.ts`)).join("\n");
const NOW = Date.parse("2026-11-27T02:00:00Z"); // 10:00 Malaysia

const switchesOn = ({ main = true, high = false, modules = [...WRITE_MODULES] } = {}) => ({ main, high, modules: Object.fromEntries(WRITE_MODULES.map((m) => [m, modules.includes(m)])) });
const OFF = { main: false, high: false, modules: {} };

function memStore(sw = switchesOn()) {
  const rows = new Map();
  const counters = new Map();
  const open = (row, nowIso) => row && !row.usedAt && !row.cancelledAt && row.expiresAt > nowIso;
  const live = (row, tokenId, userId, nowIso) => open(row, nowIso) && row.tokenId === tokenId && row.userId === userId;
  const shape = (row) => ({ kind: row.kind, tier: row.tier, payload: structuredClone(row.payload), summary: row.summary, firstConfirmedAt: row.firstConfirmedAt });
  // The same contract as claimSql: every slot is checked first, then all are taken, or none.
  const takeSlots = (slots) => {
    const full = slots.findIndex((slot) => (counters.get(slot.key) ?? 0) >= slot.limit);
    if (full >= 0) return full;
    for (const slot of slots) counters.set(slot.key, (counters.get(slot.key) ?? 0) + 1);
    return -1;
  };
  return {
    rows,
    counters,
    sw,
    async switches() {
      return structuredClone(this.sw);
    },
    async create(newRow) {
      rows.set(newRow.id, { ...newRow, payload: structuredClone(newRow.payload), usedAt: null, cancelledAt: null, firstConfirmedAt: null });
    },
    async peek(id, tokenId, userId, nowIso) {
      const row = rows.get(id);
      return live(row, tokenId, userId, nowIso) ? shape(row) : null;
    },
    async markAwaiting(id, tokenId, userId, nowIso, untilIso) {
      const row = rows.get(id);
      if (!live(row, tokenId, userId, nowIso) || row.tier !== "high" || row.firstConfirmedAt) return false;
      Object.assign(row, { firstConfirmedAt: nowIso, expiresAt: untilIso });
      return true;
    },
    async peekAwaiting(id, userId, nowIso) {
      const row = rows.get(id);
      return open(row, nowIso) && row.userId === userId && row.tier === "high" && row.firstConfirmedAt ? shape(row) : null;
    },
    // One step, as in SQL: nothing is taken unless the row is claimable, and the row is claimed only if every slot was.
    async claim(id, userId, mode, nowIso, slots) {
      const row = rows.get(id);
      const claimable =
        open(row, nowIso) && row.userId === userId && (mode.by === "connector" ? row.tokenId === mode.tokenId && row.tier === "normal" && !row.firstConfirmedAt : row.tier === "high" && row.firstConfirmedAt);
      if (!claimable) return { ok: false, reason: "gone" };
      const fullSlot = takeSlots(slots);
      if (fullSlot >= 0) return { ok: false, reason: "limit", fullSlot };
      row.usedAt = nowIso;
      return { ok: true, row: shape(row) };
    },
    async awaiting(userId) {
      return [...rows.values()].filter((row) => row.userId === userId && row.tier === "high" && row.firstConfirmedAt);
    },
    async reject(id, userId, nowIso) {
      const row = rows.get(id);
      if (!open(row, nowIso) || row.userId !== userId || row.tier !== "high" || !row.firstConfirmedAt) return null;
      Object.assign(row, { cancelledAt: nowIso, payload: {} });
      return shape(row);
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

// A stand-in for the hub's own routes: each refuses what the real one refuses (permission, organiser, company).
function fakeHub(perms = ["it"]) {
  const hub = {
    perms,
    writes: [],
    tickets: new Map([["ZZ-0042", { code: "ZZ-0042", title: "ZZTEST printer offline", status: "open", priority: "medium", assigneeId: null }]]),
    meetings: new Map([
      [40, { id: 40, title: "ZZTEST standup", organizer: "7", company: "Houzs IT", status: "scheduled", start: "2026-11-28T02:00:00.000Z", end: "2026-11-28T03:00:00.000Z", roomId: 1 }],
      [41, { id: 41, title: "ZZTEST other team", organizer: "9", company: "Houzs IT", status: "scheduled", start: "2026-11-28T04:00:00.000Z", end: "2026-11-28T05:00:00.000Z", roomId: 2 }],
      [50, { id: 50, title: "ZZTEST other company", organizer: "99", company: "ZZTEST Other Sdn Bhd", status: "scheduled", start: "2026-11-28T06:00:00.000Z", end: "2026-11-28T07:00:00.000Z", roomId: 3 }],
    ]),
    systems: [
      { code: "ZZ", name: "ZZTEST System", active: 1 },
      { code: "OLD", name: "ZZTEST Retired", active: 0 },
    ],
    users: [
      { id: 7, name: "ZZTEST Alice" },
      { id: 9, name: "ZZTEST Ben Lim" },
      { id: 11, name: "ZZTEST Ben Ong" },
    ],
  };
  const deny = { status: 403, body: { error: "You do not have permission for this" } };
  hub.read = async (path) => {
    if (path === "/api/v1/dev/systems") return { status: 200, body: { systems: hub.systems } };
    if (path === "/api/v1/dev/users") return { status: 200, body: { users: hub.users } };
    const meetingMatch = path.match(/^\/api\/v1\/meetings\/meetings\/(\d+)$/);
    if (meetingMatch) {
      const meeting = hub.meetings.get(Number(meetingMatch[1]));
      // Another company's meeting is not visible to this person at all.
      return meeting && meeting.company === "Houzs IT" ? { status: 200, body: { meeting: { ...meeting } } } : { status: 404, body: { error: "Meeting not found" } };
    }
    if (!hub.perms.includes("it")) return { status: 403, body: { error: "Not available to your role" } };
    const ticketMatch = path.match(/^\/api\/v1\/dev\/tickets\/([^/]+)$/);
    if (ticketMatch) {
      const ticket = hub.tickets.get(decodeURIComponent(ticketMatch[1]));
      return ticket ? { status: 200, body: { ticket: { ...ticket }, events: [] } } : { status: 404, body: { error: "Not found" } };
    }
    return { status: 404, body: { error: "Not found" } };
  };
  hub.write = async (actionId, req) => {
    if (!takeConfirmedAction(actionId, "tok1", req.method, req.path)) return { status: 403, body: { error: "The AI Connector is read-only" } };
    const meetingMatch = req.path.match(/^\/api\/v1\/meetings\/meetings\/(\d+)\/(cancel|start|end)$/);
    if (meetingMatch) {
      const meeting = hub.meetings.get(Number(meetingMatch[1]));
      if (!meeting || meeting.company !== "Houzs IT") return { status: 404, body: { error: "Meeting not found" } };
      if (meeting.organizer !== "7") return { status: 403, body: { error: "Only the organiser can change this meeting." } };
      hub.writes.push(req);
      meeting.status = meetingMatch[2] === "cancel" ? "cancelled" : meetingMatch[2] === "start" ? "live" : "ended";
      return { status: 200, body: { ok: true } };
    }
    if (!hub.perms.includes("it")) return deny;
    if (req.method === "DELETE" && !hub.perms.includes("delete_tickets")) return deny;
    hub.writes.push(req);
    if (req.method === "POST" && req.path === "/api/v1/dev/tickets") {
      const code = "ZZ-0043";
      hub.tickets.set(code, { code, title: req.body.title, status: "open", priority: req.body.priority, assigneeId: null });
      return { status: 201, body: { code } };
    }
    const code = req.path.split("/")[5];
    const ticket = hub.tickets.get(code);
    if (!ticket) return { status: 404, body: { error: "Not found" } };
    if (req.method === "DELETE") {
      hub.tickets.delete(code);
      return { status: 200, body: { ok: true } };
    }
    if (req.method === "PATCH") {
      if (req.body.status) ticket.status = req.body.status;
      if (req.body.priority) ticket.priority = req.body.priority;
      if (req.body.assignee_id !== undefined) ticket.assigneeId = req.body.assignee_id;
      return { status: 200, body: { ok: true } };
    }
    if (req.path.endsWith("/pickup")) {
      ticket.assigneeId = 7;
      return { status: 200, body: { ok: true } };
    }
    return { status: 201, body: { ok: true, event_id: 1 } };
  };
  return hub;
}

function deps(store, hub, over = {}) {
  const audits = [];
  return {
    audits,
    store,
    tokenId: "tok1",
    userId: 7,
    userName: "ZZTEST Alice",
    perms: hub.perms,
    origin: O,
    read: hub.read,
    write: (id, req) => {
      armConfirmedAction(id, "tok1", req.method, req.path);
      return hub.write(id, req);
    },
    audit: async (entry) => {
      audits.push(entry);
    },
    now: () => NOW,
    ...over,
  };
}

test("switch off: propose_change refuses with the switch an admin must turn on", async () => {
  const hub = fakeHub(["it", "delete_tickets"]);
  const offMain = await proposeChange(deps(memStore(OFF), hub), "tickets_update", "ZZ-0042", { status: "closed" });
  assert.equal(offMain.status, 403);
  assert.match(offMain.text, /"Allow AI actions"/);
  const offModule = await proposeChange(deps(memStore(switchesOn({ modules: ["meetings"] })), hub), "tickets_update", "ZZ-0042", { status: "closed" });
  assert.match(offModule.text, /"mcp\.write\.tickets"/);
  const offHigh = await proposeChange(deps(memStore(switchesOn()), hub), "meetings_cancel", "40", {});
  assert.match(offHigh.text, new RegExp(`"${HIGH_SWITCH.replace(/\./g, "\\.")}"`));
  const excluded = await proposeChange(deps(memStore(switchesOn({ high: true })), hub), "account_password", undefined, {});
  assert.match(excluded.text, /never available through the AI connector/);
  assert.equal(hub.writes.length, 0);
});

test("normal: propose writes nothing and answers before → after with a confirmationId", async () => {
  const store = memStore();
  const hub = fakeHub();
  const proposal = await proposeChange(deps(store, hub), "tickets_update", "zz-0042".toUpperCase(), { status: "in_progress", assignee_id: 7 });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.match(proposal.confirmationId, /^mcpa_[a-f0-9]{24}$/);
  assert.equal(proposal.tier, "normal");
  assert.deepEqual(proposal.before, { status: "open", assignee_id: null });
  assert.deepEqual(proposal.after, { status: "in_progress", assignee_id: 7 });
  assert.match(proposal.summary, /status: open → in_progress/);
  assert.match(proposal.summary, /assignee_id: \(empty\) → 7/);
  assert.equal(hub.writes.length, 0, "nothing written");
  assert.equal(store.rows.size, 1, "only the proposal row");
  assert.equal(hub.tickets.get("ZZ-0042").status, "open");
  assert.equal([...store.rows.values()][0].expiresAt, new Date(NOW + 10 * 60_000).toISOString());

  const create = await proposeChange(deps(store, hub), "tickets_create", undefined, { system_code: "ZZ", title: "ZZTEST VPN down" });
  assert.equal(create.before, null);
  assert.match(create.summary, /title: \(none\) → ZZTEST VPN down/);
  const unchanged = await proposeChange(deps(store, hub), "tickets_update", "ZZ-0042", { status: "open" });
  assert.match(unchanged.text, /Nothing to change/);
  const badField = await proposeChange(deps(store, hub), "tickets_update", "ZZ-0042", { reporter_external_id: "x" });
  assert.match(badField.text, /Not a field/);
  const noTarget = await proposeChange(deps(store, hub), "tickets_update", undefined, { status: "closed" });
  assert.match(noTarget.text, /needs a target: code/);
  assert.match((await proposeChange(deps(store, hub), "nope", "x", {})).text, /Unknown action/);
});

test("normal: confirm runs ONE call through the hub's route; the same id again is refused", async () => {
  const store = memStore();
  const hub = fakeHub();
  const d = deps(store, hub);
  const proposal = await proposeChange(d, "tickets_update", "ZZ-0042", { status: "in_progress", assignee_id: 7 });
  const first = await confirmAction(d, proposal.confirmationId);
  assert.equal(first.ok, true, first.text);
  assert.deepEqual(hub.writes, [{ method: "PATCH", path: "/api/v1/dev/tickets/ZZ-0042", body: { status: "in_progress", assignee_id: 7 } }]);
  assert.deepEqual(first.details.after, { status: "in_progress", assigneeId: 7, priority: "medium" });
  const second = await confirmAction(d, proposal.confirmationId);
  assert.equal(second.ok, false);
  assert.equal(second.status, 404);
  assert.equal(hub.writes.length, 1, "single use");
  assert.deepEqual([...store.rows.values()][0].payload, {}, "payload dropped once run");
});

test("normal: refused when the record changed since the summary (stale before)", async () => {
  const store = memStore();
  const hub = fakeHub();
  const proposal = await proposeChange(deps(store, hub), "tickets_update", "ZZ-0042", { status: "closed" });
  hub.tickets.get("ZZ-0042").assigneeId = 9;
  const confirmation = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(confirmation.status, 409);
  assert.match(confirmation.text, /changed by someone since the summary.*assigneeId/);
  assert.equal(hub.writes.length, 0);
});

test("normal: another company's record is refused (read as the person)", async () => {
  const store = memStore();
  const hub = fakeHub();
  const proposal = await proposeChange(deps(store, hub), "meetings_start_end", { id: 50, act: "start" }, {});
  assert.equal(proposal.ok, false);
  assert.equal(proposal.status, 404);
  assert.equal(store.rows.size, 0);
  assert.equal(hub.writes.length, 0);
});

test("normal: a person without the permission is refused, and the route's own check still runs at confirm", async () => {
  const noIt = fakeHub([]);
  const refused = await proposeChange(deps(memStore(), noIt), "tickets_update", "ZZ-0042", { status: "closed" });
  assert.equal(refused.status, 403);
  assert.match(refused.text, /needs the it permission/);

  // The catalog lets any signed-in person start a meeting, but the route allows only its organiser.
  const store = memStore();
  const hub = fakeHub();
  const notMine = await proposeChange(deps(store, hub), "meetings_start_end", { id: 41, act: "start" }, {});
  assert.equal(notMine.ok, true, JSON.stringify(notMine));
  const confirmation = await confirmAction(deps(store, hub), notMine.confirmationId);
  assert.equal(confirmation.ok, false);
  assert.equal(confirmation.status, 403);
  assert.match(confirmation.text, /Only the organiser/);
  assert.equal(hub.writes.length, 0);

  // Permission removed in the hub after the proposal: the route refuses the write.
  const later = fakeHub();
  const q = await proposeChange(deps(store, later), "tickets_create", undefined, { system_code: "ZZ", title: "ZZTEST" });
  later.perms = [];
  const outcome = await confirmAction(deps(store, later, { perms: ["it"] }), q.confirmationId);
  assert.equal(outcome.status, 403);
  assert.equal(outcome.text, "Not done - the hub refused: You do not have permission for this");
});

// Round 2, item A: a high-risk action is never completed from the chat.
test("high: confirm_action writes nothing, returns no code or phrase, and leaves it waiting for approval in the hub", async () => {
  const store = memStore(switchesOn({ high: true }));
  const hub = fakeHub(["it", "delete_tickets"]);
  const d = deps(store, hub);
  const proposal = await proposeChange(d, "meetings_cancel", "40", {});
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.equal(proposal.approval, "in_app");
  assert.ok(!("secondConfirmation" in proposal));
  const reply = await confirmAction(d, proposal.confirmationId);
  assert.equal(reply.status, 202);
  assert.match(reply.text, /never carried out from the chat/);
  assert.match(reply.text, /click Approve within 24 hours/);
  const said = JSON.stringify(reply);
  assert.doesNotMatch(said, /phrase|second_confirmation|CANCEL MEETING/i, "nothing the model could send back to approve it");
  assert.equal(hub.writes.length, 0);
  assert.equal(hub.meetings.get(40).status, "scheduled");
  assert.equal((await confirmAction(d, proposal.confirmationId)).status, 202, "confirming again still writes nothing");
  assert.equal(hub.writes.length, 0);
  const row = store.rows.get(proposal.confirmationId);
  assert.equal(row.expiresAt, new Date(NOW + 24 * 3600_000).toISOString(), "waits 24 hours");
  assert.deepEqual(d.audits.map((entry) => entry.action), ["ai_proposed"], "the proposal is audited");
  assert.doesNotMatch(src("../src/services/mcp/write-wrappers.ts"), /second_confirmation/, "no such argument in any tool schema");
});

test("high: Approve in the hub by the person who proposed it runs it once; another person cannot", async () => {
  const store = memStore(switchesOn({ high: true }));
  const hub = fakeHub(["it", "delete_tickets"]);
  const d = deps(store, hub);
  const proposal = await proposeChange(d, "meetings_cancel", "40", {});
  await confirmAction(d, proposal.confirmationId);
  const inApp = (over = {}) => deps(store, hub, { tokenId: "", audits: d.audits, audit: d.audit, ...over });

  const other = await approveAction(inApp({ userId: 9, userName: "ZZTEST Ben Lim" }), proposal.confirmationId);
  assert.equal(other.status, 404, "only the proposer");
  assert.equal(hub.writes.length, 0);

  const [first, second] = await Promise.all([approveAction(inApp(), proposal.confirmationId), approveAction(inApp(), proposal.confirmationId)]);
  assert.deepEqual([first.ok, second.ok].sort(), [false, true], "a double click runs it once");
  assert.deepEqual(hub.writes, [{ method: "POST", path: "/api/v1/meetings/meetings/40/cancel", body: {} }]);
  assert.equal(hub.meetings.get(40).status, "cancelled");
  assert.equal((await approveAction(inApp(), proposal.confirmationId)).status, 404);
  assert.deepEqual(d.audits.map((entry) => entry.action), ["ai_proposed", "ai_approved", "meetings_cancel"]);
  assert.match(d.audits[2].note, /approved in the hub by ZZTEST Alice/);
  assert.equal(d.audits[2].before.status, "scheduled");
});

test("high: Reject and lapse never run it; a waiting action whose record changed is refused at Approve", async () => {
  const store = memStore(switchesOn({ high: true }));
  const hub = fakeHub(["it", "delete_tickets"]);
  const d = deps(store, hub);
  const inApp = (over = {}) => deps(store, hub, { tokenId: "", audits: d.audits, audit: d.audit, ...over });

  const rejected = await proposeChange(d, "meetings_cancel", "40", {});
  await confirmAction(d, rejected.confirmationId);
  assert.equal((await rejectAction(inApp({ userId: 9 }), rejected.confirmationId)).status, 404, "only the proposer rejects");
  assert.equal((await rejectAction(inApp(), rejected.confirmationId)).ok, true);
  assert.equal((await approveAction(inApp(), rejected.confirmationId)).status, 404);
  assert.ok(d.audits.some((entry) => entry.action === "ai_rejected"));

  const lapsed = await proposeChange(d, "meetings_cancel", "40", {});
  await confirmAction(d, lapsed.confirmationId);
  assert.equal((await approveAction(inApp({ now: () => NOW + 24 * 3600_000 + 1 }), lapsed.confirmationId)).status, 404, "expired: never run later");

  const stale = await proposeChange(d, "meetings_cancel", "40", {});
  await confirmAction(d, stale.confirmationId);
  hub.meetings.get(40).status = "live";
  const refused = await approveAction(inApp(), stale.confirmationId);
  assert.equal(refused.status, 409);
  assert.equal(hub.writes.length, 0);
  assert.equal(hub.meetings.get(40).status, "live");
});

test("high: the AI connector can never approve (approval routes refuse its token and are excluded from the catalog)", () => {
  const admin = src("../src/routes/mcp/admin.ts");
  assert.ok(admin.indexOf('if (c.get("viaMcp")) return c.json') < admin.indexOf('app.route("/approvals", approvalsRoute)'), "the connector-token refusal runs first");
  assert.equal(isAllowlisted("POST", "/api/v1/ai-connector/approvals/mcpa_0123456789abcdef01234567/approve"), false);
  const approvals = src("../src/routes/mcp/approvals.ts");
  assert.match(approvals, /innerAsPerson\(c\.req\.raw/, "the write runs as the person's own session");
  const tools = src("../src/routes/mcp/connector/tools.ts");
  assert.match(tools, /cookie: raw\.headers\.get\("cookie"\)/);
});

test("audit: a confirmed write leaves who, before, after, the confirmationId and via ai_connector", async () => {
  const store = memStore();
  const hub = fakeHub();
  const d = deps(store, hub);
  const proposal = await proposeChange(d, "tickets_update", "ZZ-0042", { priority: "high" });
  await confirmAction(d, proposal.confirmationId);
  assert.equal(d.audits.length, 1);
  const entry = d.audits[0];
  assert.equal(entry.entity, "ticket");
  assert.equal(entry.entityId, "ZZ-0042");
  assert.equal(entry.action, "tickets_update");
  assert.equal(entry.before.priority, "medium");
  assert.equal(entry.after.priority, "high");
  assert.equal(entry.after.confirmationId, proposal.confirmationId);
  assert.match(entry.note, new RegExp(proposal.confirmationId));

  const inserted = [];
  await recordAudit(async (rows) => inserted.push(...rows), aiConnectorActor(7, "ZZTEST Alice"), [entry], () => {});
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].via, "ai_connector");
  assert.equal(inserted[0].actor_user_id, 7, "the person, not the token");
  assert.equal(inserted[0].before.priority, "medium");
  assert.equal(inserted[0].after.priority, "high");
  assert.equal(inserted[0].after.confirmationId, proposal.confirmationId, "the row is kept even when the route changed nothing else");

  const refused = await proposeChange(d, "tickets_update", "ZZ-0042", { status: "closed" });
  hub.perms = [];
  await confirmAction(deps(store, hub, { audits: d.audits, audit: d.audit, perms: ["it"] }), refused.confirmationId);
  assert.equal(d.audits.length, 1, "a refused write changes nothing and leaves no AI audit row");
});

test("audit: a confirmed create names the new record from the route's reply, else 'new' with the status", async () => {
  const store = memStore();
  const hub = fakeHub();
  const d = deps(store, hub);
  const ticket = await proposeChange(d, "tickets_create", undefined, { system_code: "ZZ", title: "ZZTEST VPN down" });
  await confirmAction(d, ticket.confirmationId);
  assert.equal(d.audits[0].entityId, "ZZ-0043");
  assert.equal(d.audits[0].after.responseStatus, 201);

  const withId = deps(store, hub, { write: async (id, req) => (req.path.endsWith("/comments") ? { status: 201, body: { id: 501 } } : hub.write(id, req)) });
  const comment = await proposeChange(withId, "tickets_comment_add", "ZZ-0042", { body: "ZZTEST note", visibility: "internal" });
  const done = await confirmAction(withId, comment.confirmationId);
  assert.equal(done.ok, true, done.text);
  assert.equal(withId.audits[0].entityId, "ZZ-0042", "a comment's row still names its ticket");
  assert.equal(withId.audits[0].after.createdId, "501");

  const noId = deps(store, hub, { write: async () => ({ status: 202, body: { ok: true } }) });
  const booking = await proposeChange(noId, "meetings_create", undefined, { title: "ZZTEST sync", start: "2026-12-14T10:00:00+08:00", end: "2026-12-14T11:00:00+08:00" });
  await confirmAction(noId, booking.confirmationId);
  assert.equal(noId.audits[0].entityId, "new");
  assert.equal(noId.audits[0].after.responseStatus, 202);

  assert.equal(createdIdOf({ ok: true, ids: [12], created: 1 }), "12");
  assert.equal(createdIdOf({ ids: [12, 13] }), "12,13");
  assert.equal(createdIdOf({ ticket: { code: "ZZ-0099", title: "x" } }), "ZZ-0099");
  assert.equal(createdIdOf({ id: 0 }), "0");
  assert.equal(createdIdOf({ ok: true }), null);
  assert.equal(createdIdOf(null), null);
});

test("daily limit: the one rule refuses past 30 a day, and past 10 high-risk", async () => {
  const store = memStore(switchesOn({ high: true }));
  const hub = fakeHub(["it", "delete_tickets"]);
  const day = "2026-11-27";
  store.counters.set(`write-high:u7:day:${day}`, WRITE_LIMITS.high);
  store.counters.set(`write:u7:day:${day}`, WRITE_LIMITS.high);
  const high = await proposeChange(deps(store, hub), "meetings_cancel", "40", {});
  await confirmAction(deps(store, hub), high.confirmationId);
  const refusedHigh = await approveAction(deps(store, hub, { tokenId: "" }), high.confirmationId);
  assert.equal(refusedHigh.status, 429);
  assert.match(refusedHigh.text, new RegExp(`limit of ${WRITE_LIMITS.high} high-risk`));
  assert.equal(store.counters.get(`write:u7:day:${day}`), WRITE_LIMITS.high, "a refused high-risk action takes none of the 30");
  assert.equal(store.counters.get(`write-high:u7:day:${day}`), WRITE_LIMITS.high);
  assert.equal(store.rows.get(high.confirmationId).usedAt, null, "refused by the limit: not claimed either");
  const normal = await proposeChange(deps(store, hub), "tickets_update", "ZZ-0042", { priority: "low" });
  assert.equal((await confirmAction(deps(store, hub), normal.confirmationId)).ok, true, "normal actions still run");

  store.counters.set(`write:u7:day:${day}`, WRITE_LIMITS.normal);
  const over = await proposeChange(deps(store, hub), "tickets_update", "ZZ-0042", { priority: "high" });
  const refused = await confirmAction(deps(store, hub), over.confirmationId);
  assert.equal(refused.status, 429);
  assert.match(refused.text, new RegExp(`limit of ${WRITE_LIMITS.normal} AI actions`));
  assert.equal(hub.writes.length, 1);
  assert.equal(myDayStartIso(NOW), "2026-11-26T16:00:00.000Z");
});

test("daily limit: two confirms racing for the last slot cannot both run (claim and limit are one step)", async () => {
  const store = memStore();
  const hub = fakeHub();
  store.counters.set("write:u7:day:2026-11-27", WRITE_LIMITS.normal - 1);
  const first = await proposeChange(deps(store, hub), "tickets_update", "ZZ-0042", { priority: "low" });
  const second = await proposeChange(deps(store, hub), "tickets_update", "ZZ-0042", { status: "in_progress" });
  const outcomes = await Promise.all([confirmAction(deps(store, hub), first.confirmationId), confirmAction(deps(store, hub), second.confirmationId)]);
  assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), [200, 429]);
  assert.equal(hub.writes.length, 1);
});

test("daily limit: a limiter error refuses the write (fail closed)", async () => {
  const store = memStore();
  const hub = fakeHub();
  store.claim = async () => {
    throw new Error("connection reset");
  };
  const proposal = await proposeChange(deps(store, hub), "tickets_update", "ZZ-0042", { priority: "low" });
  const outcome = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(outcome.status, 503);
  assert.doesNotMatch(outcome.text, /connection reset/);
  assert.equal(hub.writes.length, 0);
});

test("claim + daily limit are ONE SQL statement (row locked, slots chained, row marked used only if every slot was taken)", async () => {
  const { claimSql } = await import("../src/services/mcp/write-actions.ts");
  const sql = claimSql({ by: "connector", tokenId: "t" }, 1);
  assert.equal((sql.match(/^\s*WITH /gm) ?? []).length, 1);
  assert.match(sql, /FOR UPDATE\)/);
  assert.match(sql, /over_cap AS \(SELECT caps\.i FROM \(VALUES \(0, \?::text, \?::int\)\)/, "every counter is checked before any is taken");
  assert.match(sql, /room AS \(SELECT id FROM target WHERE NOT EXISTS \(SELECT 1 FROM over_cap\)\)/);
  assert.match(sql, /INSERT INTO mcp_counters [\s\S]*WHERE EXISTS \(SELECT 1 FROM room\)/);
  assert.match(sql, /UPDATE mcp_pending_actions SET used_at = \? WHERE id IN \(SELECT id FROM target\) AND EXISTS \(SELECT 1 FROM s0\)/);
  assert.match(claimSql({ by: "app" }, 2), /tier = 'high' AND first_confirmed_at IS NOT NULL/);
  assert.match(sql, /token_id = \? AND tier = 'normal' AND first_confirmed_at IS NULL/, "the connector can never claim a high-risk action");
});

test("review: a high-risk approval refused at the 30-a-day cap uses up none of its 10 high-risk slots", async () => {
  const store = memStore(switchesOn({ high: true }));
  const hub = fakeHub(["it", "delete_tickets"]);
  const day = "2026-11-27";
  store.counters.set(`write:u7:day:${day}`, WRITE_LIMITS.normal);
  const high = await proposeChange(deps(store, hub), "meetings_cancel", "40", {});
  await confirmAction(deps(store, hub), high.confirmationId);
  const refused = await approveAction(deps(store, hub, { tokenId: "" }), high.confirmationId);
  assert.equal(refused.status, 429);
  assert.match(refused.text, new RegExp(`limit of ${WRITE_LIMITS.normal} AI actions`));
  assert.equal(store.counters.get(`write-high:u7:day:${day}`) ?? 0, 0);
  const { writeSlots } = await import("../src/services/mcp/write-actions.ts");
  assert.deepEqual(writeSlots(7, "high", NOW).map((slot) => slot.key.split(":")[0]), ["write", "write-high"], "the total slot first");
});

test("review: if the proposal cannot be marked waiting, the reply says propose again, not go and approve", async () => {
  const store = memStore(switchesOn({ high: true }));
  const hub = fakeHub(["it", "delete_tickets"]);
  const d = deps(store, hub);
  const proposal = await proposeChange(d, "meetings_cancel", "40", {});
  store.markAwaiting = async () => false;
  const reply = await confirmAction(d, proposal.confirmationId);
  assert.equal(reply.ok, false);
  assert.equal(reply.status, 404);
  assert.match(reply.text, /Propose it again/);
  assert.doesNotMatch(reply.text, /Approve/);
  assert.equal(d.audits.length, 0, "no ai_proposed row for a proposal that is not waiting");
});

test("review: no separate count before the claim; the done text and the route's reply both reach the model", async () => {
  const source = src("../src/services/mcp/write-actions.ts");
  assert.doesNotMatch(source, /confirmedSince/, "the claim statement is the only limit check");
  const store = memStore();
  const hub = fakeHub();
  const proposal = await proposeChange(deps(store, hub), "tickets_update", "ZZ-0042", { priority: "low" });
  const done = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(done.ok, true);
  assert.ok("routeReply" in done.details && !("result" in done.details), "details cannot overwrite the result text");
  const said = JSON.parse(JSON.stringify({ result: done.text, ...done.details }));
  assert.equal(said.result, done.text);
  assert.match(src("../src/routes/mcp/connector/tools.ts"), /JSON\.stringify\(\{ result: actionResult\.text, \.\.\.actionResult\.details \}\)/);
});

test("review: wrapper ids and codes are checked whole, never cut to fit", async () => {
  const store = memStore();
  const hub = fakeHub();
  const d = deps(store, hub);
  for (const tool of ["propose_meeting_change", "propose_meeting_cancel"]) {
    const longId = await runWrapper(d, tool, { id: "1234567890123" });
    assert.equal(longId.ok, false, `${tool}: a 13-digit id is not read as its first 12 digits`);
    assert.match(longId.text, /meeting id/);
  }
  assert.equal((await runWrapper(d, "propose_meeting_start_end", { id: "4000000000001", act: "start" })).ok, false);
  assert.equal((await runWrapper(d, "propose_meeting_start_end", { id: "40", act: "start_and_more" })).ok, false);
  const longCode = await runWrapper(d, "propose_ticket_comment", { code: "ZZ-0042" + "9".repeat(40), body: "ZZTEST" });
  assert.equal(longCode.ok, false);
  assert.equal(longCode.target, "tickets_comment_add:?");
  assert.equal((await runWrapper(d, "propose_ticket", { system: "Z".repeat(21), title: "ZZTEST" })).ok, false);
  assert.doesNotMatch(src("../src/services/mcp/write-wrappers.ts"), /\.trim\(\)\.slice\(/);
});

test("review: an approved action's route audit row says ai_connector, not portal", async () => {
  await import("./support/load-app.mjs");
  const { markApprovedAction, isApprovedAction } = await import("../src/services/mcp/inner.ts");
  const req = new Request("https://support.example/api/v1/dev/tickets/ZZ-0042", { method: "DELETE" });
  assert.equal(isApprovedAction(req), false);
  markApprovedAction(req);
  assert.equal(isApprovedAction(req), true);
  assert.equal(isApprovedAction(new Request(req.url, { method: "DELETE", headers: { "x-ai-approved": "1" } })), false, "no header can claim it");
  assert.match(src("../src/middleware/dev-auth.ts"), /if \(isApprovedAction\(c\.req\.raw\)\) c\.set\("aiApproved", true\);/);
  assert.match(src("../src/services/audit/index.ts"), /via: readVar\(c, "viaMcp"\) \|\| readVar\(c, "aiApproved"\) \? "ai_connector" : "portal"/);
  assert.match(src("../src/routes/mcp/connector/tools.ts"), /markApprovedAction\(req\);\n  const personResponse/);
  const { actorOf } = await import("../src/services/audit/index.ts");
  const ctx = (vars) => ({ get: (key) => vars[key], req: { header: () => undefined, url: "https://support.example/x" } });
  assert.equal(actorOf(ctx({ user: { id: 7, name: "ZZTEST Alice" }, aiApproved: true })).via, "ai_connector");
  assert.equal(actorOf(ctx({ user: { id: 7, name: "ZZTEST Alice" } })).via, "portal");
});

// Round 2, item B.
test("summaries show every value whole; a value too long or binary is refused, not cut", async () => {
  const store = memStore();
  const hub = fakeHub();
  const long = "ZZTEST " + "x".repeat(1200);
  const proposal = await proposeChange(deps(store, hub), "tickets_comment_add", "ZZ-0042", { body: long, visibility: "internal" });
  assert.equal(proposal.ok, true, JSON.stringify(proposal));
  assert.ok(proposal.summary.includes(long), "the whole value is in the summary");
  assert.doesNotMatch(proposal.summary, /…/);
  const tooLong = await proposeChange(deps(store, hub), "tickets_comment_add", "ZZ-0042", { body: "y".repeat(MAX_SHOWN_VALUE + 1), visibility: "internal" });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.text, /more than the 4000 that can be shown whole/);
  const binary = await proposeChange(deps(store, hub), "tickets_comment_add", "ZZ-0042", { body: "ZZ\u0000\u0001", visibility: "internal" });
  assert.match(binary.text, /binary/);
  assert.doesNotMatch(src("../src/services/mcp/write-actions.ts"), /clip\((?:display|asText\(record)/, "no clipping of shown values");
});

test("redactedReply hides secrets at every level, arrays included", () => {
  assert.deepEqual(redactDeep({ user: { name: "ZZTEST", password: "p", nested: [{ api_key: "k", ok: 1 }] }, token: "t" }), {
    user: { name: "ZZTEST", password: "(not shown: see the hub)", nested: [{ api_key: "(not shown: see the hub)", ok: 1 }] },
    token: "(not shown: see the hub)",
  });
});

test("switches turned off after the proposal refuse the confirm; cancel drops it", async () => {
  const store = memStore();
  const hub = fakeHub();
  const proposal = await proposeChange(deps(store, hub), "tickets_update", "ZZ-0042", { status: "closed" });
  store.sw.modules.tickets = false;
  const refused = await confirmAction(deps(store, hub), proposal.confirmationId);
  assert.equal(refused.status, 403);
  assert.match(refused.text, /mcp\.write\.tickets/);
  store.sw.modules.tickets = true;
  assert.equal((await cancelAction(deps(store, hub), proposal.confirmationId)).ok, true);
  assert.equal((await confirmAction(deps(store, hub), proposal.confirmationId)).status, 404);
  assert.equal((await cancelAction(deps(store, hub), proposal.confirmationId)).ok, false);
  assert.equal((await confirmAction(deps(store, hub), "nonsense")).status, 400);
  store.sw.main = false;
  assert.match((await confirmAction(deps(store, hub), "mcpa_" + "a".repeat(24))).text, /Allow AI actions/);
  assert.equal(hub.writes.length, 0);
});

test("wrappers: thin calls into propose_change with the screen's fields", async () => {
  const store = memStore();
  const hub = fakeHub();
  const d = deps(store, hub);
  const ticket = await runWrapper(d, "propose_ticket", { system: "zz", title: "ZZTEST VPN down", description: "since 9", priority: "high" });
  assert.equal(ticket.ok, true, JSON.stringify(ticket));
  assert.match(ticket.summary, /ZZTEST System \(ZZ\)/);
  await confirmAction(d, ticket.confirmationId);
  const comment = await runWrapper(d, "propose_ticket_comment", { code: "zz-0042", body: "On it" });
  assert.match(comment.summary, /internal \(IT only\)/);
  await confirmAction(d, comment.confirmationId);
  const assign = await runWrapper(d, "propose_ticket_update", { code: "ZZ-0042", status: "close", assignee: "Alice" });
  assert.match(assign.summary, /status: open → closed/);
  await confirmAction(d, assign.confirmationId);
  assert.deepEqual(hub.writes, [
    { method: "POST", path: "/api/v1/dev/tickets", body: { system_code: "ZZ", title: "ZZTEST VPN down", description: "since 9", type: "bug", priority: "high", reporter_name: "ZZTEST Alice" } },
    { method: "POST", path: "/api/v1/dev/tickets/ZZ-0042/comments", body: { body: "On it", visibility: "internal" } },
    { method: "PATCH", path: "/api/v1/dev/tickets/ZZ-0042", body: { assignee_id: 7, status: "closed" } },
  ]);
  const bad = async (tool, args, re) => assert.match((await runWrapper(d, tool, args)).text, re);
  await bad("propose_ticket", { system: "OLD", title: "x" }, /No active system OLD/);
  await bad("propose_ticket", { system: "ZZ", title: "" }, /title/);
  await bad("propose_ticket_comment", { code: "ZZ-9999", body: "x" }, /No ticket ZZ-9999/);
  await bad("propose_ticket_update", { code: "ZZ-0042" }, /status and \/ or an assignee/);
  await bad("propose_ticket_update", { code: "ZZ-0042", assignee: "Ben" }, /matches 2 people/);
  await bad("propose_ticket_priority", { code: "ZZ-0042", priority: "urgent" }, /Priority/);
  await bad("propose_meeting_start_end", { id: 40, act: "pause" }, /start or end/);
  const cancel = await runWrapper(d, "propose_meeting_cancel", { id: 40 });
  assert.equal(cancel.ok, false);
  assert.match(cancel.text, /mcp\.write\.high/, "high switch off");
});

test("list_write_actions: only what this person may do with the switches on", () => {
  const sw = switchesOn({ modules: ["tickets"] });
  const listed = listWriteActions(["it"], sw, undefined, WRAPPER_FOR_ACTION);
  const ids = listed.actions.map((a) => a.action_id);
  assert.ok(ids.includes("tickets_update") && ids.includes("tickets_create"));
  assert.ok(!ids.some((id) => /delete/.test(id)), "never a delete");
  assert.ok(!ids.some((id) => id.startsWith("billing_")), "no billing permission");
  assert.equal(listed.actions.find((a) => a.action_id === "tickets_update").tool, "propose_ticket_update");
  assert.ok(listed.switchedOff.some((m) => m.module === "meetings" && /mcp\.write\.meetings/.test(m.ask)));
  assert.match(listWriteActions(["it"], sw, "nope", {}).error, /Unknown module/);
  assert.equal(listWriteActions(["it"], OFF, undefined, {}).actions.length, 0);
});

test("fence: devAuth lets an hbmcp_ token write only through takeConfirmedAction, armed once per action", () => {
  armConfirmedAction("mcpa_1", "tokA", "PATCH", "/api/v1/dev/tickets/ZZ-1");
  assert.equal(takeConfirmedAction("mcpa_1", "tokB", "PATCH", "/api/v1/dev/tickets/ZZ-1"), false);
  assert.equal(takeConfirmedAction("mcpa_1", "tokA", "PATCH", "/api/v1/dev/tickets/ZZ-1"), false);
  armConfirmedAction("mcpa_3", "tokA", "PATCH", "/api/v1/dev/tickets/ZZ-1");
  assert.equal(takeConfirmedAction("mcpa_3", "tokA", "DELETE", "/api/v1/dev/tickets/ZZ-1"), false);
  armConfirmedAction("mcpa_4", "tokA", "PATCH", "/api/v1/dev/tickets/ZZ-1");
  assert.equal(takeConfirmedAction("mcpa_4", "tokA", "PATCH", "/api/v1/dev/tickets/ZZ-1"), true);
  assert.equal(takeConfirmedAction("mcpa_4", "tokA", "PATCH", "/api/v1/dev/tickets/ZZ-1"), false);
  armConfirmedAction("mcpa_5", "tokA", "POST", "/api/v1/dev/me/password");
  assert.equal(takeConfirmedAction("mcpa_5", "tokA", "POST", "/api/v1/dev/me/password"), false, "excluded routes are never armed");
  assert.equal(isAllowlisted("POST", "/api/v1/auth/login"), false);
  assert.equal(takeConfirmedAction(undefined, "tokA", "PATCH", "/api/v1/dev/tickets/ZZ-1"), false);
  const auth = src("../src/middleware/dev-auth.ts");
  assert.match(auth, /if \(isWrite && !actionId\) return c\.json\(\{ error: "The AI Connector is read-only" \}, 403\)/);
  assert.match(auth, /if \(isWrite && !takeConfirmedAction\(actionId, tokenId, c\.req\.method, c\.req\.path\)\)/);
  assert.equal((connectorSource().match(/armConfirmedAction\(/g) ?? []).length, 1, "armed in exactly one place (innerAction)");
});

test("status / priority / type lists match db/schema.ts", () => {
  const schema = src("../src/db/schema.ts");
  const readNameList = (name) => JSON.parse(`[${schema.match(new RegExp(`export const ${name} = \\[([^\\]]*)\\]`))[1].replace(/\s+/g, " ").replace(/,\s*$/, "")}]`);
  assert.deepEqual(readNameList("TICKET_STATUSES"), [...TICKET_STATUSES]);
  assert.deepEqual(readNameList("TICKET_PRIORITIES"), [...TICKET_PRIORITIES]);
  assert.deepEqual(readNameList("TICKET_TYPES"), [...TICKET_TYPES]);
});

test("resolveAssignee: me, none, id, unique name", () => {
  const users = [{ id: 7, name: "ZZTEST Alice" }, { id: 9, name: "ZZTEST Ben Lim" }];
  assert.deepEqual(resolveAssignee("me", users, 7), { id: 7, name: "ZZTEST Alice" });
  assert.deepEqual(resolveAssignee("none", users, 7), { id: null, name: "nobody" });
  assert.deepEqual(resolveAssignee("9", users, 7), { id: 9, name: "ZZTEST Ben Lim" });
  assert.deepEqual(resolveAssignee("ben", users, 7), { id: 9, name: "ZZTEST Ben Lim" });
  assert.match(resolveAssignee("42", users, 7).error, /No active hub user/);
});

const listFor = (perms, sw = OFF) => Object.keys({ ...TOOL_NEEDS, ...WRAPPER_ENTRY, propose_change: 1, confirm_action: 1, cancel_action: 1 }).filter((n) => toolAllowed(n, perms, sw, WRAPPER_ENTRY));

test("P1: tools follow the hub permissions; write tools only while switched on", () => {
  const staff = listFor([]);
  const HELP = ["explain_error", "explain_screen", "glossary", "how_to", "module_overview", "onboarding", "show_me", "where_is"];
  assert.deepEqual(staff.sort(), ["daily_brief", "erp_get", ...HELP, "list_endpoints", "list_modules", "list_write_actions", "meetings_today", "get_meeting_file", "whoami"].sort());
  const it = listFor(["it"]);
  for (const toolName of ["ticket_summary", "tickets_today", "search", "fetch", "export_excel", "data_gaps"]) assert.ok(it.includes(toolName), toolName);
  assert.ok(!it.includes("health_summary"));
  assert.ok(listFor(["health_view"]).includes("health_summary"));
  for (const toolName of ["propose_ticket", "propose_change", "confirm_action", "cancel_action"]) assert.ok(!it.includes(toolName), `${toolName} hidden while off`);

  const on = listFor(["it"], switchesOn({ modules: ["tickets"] }));
  assert.ok(on.includes("propose_ticket") && on.includes("propose_change") && on.includes("confirm_action") && on.includes("cancel_action"));
  assert.ok(!on.includes("propose_meeting_booking"), "meetings module off");
  assert.ok(!listFor(["it"], switchesOn({ main: false })).includes("propose_ticket"), "main switch gates all");
  assert.ok(!listFor([], switchesOn({ modules: ["tickets"] })).includes("propose_ticket"), "no IT tickets permission: hidden even when on");
  assert.ok(!listFor(["it"], switchesOn()).includes("propose_meeting_cancel"), "high-risk wrapper needs the high switch");
  assert.ok(listFor(["it"], switchesOn({ high: true })).includes("propose_meeting_cancel"));
});

test("P1: every listed tool in routes/mcp/connector/ has a visibility rule", () => {
  const mcp = connectorSource() + src("../src/services/mcp/period-tools.ts") + src("../src/services/mcp/write-wrappers.ts");
  const names = [...mcp.matchAll(/\bname: "([a-z_]+)",\s*\n?\s*title:/g)].map((m) => m[1]);
  assert.ok(names.length >= 15, String(names.length));
  for (const toolName of names) assert.ok(toolName in TOOL_NEEDS || toolName in WRAPPER_ENTRY || ["propose_change", "confirm_action", "cancel_action"].includes(toolName), `no rule for ${toolName}`);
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
  const ok = (n) => toolAllowed(n, [], OFF, WRAPPER_ENTRY);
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
