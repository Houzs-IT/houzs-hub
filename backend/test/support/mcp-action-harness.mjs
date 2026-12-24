// The shared stand-in hub for the AI connector's write actions: an in-memory proposal store, a fake hub whose routes
// refuse what the real ones refuse, and the deps one propose / confirm call needs. Synthetic records only (ZZTEST / ZZ- codes);
// nothing here touches a database.
import { armConfirmedAction, takeConfirmedAction } from "../../src/services/mcp/write-actions.ts";
import { WRITE_MODULES } from "../../src/services/mcp/write-catalog.ts";

const O = "https://support.example";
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
      [40, { id: 40, title: "ZZTEST standup", organizer: "7", company: "Houzs IT", status: "scheduled", start: "2026-11-28T02:00:00.000Z", end: "2026-11-28T03:00:00.000Z", roomId: 1, video: { type: "meet", url: "https://meet.example/zztest" }, notes: "ZZTEST notes", attendees: [] }],
      [41, { id: 41, title: "ZZTEST other team", organizer: "9", company: "Houzs IT", status: "scheduled", start: "2026-11-28T04:00:00.000Z", end: "2026-11-28T05:00:00.000Z", roomId: 2 }],
      [42, { id: 42, title: "ZZTEST weekly", organizer: "7", company: "Houzs IT", status: "scheduled", start: "2026-11-28T08:00:00.000Z", end: "2026-11-28T09:00:00.000Z", roomId: 1, seriesId: "zztest-series", attendees: [] }],
      [50, { id: 50, title: "ZZTEST other company", organizer: "99", company: "ZZTEST Other Sdn Bhd", status: "scheduled", start: "2026-11-28T06:00:00.000Z", end: "2026-11-28T07:00:00.000Z", roomId: 3 }],
    ]),
    rooms: new Map([
      [
        1,
        {
          id: 1,
          name: "ZZTEST Boardroom",
          location: "ZZTEST HQ",
          address: "1 ZZTEST Street",
          floor: "Level 3",
          seats: 10,
          equipment: ["screen"],
          open_days: [1, 2, 3, 4, 5],
          open_from: 9,
          open_to: 18,
          color: "#0b8043",
          buffer_min: 10,
          max_hours: 4,
          advance_days: 30,
          active: true,
          closures: [{ id: 1, from: "2026-12-25", to: "2026-12-25", reason: "ZZTEST holiday" }],
        },
      ],
      [
        2,
        {
          id: 2,
          name: "ZZTEST Huddle",
          location: "ZZTEST HQ",
          address: "1 ZZTEST Street",
          floor: "Level 2",
          seats: 4,
          equipment: [],
          open_days: [1, 2, 3, 4, 5],
          open_from: 9,
          open_to: 18,
          color: "#0b8043",
          buffer_min: 0,
          max_hours: 2,
          advance_days: 14,
          active: true,
          closures: [],
        },
      ],
    ]),
    invoices: new Map([
      [8, { id: 8, vendor: "ZZTEST Vendor", invoiceNo: "ZZTEST-001", invoiceDate: "2026-11-01", periodFrom: null, periodTo: null, billTo: "ZZ", total: 100, currency: "USD", chargeId: null, statementLineId: null, notes: "" }],
    ]),
    invoiceLines: [{ id: 3, invoiceId: 8, description: "ZZTEST seat", projectRef: "", amount: 100, kind: "line" }],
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
    if (path === "/api/v1/meetings/bootstrap") return { status: 200, body: { rooms: [...hub.rooms.values()].map((room) => structuredClone(room)) } };
    const meetingMatch = path.match(/^\/api\/v1\/meetings\/meetings\/(\d+)$/);
    if (meetingMatch) {
      const meeting = hub.meetings.get(Number(meetingMatch[1]));
      // Another company's meeting is not visible to this person at all.
      return meeting && meeting.company === "Houzs IT" ? { status: 200, body: { meeting: { ...meeting } } } : { status: 404, body: { error: "Meeting not found" } };
    }
    if (path === "/api/v1/dev/billing") {
      if (!hub.perms.includes("billing_edit")) return deny;
      return { status: 200, body: { invoices: [...hub.invoices.values()].map((invoice) => ({ ...invoice })), invoiceLines: hub.invoiceLines.map((line) => ({ ...line })), charges: [], cards: [], lines: [], projectRefs: [] } };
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
    // Replaces the room wholesale, as routes/sys/meetings/rooms.ts does: a field left out goes back to readRoom's default.
    const roomMatch = req.path.match(/^\/api\/v1\/meetings\/rooms\/(\d+)$/);
    if (roomMatch) {
      const room = hub.rooms.get(Number(roomMatch[1]));
      if (!room) return { status: 404, body: { error: "Room not found" } };
      hub.writes.push(req);
      Object.assign(room, {
        name: String(req.body.name ?? ""),
        location: String(req.body.location ?? ""),
        address: String(req.body.address ?? ""),
        floor: String(req.body.floor ?? ""),
        seats: Number(req.body.seats),
        equipment: Array.isArray(req.body.equipment) ? req.body.equipment : [],
        open_days: Array.isArray(req.body.days) ? req.body.days : [1, 2, 3, 4, 5],
        open_from: Number(req.body.openFrom ?? 9),
        open_to: Number(req.body.openTo ?? 18),
        color: String(req.body.color ?? "#0b8043"),
        buffer_min: Number(req.body.bufferMin ?? 0),
        max_hours: Number(req.body.maxHours ?? 0),
        advance_days: Number(req.body.advanceDays ?? 0),
        active: req.body.active !== false,
        closures: (Array.isArray(req.body.closures) ? req.body.closures : []).map((closure, index) => ({ id: index + 1, from: closure.from, to: closure.to, reason: String(closure.reason ?? "") })),
      });
      return { status: 200, body: { ok: true, futureBookings: 0 } };
    }
    if (req.path === "/api/v1/dev/notifications/read" || req.path === "/api/v1/meetings/notifications/read") {
      hub.writes.push(req);
      return { status: 200, body: { ok: true } };
    }
    const invoicePatch = req.method === "PATCH" && req.path.match(/^\/api\/v1\/dev\/billing\/invoices\/(\d+)$/);
    if (invoicePatch) {
      const invoice = hub.invoices.get(Number(invoicePatch[1]));
      if (!invoice) return { status: 404, body: { error: "Invoice not found" } };
      hub.writes.push(req);
      const { lines, ...fields } = req.body;
      Object.assign(invoice, fields);
      if (Array.isArray(lines)) hub.invoiceLines = [...hub.invoiceLines.filter((line) => line.invoiceId !== invoice.id), ...lines.map((line, index) => ({ ...line, id: 100 + index, invoiceId: invoice.id }))];
      return { status: 200, body: { ok: true } };
    }
    // The meeting PATCH reads videoType / videoUrl and ignores repeat / repeatUntil (routes/sys/meetings/bookings.ts).
    const meetingPatch = req.method === "PATCH" && req.path.match(/^\/api\/v1\/meetings\/meetings\/(\d+)$/);
    if (meetingPatch) {
      const meeting = hub.meetings.get(Number(meetingPatch[1]));
      if (!meeting || meeting.company !== "Houzs IT") return { status: 404, body: { error: "Meeting not found" } };
      if (meeting.organizer !== "7") return { status: 403, body: { error: "Only the organiser can change this meeting." } };
      hub.writes.push(req);
      for (const key of ["title", "start", "end", "roomId", "notes"]) if (req.body[key] !== undefined) meeting[key] = req.body[key];
      if (req.body.videoType !== undefined) meeting.video = { ...meeting.video, type: req.body.videoType };
      if (req.body.videoUrl !== undefined) meeting.video = { ...meeting.video, url: req.body.videoUrl };
      return { status: 200, body: { ok: true, changed: 1 } };
    }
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
    if (req.path.endsWith("/comments") && req.body.status) ticket.status = req.body.status;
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

export { NOW, O, OFF, deps, fakeHub, memStore, switchesOn };
