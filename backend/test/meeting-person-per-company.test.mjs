// A self-set email must not make someone another company's person in Meetings: identity is "<system>:<user id>",
// the migration moves old email keys onto the right company's person, and old meeting file types become downloads.
// Synthetic zztest people only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";
import { personKey } from "../src/services/meetings/index.ts";

const MIGRATIONS = new URL("../src/db/migrations/", import.meta.url);
const MIGRATION = "030_meeting_person_per_company.sql";
const FILE_TYPES_MIGRATION = "031_meeting_file_types.sql";

test("two systems' users with the same email are two people", () => {
  assert.equal(personKey("IT", "42", "md@zztest.example"), "IT:42");
  assert.notEqual(personKey("IT", "42", "md@zztest.example"), personKey("HC", "9", "md@zztest.example"));
});

test("the hub and the ERPs build the actor key without the email", () => {
  for (const file of ["../src/routes/sys/meetings/meetings-shared.ts", "../src/routes/sys/meetings/people.ts"]) {
    const source = fs.readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(source, /personKey\([^)]*email/, file);
  }
});

test("migrations: email keys move to the right company's person (never a hub account that claimed the email); stored file types made safe", async (t) => {
  const databaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "zztest-pg-"));
  const port = 55000 + Math.floor(Math.random() * 4000);
  const database = new EmbeddedPostgres({ databaseDir, port, user: "postgres", password: "postgres", persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {} });
  await database.initialise();
  await database.start();
  const sql = postgres(`postgres://postgres:postgres@127.0.0.1:${port}/postgres`, { max: 1, onnotice: () => {} });
  t.after(async () => {
    await sql.end();
    await database.stop();
  });

  const files = fs.readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort();
  assert.ok(files.includes(MIGRATION), `${MIGRATION} exists`);
  for (const name of files.filter((fileName) => fileName < MIGRATION)) await sql.unsafe(fs.readFileSync(new URL(name, MIGRATIONS), "utf8"));

  // md@ is a real HC person; IT user 66 set the same email on their own hub account. sam@ is in HC and HK.
  await sql.unsafe(`
    INSERT INTO meeting_people (system_code, external_id, person_key, name, email) VALUES
      ('HC', '9', 'md@zztest.example', 'ZZTEST MD', 'md@zztest.example'),
      ('IT', '66', 'md@zztest.example', 'ZZTEST Intruder', 'md@zztest.example'),
      ('IT', '5', 'it5@zztest.example', 'ZZTEST IT', 'it5@zztest.example'),
      ('HC', '11', 'sam@zztest.example', 'ZZTEST Sam HC', 'sam@zztest.example'),
      ('HK', '12', 'sam@zztest.example', 'ZZTEST Sam HK', 'sam@zztest.example'),
      ('HK', '7', 'HK:7', 'ZZTEST No Email', NULL);
    INSERT INTO meetings (id, title, starts_at, ends_at, organizer, booked_by, created_in) VALUES
      (1, 'ZZTEST HC board', now(), now() + interval '1 hour', 'md@zztest.example', 'md@zztest.example', 'HC'),
      (2, 'ZZTEST hub call', now(), now() + interval '1 hour', 'it5@zztest.example', 'it5@zztest.example', 'IT'),
      (3, 'ZZTEST HK review', now(), now() + interval '1 hour', 'HK:7', 'HK:7', 'HK');
    INSERT INTO meeting_attendees (meeting_id, person_key) VALUES
      (1, 'it5@zztest.example'), (2, 'md@zztest.example'), (3, 'md@zztest.example'), (3, 'sam@zztest.example');
    INSERT INTO meeting_notifications (person_key, meeting_id, text) VALUES ('md@zztest.example', 2, 'ZZTEST invited');
    INSERT INTO meeting_history (meeting_id, who, text) VALUES (1, 'md@zztest.example', 'booked it');
    INSERT INTO meeting_files (meeting_id, r2_key, file_name, mime_type, size_bytes, uploaded_by) VALUES
      (1, 'zztest/1', 'zztest.pdf', 'application/pdf', 1, 'md@zztest.example'),
      (1, 'zztest/2', 'agenda.html', 'text/html', 1, 'HK:7'),
      (1, 'zztest/3', 'logo.svg', 'Image/SVG+XML; charset=utf-8', 1, 'HK:7');
  `);

  await sql.begin((tx) => tx.unsafe(fs.readFileSync(new URL(MIGRATION, MIGRATIONS), "utf8")));

  const people = await sql`SELECT system_code, external_id, person_key FROM meeting_people ORDER BY 1, 2`;
  for (const person of people) assert.equal(person.person_key, `${person.system_code}:${person.external_id}`);
  const meetings = await sql`SELECT id, organizer, booked_by FROM meetings ORDER BY id`;
  assert.deepEqual(meetings.map((meeting) => [meeting.organizer, meeting.booked_by]), [["HC:9", "HC:9"], ["IT:5", "IT:5"], ["HK:7", "HK:7"]]);
  const attendees = await sql`SELECT meeting_id, person_key FROM meeting_attendees ORDER BY 1, 2`;
  assert.deepEqual(attendees.map((attendee) => `${attendee.meeting_id} ${attendee.person_key}`), ["1 IT:5", "2 HC:9", "3 HC:9", "3 HK:12"]);
  assert.equal(attendees.some((attendee) => attendee.person_key === "IT:66"), false, "the hub account that claimed md@ gets nothing");
  assert.equal(attendees.some((attendee) => attendee.person_key === "HC:11"), false, "in a Hookka meeting sam@ is the Hookka Sam");
  assert.deepEqual((await sql`SELECT person_key FROM meeting_notifications`).map((row) => row.person_key), ["HC:9"]);
  assert.equal((await sql`SELECT who FROM meeting_history`)[0].who, "HC:9");
  assert.equal((await sql`SELECT uploaded_by FROM meeting_files WHERE r2_key = 'zztest/1'`)[0].uploaded_by, "HC:9");

  await sql.begin((tx) => tx.unsafe(fs.readFileSync(new URL(MIGRATION, MIGRATIONS), "utf8")));
  assert.equal((await sql`SELECT count(*)::int AS n FROM meeting_attendees`)[0].n, 4, "running it again changes nothing");

  assert.ok(files.includes(FILE_TYPES_MIGRATION), `${FILE_TYPES_MIGRATION} exists`);
  await sql.begin((tx) => tx.unsafe(fs.readFileSync(new URL(FILE_TYPES_MIGRATION, MIGRATIONS), "utf8")));
  const types = await sql`SELECT r2_key, mime_type FROM meeting_files ORDER BY r2_key`;
  assert.deepEqual(types.map((file) => file.mime_type), ["application/pdf", "application/octet-stream", "application/octet-stream"], "stored HTML / SVG types become a download");
});
