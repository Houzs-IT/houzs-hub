// A card names people and rooms and shows Malaysia time, so the person can judge what they say yes to. The real app on a
// real Postgres, through the connector's own endpoint; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { makeMeeting, makeRoom, makeTicket } from "./support/mcp-drill-specs.mjs";

const NEXT_YEAR = new Date().getFullYear() + 1;
const at = (clock, zone = "+08:00") => `${NEXT_YEAR}-03-10T${clock}:00${zone}`;

describe("a card a person can read", () => {
  let hub;
  before(async () => {
    hub = await startLiveHub();
  });
  after(async () => {
    await hub?.stop();
  });
  const readCard = async (person, tool, args) => {
    const card = await hub.callTool(person, tool, args);
    assert.equal(card.ok, true, card.text);
    return card.value;
  };
  const change = (actionId, target, changes) => ({ action_id: actionId, target: String(target), changes });

  test("giving someone's ticket to another person names both, on both ways in", async () => {
    const { code } = await makeTicket(hub.sql, { assigneeId: 905 });
    for (const [tool, args] of [["propose_ticket_update", { code, assignee: "Ben Ong" }], ["propose_change", change("tickets_update", code, { assignee_id: 906 })]]) {
      const { summary, confirmationId } = await readCard("it", tool, args);
      assert.match(summary, /Assignee: ZZTEST Ben Lim → ZZTEST Ben Ong/);
      assert.match(summary, /This takes the ticket from "ZZTEST Ben Lim"\./);
      assert.doesNotMatch(summary, /90[56]/);
      const [row] = await hub.sql`SELECT payload_json FROM mcp_pending_actions WHERE id = ${confirmationId}`;
      assert.equal(JSON.parse(row.payload_json).body.assignee_id, 906, "the stored change keeps the id");
    }
  });

  test("a free ticket, an unassigned one and a colleague who left read plainly", async () => {
    const free = await makeTicket(hub.sql);
    const { summary } = await readCard("it", "propose_ticket_update", { code: free.code, assignee: "Ben Ong" });
    assert.match(summary, /Assignee: nobody → ZZTEST Ben Ong/);
    assert.doesNotMatch(summary, /takes the ticket/);
    const taken = await makeTicket(hub.sql, { assigneeId: 905 });
    const unassign = await readCard("it", "propose_ticket_update", { code: taken.code, assignee: "none" });
    assert.match(unassign.summary, /Assignee: ZZTEST Ben Lim → nobody/);
    await hub.sql`UPDATE users SET active = 0 WHERE id = 905`;
    const left = await readCard("it", "propose_ticket_update", { code: taken.code, assignee: "Ben Ong" });
    await hub.sql`UPDATE users SET active = 1 WHERE id = 905`;
    assert.match(left.summary, /takes the ticket from hub user 905, no longer active/);
  });

  test("two people with one name are told apart", async () => {
    await hub.sql`UPDATE users SET name = 'ZZTEST Ben Lim' WHERE id = 906`;
    const { code } = await makeTicket(hub.sql);
    const { summary } = await readCard("it", "propose_ticket_update", { code, assignee: "906" });
    await hub.sql`UPDATE users SET name = 'ZZTEST Ben Ong' WHERE id = 906`;
    assert.match(summary, /→ ZZTEST Ben Lim \(id 906\)/);
  });

  test("two people with one name in one company are told apart too, and swapping them shows", async () => {
    const meeting = await makeMeeting(hub.sql, { start: at("08:00"), end: at("09:00") });
    await hub.callTool("admin", "meetings_today", {});
    await hub.sql`UPDATE users SET name = 'ZZTEST Ben Lim' WHERE id = 906`;
    const { summary } = await readCard("admin", "propose_meeting_change", { id: meeting.id, attendees: ["IT:905", "IT:906"] });
    await hub.sql`UPDATE users SET name = 'ZZTEST Ben Ong' WHERE id = 906`;
    assert.match(summary, /→ ZZTEST Ben Lim \([^)]*IT:905\), ZZTEST Ben Lim \([^)]*IT:906\)/);
  });

  test("a start moved by seconds shows, and a ticket already held names who holds it", async () => {
    const meeting = await makeMeeting(hub.sql, { start: at("10:00"), end: at("11:00") });
    const moved = await readCard("admin", "propose_meeting_change", { id: meeting.id, start: at("10:00").replace(":00+", ":30+") });
    assert.match(moved.summary, /10:00.AM \(Malaysia time\) → .*10:00:30.AM \(Malaysia time\)/);
    const { code } = await makeTicket(hub.sql, { assigneeId: 903 });
    const pickup = await readCard("it", "propose_ticket_pickup", { code });
    assert.match(pickup.summary, /Assignee \(now\): ZZTEST /);
    assert.doesNotMatch(pickup.summary, /903/);
  });

  test("moving a meeting shows both times in Malaysia time, and the room by name", async () => {
    const [oldRoom, newRoom] = [await makeRoom(hub.sql), await makeRoom(hub.sql)];
    const meeting = await makeMeeting(hub.sql, { roomId: oldRoom.id, start: at("10:00"), end: at("11:00") });
    const { summary, confirmationId } = await readCard("admin", "propose_meeting_change", { id: meeting.id, start: at("11:00"), end: at("12:00"), roomId: newRoom.id });
    assert.match(summary, new RegExp(`Start: \\w{3},? 10 Mar ${NEXT_YEAR}, 10:00.AM \\(Malaysia time\\) → .*11:00.AM \\(Malaysia time\\)`));
    assert.ok(summary.includes(`Room: ${oldRoom.name} → ${newRoom.name}`), summary);
    assert.doesNotMatch(summary, /\d{2}:\d{2}:\d{2}|T0\d:/);
    assert.equal((await hub.confirm("admin", confirmationId)).ok, true);
  });

  test("a time in the wrong zone is seen on the card, and the same moment in another zone is no change", async () => {
    const meeting = await makeMeeting(hub.sql, { start: at("10:00"), end: at("11:00") });
    const same = await hub.callTool("admin", "propose_meeting_change", { id: meeting.id, start: at("02:00", "Z") });
    assert.equal(same.ok, false);
    assert.match(same.text, /Nothing to change/);
    const wrong = await readCard("admin", "propose_meeting_change", { id: meeting.id, start: at("15:00", "Z"), end: at("16:00", "Z") });
    assert.match(wrong.summary, /Start: .* → .*11:00.PM \(Malaysia time\)/);
    assert.equal((await hub.callTool("admin", "propose_meeting_change", { id: meeting.id, start: `${NEXT_YEAR}-03-10T15:00` })).ok, false, "a time with no zone stays refused");
  });

  test("booking and cancelling name the room and the people", async () => {
    const room = await makeRoom(hub.sql);
    const meeting = await makeMeeting(hub.sql, { organizer: "other", roomId: room.id, start: at("14:00"), end: at("15:00") });
    const booking = await readCard("admin", "propose_meeting_booking", { title: "ZZTEST", start: at("16:00"), end: at("17:00"), roomId: room.id, attendees: ["IT:902"] });
    assert.ok(booking.summary.includes(`Room: (none) → ${room.name}`), booking.summary);
    assert.match(booking.summary, /People: \(none\) → ZZTEST Dan/);
    const cancel = await readCard("other", "propose_meeting_cancel", { id: meeting.id });
    assert.ok(cancel.summary.includes(`Room (now): ${room.name}`), cancel.summary);
    assert.match(cancel.summary, /Start \(now\): .*2:00.PM \(Malaysia time\)/);
  });
});
