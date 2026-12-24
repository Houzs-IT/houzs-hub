// Meetings against a throwaway Postgres with every migration: someone outside a meeting sees only that the slot is taken,
// addresses stay with their owner, and a call's headers never change where a person's mail goes. Synthetic zztest rows only.
import "./support/load-app.mjs";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { Hono } from "hono";
import postgres from "postgres";

const { meetingsCore } = await import("../src/routes/sys/meetings/index.ts");
const { default: auditRoute } = await import("../src/routes/portal/dev/audit.ts");
const { getDb } = await import("../src/db/client.ts");
const MIGRATIONS = new URL("../src/db/migrations/", import.meta.url);
const databaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "zztest-pg-"));
// Below the ports Linux hands out for outgoing calls, or another test's connection could be sitting on it.
const port = 20_000 + Math.floor(Math.random() * 12_000);
const database = new EmbeddedPostgres({ databaseDir, port, user: "postgres", password: "postgres", persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {} });
await database.initialise();
await database.start();
const connectionString = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
const sql = postgres(connectionString, { max: 1, onnotice: () => {} });
for (const name of fs.readdirSync(MIGRATIONS).filter((fileName) => fileName.endsWith(".sql")).sort()) {
  await sql.unsafe(fs.readFileSync(new URL(name, MIGRATIONS), "utf8"));
}
after(async () => {
  await sql.end();
  await database.stop();
  setTimeout(() => process.exit(), 200).unref();
});

const app = new Hono();
app.use("*", async (c, next) => {
  c.set("systemCode", c.req.header("X-ZZ-System"));
  c.set("reporterId", c.req.header("X-Reporter-Id"));
  await next();
});
app.route("/", meetingsCore);

async function callAs(person, pathname, init = {}) {
  const [system, id] = person.split(":");
  const headers = { "Content-Type": "application/json", "X-ZZ-System": system, "X-Reporter-Id": id, "X-Person-Name": `ZZTEST ${id}`, "X-Person-Email": `${id}@zztest.example`, ...init.headers };
  const response = await app.request(pathname, { method: init.method ?? "GET", headers, body: init.body ? JSON.stringify(init.body) : undefined }, { HYPERDRIVE: { connectionString } });
  return { status: response.status, reply: await response.json() };
}

const DAY_MS = 86_400_000;
const inDays = (days, hour) => `${new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:00:00+08:00`;
const [room] = await sql`INSERT INTO meeting_rooms (name, seats, open_days, open_from, open_to) VALUES ('ZZTEST Room', 8, '{0,1,2,3,4,5,6}', 0, 24) RETURNING id`;
const slot = { roomId: room.id, start: inDays(3, 10), end: inDays(3, 11) };
const SECRET_WORDS = /ZZTEST secret|private note|meet\.zztest|outside@zztest|HC:guestinside/;

await callAs("HC:guestinside", "/unread");
const created = await callAs("HC:boss", "/meetings", {
  method: "POST",
  body: { ...slot, title: "ZZTEST secret title", notes: "private note", attendees: ["HC:guestinside"], guestEmails: ["outside@zztest.example"], videoType: "link", videoUrl: "https://meet.zztest.example/abc" },
});

test("someone outside sees that the room is taken and by whom, on the calendar and in the detail", async () => {
  assert.equal(created.status, 201, JSON.stringify(created.reply));
  const id = created.reply.ids[0];
  for (const pathname of [`/calendar?from=${encodeURIComponent(inDays(2, 0))}&to=${encodeURIComponent(inDays(4, 0))}`, `/meetings/${id}`]) {
    const outside = await callAs("HK:other", pathname);
    assert.equal(outside.status, 200);
    assert.doesNotMatch(JSON.stringify(outside.reply), SECRET_WORDS, pathname);
    const seen = outside.reply.meeting ?? outside.reply.meetings[0];
    assert.deepEqual([seen.title, seen.roomId, seen.organizer, seen.detailsHidden], ["Booked", room.id, "HC:boss", true]);
    for (const person of ["HC:boss", "HC:guestinside"]) assert.match(JSON.stringify((await callAs(person, pathname)).reply), /ZZTEST secret title.*meet\.zztest/s, `${person} still sees it all`);
  }
});

test("a clash says when, and names the meeting only to people in it", async () => {
  const draft = { ...slot, title: "ZZTEST second", attendees: ["HC:guestinside"], videoType: "none" };
  const outside = await callAs("HK:other", "/meetings", { method: "POST", body: draft });
  assert.equal(outside.status, 409);
  assert.doesNotMatch(JSON.stringify(outside.reply), /ZZTEST secret/);
  assert.equal(outside.reply.conflict.room.title, "Booked");
  assert.deepEqual([outside.reply.conflict.people[0].meeting.title, outside.reply.conflict.people[0].meeting.id], ["Booked", null], "busy, and not in which meeting");
  const inside = await callAs("HC:boss", "/meetings", { method: "POST", body: draft });
  assert.equal(inside.reply.conflict.room.title, "ZZTEST secret title");
});

test("whoever booked for someone else still sees their own booking in a clash", async () => {
  const later = { roomId: room.id, start: inDays(3, 14), end: inDays(3, 15), videoType: "none" };
  assert.equal((await callAs("HC:secretary", "/meetings", { method: "POST", body: { ...later, organizer: "HC:boss", title: "ZZTEST booked for boss" }, headers: { "X-Can-Manage-Rooms": "1" } })).status, 201);
  const clash = await callAs("HC:secretary", "/meetings", { method: "POST", body: { ...later, title: "ZZTEST second" } });
  assert.equal(clash.reply.conflict.room.title, "ZZTEST booked for boss");
});

