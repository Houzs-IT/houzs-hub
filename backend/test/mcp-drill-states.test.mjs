// The state a record is in decides what may be done to it, and the hub's own routes hold those rules. So each case is run
// twice on identical records, by hand in the hub and through the connector, and both must end the same way.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { PEOPLE, startLiveHub } from "./support/mcp-live-hub.mjs";
import { makeMeeting, makeRoom, makeTicket, meetingTime } from "./support/mcp-drill-specs.mjs";
import { TICKET_STATUSES } from "../src/db/schema.ts";

const HOUR = 3_600_000;
const PLAIN = /Something went wrong|undefined|\[object|SELECT |violates|PostgresError/;

describe("drills: what state the record is in", () => {
  let hub;
  before(async () => {
    hub = await startLiveHub();
  });
  after(async () => {
    await hub?.stop();
  });

  // Asked, agreed to and, when high risk, approved. Refused at any of those steps counts as refused.
  async function throughConnector(person, actionId, target, changes) {
    const proposal = await hub.propose(person, actionId, target, changes);
    if (!proposal.ok) return { ok: false, text: proposal.text };
    const yes = await hub.confirm(person, proposal.value.confirmationId);
    if (!yes.ok || proposal.value.approval !== "in_app") return yes;
    const reply = await hub.approve(person, proposal.value.confirmationId);
    return { ok: reply.status === 200, text: reply.body?.message ?? reply.body?.error ?? "" };
  }

  const ticketRow = async (code) => {
    const [row] = await hub.sql`SELECT status, assignee_id, priority, picked_up_at IS NULL AS never_picked, resolved_at IS NULL AS never_resolved, closed_at IS NULL AS never_closed,
      (SELECT count(*)::int FROM ticket_events WHERE ticket_id = tickets.id) AS events FROM tickets WHERE code = ${code}`;
    return row;
  };

  const TICKET_ACTIONS = [
    ["tickets_pickup", "POST", (code) => `/api/v1/dev/tickets/${code}/pickup`, {}],
    ["tickets_update", "PATCH", (code) => `/api/v1/dev/tickets/${code}`, { status: "resolved" }],
    ["tickets_update", "PATCH", (code) => `/api/v1/dev/tickets/${code}`, { priority: "high", assignee_id: PEOPLE.benLim[0] }],
    ["tickets_comment_add", "POST", (code) => `/api/v1/dev/tickets/${code}/comments`, { body: "ZZTEST note", visibility: "public", status: "waiting_reporter" }],
  ];
  const ASSIGNEES = { nobody: null, me: PEOPLE.it[0], "someone else": PEOPLE.other[0] };
  for (const status of TICKET_STATUSES)
    for (const [who, assigneeId] of Object.entries(ASSIGNEES))
      for (const [actionId, method, route, body] of TICKET_ACTIONS)
        test(`ticket ${status}, held by ${who}: ${actionId} ${JSON.stringify(body)}`, async () => {
          const [handTicket, aiTicket] = [await makeTicket(hub.sql, { status, assigneeId }), await makeTicket(hub.sql, { status, assigneeId })];
          const byHand = await hub.byHand("it", method, route(handTicket.code), body);
          const outcome = await throughConnector("it", actionId, aiTicket.code, body);
          // The connector refuses a change to the value it already has; by hand that is accepted and does nothing.
          if (!/already has those values/.test(outcome.text)) assert.equal(outcome.ok, byHand.status < 300, `by hand ${byHand.status}, connector: ${outcome.text}`);
          assert.doesNotMatch(outcome.text, PLAIN);
          assert.deepEqual(await ticketRow(aiTicket.code), await ticketRow(handTicket.code));
        });

  const past = (hours) => new Date(Date.now() + hours * HOUR).toISOString();
  const MEETING_STATES = {
    "still to come": {},
    "running now": { start: past(-1), end: past(1), status: "live" },
    "already over": { start: past(-3), end: past(-2) },
    ended: { start: past(-1), end: past(1), status: "ended" },
    cancelled: { status: "cancelled" },
  };
  const MEETING_ACTIONS = [
    ["meetings_update", "PATCH", "", (id) => id, { title: "ZZTEST renamed" }],
    ["meetings_update", "PATCH", "", (id) => id, { start: meetingTime(5), end: meetingTime(5, 11) }],
    ["meetings_start_end", "POST", "/start", (id) => ({ id, act: "start" }), undefined],
    ["meetings_start_end", "POST", "/end", (id) => ({ id, act: "end" }), undefined],
    ["meetings_cancel", "POST", "/cancel", (id) => id, {}],
  ];
  const meetingRow = async (id) => {
    const [row] = await hub.sql`SELECT title LIKE '%renamed' AS renamed, status, extract(day FROM starts_at) AS day, started_at IS NULL AS never_started, ended_at IS NULL AS never_ended FROM meetings WHERE id = ${id}`;
    return row;
  };
  for (const [state, fields] of Object.entries(MEETING_STATES))
    for (const organizer of ["none", "other"])
      for (const [actionId, method, suffix, target, body] of MEETING_ACTIONS)
        test(`meeting ${state}, organised by ${organizer === "none" ? "me" : "someone else"}: ${actionId}${suffix} ${JSON.stringify(body ?? {})}`, async () => {
          const [handMeeting, aiMeeting] = [await makeMeeting(hub.sql, { ...fields, organizer }), await makeMeeting(hub.sql, { ...fields, organizer })];
          // Two test meetings at one time would clash with each other, so the other one is moved out of the way.
          await hub.sql`UPDATE meetings SET organizer = 'IT:zztest-away' WHERE id = ${aiMeeting.id}`;
          await hub.sql`DELETE FROM meeting_attendees WHERE meeting_id = ${aiMeeting.id}`;
          const byHand = await hub.byHand("none", method, `/api/v1/meetings/meetings/${handMeeting.id}${suffix}`, body ?? {});
          const handRow = await meetingRow(handMeeting.id);
          await hub.sql`DELETE FROM meetings WHERE id = ${handMeeting.id}`;
          await hub.sql`UPDATE meetings SET organizer = ${`IT:${PEOPLE[organizer][0]}`} WHERE id = ${aiMeeting.id}`;
          const outcome = await throughConnector("none", actionId, target(String(aiMeeting.id)), body);
          assert.equal(outcome.ok, byHand.status < 300, `by hand ${byHand.status} ${JSON.stringify(byHand.body)}, connector: ${outcome.text}`);
          assert.doesNotMatch(outcome.text, PLAIN);
          assert.deepEqual(await meetingRow(aiMeeting.id), handRow);
          await hub.sql`DELETE FROM meetings WHERE id = ${aiMeeting.id}`;
        });

  const slot = (days, from, to) => ({ start: meetingTime(days, from), end: meetingTime(days, to) });
  const ROOM_CASES = {
    free: [{}, slot(6, 10, 11)],
    "booked at that time": [{}, slot(6, 10, 11), slot(6, 10, 11)],
    "booked for part of it": [{}, slot(6, 10, 12), slot(6, 11, 13)],
    "booked until just before": [{}, slot(6, 11, 12), slot(6, 10, 11)],
    "not open for booking": [{ active: false }, slot(6, 10, 11)],
    "closed that date": [{ closed: true }, slot(6, 10, 11)],
    "booked for too long": [{ maxHours: 2 }, slot(6, 10, 15)],
    "too far ahead": [{ advanceDays: 3 }, slot(30, 10, 11)],
    "out of its hours": [{}, slot(6, 21, 22)],
  };
  for (const [name, [roomFields, time, taken]] of Object.entries(ROOM_CASES))
    for (const how of ["book", "move"])
      test(`room ${name}: ${how}`, async () => {
        const outcomes = [];
        for (const way of ["hand", "connector"]) {
          const room = await makeRoom(hub.sql, roomFields);
          if (roomFields.closed) await hub.sql`INSERT INTO meeting_room_closures (room_id, from_date, to_date, reason) VALUES (${room.id}, ${time.start.slice(0, 10)}, ${time.end.slice(0, 10)}, 'ZZTEST holiday')`;
          if (taken) await makeMeeting(hub.sql, { ...taken, organizer: "other", roomId: room.id });
          const body = { ...time, roomId: room.id };
          let outcome;
          if (how === "book") {
            const booking = { ...body, title: "ZZTEST booking" };
            const reply = way === "hand" ? await hub.byHand("none", "POST", "/api/v1/meetings/meetings", booking) : null;
            outcome = reply ? { ok: reply.status < 300, text: JSON.stringify(reply.body) } : await throughConnector("none", "meetings_create", undefined, booking);
          } else {
            const meeting = await makeMeeting(hub.sql, { organizer: "none", start: meetingTime(60), end: meetingTime(60, 11) });
            const reply = way === "hand" ? await hub.byHand("none", "PATCH", `/api/v1/meetings/meetings/${meeting.id}`, body) : null;
            outcome = reply ? { ok: reply.status < 300, text: JSON.stringify(reply.body) } : await throughConnector("none", "meetings_update", String(meeting.id), body);
          }
          const [{ booked }] = await hub.sql`SELECT count(*)::int AS booked FROM meetings WHERE room_id = ${room.id}`;
          outcomes.push({ ...outcome, booked });
          await hub.sql`DELETE FROM meetings`;
        }
        assert.equal(outcomes[1].ok, outcomes[0].ok, `by hand: ${outcomes[0].text}; connector: ${outcomes[1].text}`);
        assert.equal(outcomes[1].booked, outcomes[0].booked);
        assert.doesNotMatch(outcomes[1].text, PLAIN);
      });

  test("a room taken by someone else between the ask and the yes is not double booked", async () => {
    const room = await makeRoom(hub.sql);
    const booking = { ...slot(7, 10, 11), roomId: room.id, title: "ZZTEST booking" };
    const proposal = await hub.propose("none", "meetings_create", undefined, booking);
    await makeMeeting(hub.sql, { ...slot(7, 10, 11), organizer: "other", roomId: room.id });
    const outcome = await hub.confirm("none", proposal.value.confirmationId);
    assert.equal(outcome.ok, false);
    assert.match(outcome.text, /the room is already booked from \d{4}-\d{2}-\d{2} 10:00 to \d{4}-\d{2}-\d{2} 11:00 \(Malaysia time\)/);
    assert.doesNotMatch(outcome.text, /ZZTEST meeting/, "someone else's meeting title stays out");
  });

  test("two people say yes at the same moment: one room booking, one pick-up", async () => {
    for (let round = 0; round < 5; round++) {
      const room = await makeRoom(hub.sql);
      const booking = { ...slot(8 + round, 10, 11), roomId: room.id, title: "ZZTEST race" };
      const bookings = [await hub.propose("it", "meetings_create", undefined, booking), await hub.propose("other", "meetings_create", undefined, booking)];
      const booked = await Promise.all([hub.confirm("it", bookings[0].value.confirmationId), hub.confirm("other", bookings[1].value.confirmationId)]);
      assert.equal(booked.filter((outcome) => outcome.ok).length, 1, booked.map((outcome) => outcome.text).join(" / "));

      const ticket = await makeTicket(hub.sql);
      const pickups = [await hub.propose("it", "tickets_pickup", ticket.code), await hub.propose("other", "tickets_pickup", ticket.code)];
      const picked = await Promise.all([hub.confirm("it", pickups[0].value.confirmationId), hub.confirm("other", pickups[1].value.confirmationId)]);
      assert.equal(picked.filter((outcome) => outcome.ok).length, 1, picked.map((outcome) => outcome.text).join(" / "));
    }
  });
});