test("finding a common time says when each person is busy and nothing else", async () => {
  const query = new URLSearchParams({ from: inDays(2, 0), to: inDays(4, 0), people: "HC:guestinside,HC:nobody" });
  const { status, reply } = await callAs("HK:other", `/busy?${query}`);
  assert.equal(status, 200);
  assert.deepEqual(reply, { busy: [{ key: "HC:guestinside", start: new Date(slot.start).toISOString(), end: new Date(slot.end).toISOString() }] });
  for (const bad of ["people=HC:boss", `from=${encodeURIComponent(inDays(2, 0))}&to=${encodeURIComponent(inDays(90, 0))}&people=HC:boss`, `from=${encodeURIComponent(inDays(2, 0))}&to=${encodeURIComponent(inDays(4, 0))}`]) assert.equal((await callAs("HK:other", `/busy?${bad}`)).status, 400, bad);
});

test("the organiser sees which colleague was emailed, not the address", async () => {
  const { reply } = await callAs("HC:boss", `/meetings/${created.reply.ids[0]}`);
  const sentTo = reply.meeting.emails.flatMap((email) => email.to);
  assert.ok(sentTo.length > 0);
  assert.doesNotMatch(sentTo.join(" "), /guestinside@/);
  assert.ok(sentTo.includes("ZZTEST guestinside"));
  assert.ok(sentTo.includes("outside@zztest.example"), "a guest's address is the one the organiser typed");
  await sql`UPDATE meeting_people SET email = 'newaddress@zztest.example' WHERE person_key = 'HC:guestinside'`;
  await sql`UPDATE meeting_mail SET last_error = 'refused guestinside@zztest.example' WHERE meeting_id = ${created.reply.ids[0]}`;
  const later = await callAs("HC:boss", `/meetings/${created.reply.ids[0]}`);
  assert.doesNotMatch(JSON.stringify(later.reply.meeting.emails), /guestinside@|newaddress@/, "nor an address the colleague had before, nor one in an error");
  await sql`UPDATE meeting_people SET email = 'guestinside@zztest.example' WHERE person_key = 'HC:guestinside'`;
});

test("a room manager outside the meeting reads its history without what it is about", async () => {
  const auditApp = new Hono();
  auditApp.use("*", async (c, next) => {
    c.set("user", { id: Number(c.req.header("X-ZZ-User")), perms: ["meeting_rooms"] });
    c.set("db", getDb(c.env));
    await next();
  });
  auditApp.route("/", auditRoute);
  const [online] = await sql`INSERT INTO meetings (title, starts_at, ends_at, room_id, organizer, booked_by, created_in) VALUES ('ZZTEST secret online', ${slot.start}, ${slot.end}, NULL, 'IT:7', 'IT:7', 'IT') RETURNING id`;
  await sql`INSERT INTO audit_log (entity, entity_id, action, actor_kind, actor_name, via, after) VALUES ('meeting', ${String(online.id)}, 'create', 'staff', 'ZZTEST', 'portal', ${sql.json({ title: "ZZTEST secret online" })})`;
  const read = async (id, user) => {
    const response = await auditApp.request(`/audit?entity=meeting&id=${id}`, { headers: { "X-ZZ-User": String(user) } }, { HYPERDRIVE: { connectionString } });
    return { status: response.status, said: await response.text() };
  };
  const slotHistory = await read(created.reply.ids[0], 8);
  assert.equal(slotHistory.status, 200, slotHistory.said);
  assert.doesNotMatch(slotHistory.said, SECRET_WORDS);
  assert.match(slotHistory.said, /only for people in the meeting/);
  assert.match(slotHistory.said, /"roomId"/);
  assert.match(slotHistory.said, /ZZTEST boss/);
  assert.doesNotMatch(slotHistory.said, /boss@zztest|"ip":"/);
  assert.equal((await read(online.id, 8)).status, 404);
  assert.match((await read(online.id, 7)).said, /ZZTEST secret online/);
});

test("the directory gives names to everyone and an address only to its owner", async () => {
  const { reply } = await callAs("HK:other", "/bootstrap");
  assert.ok(reply.people.some((person) => person.key === "HC:boss" && person.name), "colleagues can still be picked by name");
  assert.deepEqual(reply.people.filter((person) => person.email).map((person) => person.key), ["HK:other"]);
});

test("a call's headers never change a known person's address or switch them back on; the staff list does", async () => {
  const readPerson = async () => (await sql`SELECT email, active FROM meeting_people WHERE person_key = 'HC:known'`)[0];
  const sendList = (people) => callAs("HC:system", "/directory", { method: "PUT", body: { people } });
  await callAs("HC:known", "/unread");
  assert.deepEqual(await readPerson(), { email: "known@zztest.example", active: true }, "a new person is added");
  await callAs("HC:known", "/unread", { headers: { "X-Person-Email": "elsewhere@zztest.example" } });
  assert.equal((await readPerson()).email, "known@zztest.example");
  await sendList([{ id: "boss", name: "ZZTEST boss", email: "boss@zztest.example" }]);
  await callAs("HC:known", "/unread");
  assert.equal((await readPerson()).active, false, "left out of the staff list stays switched off");
  await sendList([{ id: "known", name: "ZZTEST known", email: "" }]);
  await callAs("HC:known", "/unread");
  assert.equal((await readPerson()).email, null, "an address the staff list left blank stays blank");
  await sendList([{ id: "known", name: "ZZTEST known", email: "moved@zztest.example" }]);
  assert.deepEqual(await readPerson(), { email: "moved@zztest.example", active: true });
});
