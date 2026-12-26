// A self-set email must not make someone another company's person in Meetings: identity is "<system>:<user id>",
// the migration moves old email keys onto the right company's person, and old meeting file types become downloads.
// Synthetic zztest people only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findFreePort } from "./support/free-port.mjs";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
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
  const port = await findFreePort();
  const database = new EmbeddedPostgres({ databaseDir, port, user: "postgres", password: "postgres", persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {} });
  await database.initialise();
  await database.start();
  const sql = postgres(`postgres://postgres:postgres@127.0.0.1:${port}/postgres`, { max: 1, onnotice: (notice) => notices.push(notice.message) });
  const notices = [];
  t.after(async () => {
    await sql.end();
    await database.stop();
  });

  const files = fs.readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort();
  assert.ok(files.includes(MIGRATION), `${MIGRATION} exists`);
  for (const name of files.filter((fileName) => fileName < MIGRATION)) await sql.unsafe(fs.readFileSync(new URL(name, MIGRATIONS), "utf8"));

  // md@ is a real HC person; IT user 66 set the same email on their own hub account. sam@ is in HC and HK.
  // dual@ is a hub user who is also in HC. dup@ is three HC rows: 99 and 100 synced together, 200 older.
  // new@ is two HK rows: 6 synced later than 5.
  await sql.unsafe(`
    INSERT INTO meeting_people (system_code, external_id, person_key, name, email, synced_at) VALUES
      ('HC', '9', 'md@zztest.example', 'ZZTEST MD', 'md@zztest.example', now()),
      ('IT', '66', 'md@zztest.example', 'ZZTEST Intruder', 'md@zztest.example', now()),
      ('IT', '5', 'it5@zztest.example', 'ZZTEST IT', 'it5@zztest.example', now()),
      ('IT', '8', 'dual@zztest.example', 'ZZTEST Dual hub', 'dual@zztest.example', now() - interval '1 day'),
      ('HC', '21', 'dual@zztest.example', 'ZZTEST Dual HC', 'dual@zztest.example', now()),
      ('HC', '11', 'sam@zztest.example', 'ZZTEST Sam HC', 'sam@zztest.example', now()),
      ('HK', '12', 'sam@zztest.example', 'ZZTEST Sam HK', 'sam@zztest.example', now()),
      ('HC', '100', 'dup@zztest.example', 'ZZTEST Dup 100', 'dup@zztest.example', '2026-12-01T00:00:00Z'),
      ('HC', '99', 'dup@zztest.example', 'ZZTEST Dup 99', 'dup@zztest.example', '2026-12-01T00:00:00Z'),
      ('HC', '200', 'dup@zztest.example', 'ZZTEST Dup 200', 'dup@zztest.example', '2026-11-01T00:00:00Z'),
      ('HK', '5', 'new@zztest.example', 'ZZTEST New 5', 'new@zztest.example', '2026-11-01T00:00:00Z'),
      ('HK', '6', 'new@zztest.example', 'ZZTEST New 6', 'new@zztest.example', '2026-12-01T00:00:00Z'),
      ('HK', '7', 'HK:7', 'ZZTEST No Email', NULL, now());
    INSERT INTO meetings (id, title, starts_at, ends_at, organizer, booked_by, created_in) VALUES
      (1, 'ZZTEST HC board', now(), now() + interval '1 hour', 'md@zztest.example', 'md@zztest.example', 'HC'),
      (2, 'ZZTEST hub call', now(), now() + interval '1 hour', 'it5@zztest.example', 'it5@zztest.example', 'IT'),
      (3, 'ZZTEST HK review', now(), now() + interval '1 hour', 'HK:7', 'HK:7', 'HK'),
      (4, 'ZZTEST hub sync', now(), now() + interval '1 hour', 'dual@zztest.example', 'dual@zztest.example', 'IT'),
      (6, 'ZZTEST booked for the MD', now(), now() + interval '1 hour', 'md@zztest.example', 'it5@zztest.example', 'IT'),
      (8, 'ZZTEST booked for Sam', now(), now() + interval '1 hour', 'sam@zztest.example', 'it5@zztest.example', 'IT');
    INSERT INTO meeting_attendees (meeting_id, person_key) VALUES
      (1, 'it5@zztest.example'), (1, 'dual@zztest.example'), (2, 'md@zztest.example'), (3, 'md@zztest.example'),
      (3, 'sam@zztest.example'), (3, 'dup@zztest.example'), (3, 'new@zztest.example'), (4, 'dup@zztest.example');
    INSERT INTO meeting_notifications (person_key, meeting_id, text) VALUES ('md@zztest.example', 2, 'ZZTEST invited'), ('sam@zztest.example', 6, 'ZZTEST booked');
    INSERT INTO meeting_links (id, code, name, room_ids, length_min, days, from_hour, to_hour, host_keys, created_in, created_by) VALUES
      (1, 'zztest-link', 'ZZTEST link', '{}', 30, '{1}', 9, 17, ARRAY['md@zztest.example', 'it5@zztest.example'], 'HC', 'md@zztest.example');
    INSERT INTO meeting_history (meeting_id, who, text) VALUES (1, 'md@zztest.example', 'booked it');
    INSERT INTO meeting_files (meeting_id, r2_key, file_name, mime_type, size_bytes, uploaded_by) VALUES
      (1, 'zztest/1', 'zztest.pdf', 'application/pdf', 1, 'md@zztest.example'),
      (1, 'zztest/2', 'agenda.html', 'text/html', 1, 'HK:7'),
      (1, 'zztest/3', 'logo.svg', 'Image/SVG+XML; charset=utf-8', 1, 'HK:7');
  `);

  const snapshot = async () => ({
    meetings: await sql`SELECT id, organizer, booked_by FROM meetings WHERE id IN (1, 2, 3, 4, 6, 8) ORDER BY id`,
    attendees: await sql`SELECT meeting_id, person_key FROM meeting_attendees WHERE meeting_id IN (1, 2, 3, 4, 6, 8) ORDER BY 1, 2`,
    notifications: await sql`SELECT id, person_key, meeting_id FROM meeting_notifications ORDER BY id`,
    history: await sql`SELECT id, who FROM meeting_history ORDER BY id`,
    files: await sql`SELECT id, uploaded_by, mime_type FROM meeting_files WHERE r2_key IN ('zztest/1', 'zztest/2', 'zztest/3') ORDER BY id`,
    links: await sql`SELECT id, created_by, host_keys FROM meeting_links ORDER BY id`,
    people: await sql`SELECT system_code, external_id, person_key FROM meeting_people ORDER BY 1, 2`,
  });
  const original = await snapshot();
  const migration030 = fs.readFileSync(new URL(MIGRATION, MIGRATIONS), "utf8");

  // The gate: sam@ (in HC and HK, not in the hub) booked a hub meeting for themselves. Organiser and booker
  // would both be a guess between two companies, with no clean booker to fall back to, so 030 stops, prints
  // counts only, and changes nothing (backup included).
  await sql.unsafe(`
    INSERT INTO meetings (id, title, starts_at, ends_at, organizer, booked_by, created_in) VALUES
      (9, 'ZZTEST Sam books for Sam', now(), now() + interval '1 hour', 'sam@zztest.example', 'sam@zztest.example', 'IT');
  `);
  await assert.rejects(sql.begin((tx) => tx.unsafe(migration030)), (error) => {
    assert.match(error.message, /^\[030\] stopped, nothing changed: 2 meeting control value\(s\) would be a guess .*organizer 1, booked_by 1, link creator 0, link host 0/);
    assert.doesNotMatch(error.message, /@|zztest|Sam/i, "counts only in the deploy log");
    return true;
  });
  assert.deepEqual((await sql`SELECT organizer, booked_by FROM meetings WHERE id = 9`)[0], { organizer: "sam@zztest.example", booked_by: "sam@zztest.example" });
  assert.deepEqual(await snapshot(), original, "nothing changed");
  assert.equal((await sql`SELECT to_regclass('meeting_bak_030_meetings') AS name`)[0].name, null, "the backup rolled back with it");
  await sql`DELETE FROM meetings WHERE id = 9`;

  notices.length = 0;
  await sql.begin((tx) => tx.unsafe(migration030));
  const report = notices.find((message) => message.startsWith("[030] rewriting:"));
  assert.ok(report, "a counts notice");
  assert.match(report, /organizer 5, booked_by 5, organizer fallbacks to the booker 1, attendees 8, .*link hosts 2, .*email keys left unresolved 0$/);
  assert.doesNotMatch(report, /@|zztest/i, "counts only in the deploy log");

  // The backup holds the original keys, behind RLS.
  const backup = async () => ({
    meetings: await sql`SELECT id, organizer, booked_by FROM meeting_bak_030_meetings ORDER BY id`,
    attendees: await sql`SELECT meeting_id, person_key FROM meeting_bak_030_meeting_attendees ORDER BY 1, 2`,
    notifications: await sql`SELECT id, person_key, meeting_id FROM meeting_bak_030_meeting_notifications ORDER BY id`,
    history: await sql`SELECT id, who FROM meeting_bak_030_meeting_history ORDER BY id`,
    files: await sql`SELECT id, uploaded_by, mime_type FROM meeting_bak_030_meeting_files ORDER BY id`,
    links: await sql`SELECT id, created_by, host_keys FROM meeting_bak_030_meeting_links ORDER BY id`,
    people: await sql`SELECT system_code, external_id, person_key FROM meeting_bak_030_meeting_people ORDER BY 1, 2`,
  });
  assert.deepEqual(await backup(), original, "backup tables match the original rows");
  const unprotected = await sql`SELECT relname FROM pg_class WHERE relname LIKE 'meeting_bak_030_%' AND relkind = 'r' AND NOT relrowsecurity`;
  assert.deepEqual([...unprotected], [], "RLS on every backup table");
  assert.equal((await sql`SELECT count(*)::int AS n FROM pg_class WHERE relname LIKE 'meeting_bak_030_%' AND relkind = 'r'`)[0].n, 9);

  const people = await sql`SELECT system_code, external_id, person_key FROM meeting_people ORDER BY 1, 2`;
  for (const person of people) assert.equal(person.person_key, `${person.system_code}:${person.external_id}`);
  const meetings = await sql`SELECT id, organizer, booked_by FROM meetings WHERE id IN (1, 2, 3, 4, 6, 8) ORDER BY id`;
  assert.deepEqual(meetings.map((meeting) => [meeting.organizer, meeting.booked_by]), [["HC:9", "HC:9"], ["IT:5", "IT:5"], ["HK:7", "HK:7"], ["IT:8", "IT:8"], ["HC:9", "IT:5"], ["IT:5", "IT:5"]],
    "a meeting made in the hub keeps its hub booker (and organiser when that is the booker); booked for someone else, the organiser is the ERP person, never IT:66 who set the same email; a hub booking for sam@ (HC or HK? a guess) has the booker IT:5 as organiser");
  const attendeesOf = async () => (await sql`SELECT meeting_id, person_key FROM meeting_attendees ORDER BY 1, 2`).map((attendee) => `${attendee.meeting_id} ${attendee.person_key}`);
  assert.deepEqual(await attendeesOf(), ["1 HC:21", "1 IT:5", "2 HC:9", "3 HC:9", "3 HC:99", "3 HK:12", "3 HK:6", "4 HC:99", "8 HC:11", "8 HK:12"]);
  const attendees = await attendeesOf();
  assert.equal(attendees.some((attendee) => attendee.endsWith(" IT:66")), false, "the hub account that claimed md@ gets nothing");
  assert.equal(attendees.includes("3 HC:11"), false, "in a Hookka meeting sam@ is the Hookka Sam");
  assert.equal(attendees.some((attendee) => /HC:(100|200)$/.test(attendee)), false, "one HC dup@: same sync time, lowest numeric id (99, not text-first 100)");
  assert.equal(attendees.some((attendee) => attendee.endsWith(" HK:5")), false, "one HK new@: the newest synced row");
  assert.deepEqual((await sql`SELECT person_key FROM meeting_notifications ORDER BY 1`).map((row) => row.person_key), ["HC:11", "HC:9", "HK:12"],
    "a notice for sam@ in a hub meeting goes to both ERP Sams");
  assert.deepEqual((await sql`SELECT created_by, host_keys FROM meeting_links`)[0], { created_by: "HC:9", host_keys: ["HC:9", "IT:5"] });
  assert.equal((await sql`SELECT who FROM meeting_history`)[0].who, "HC:9");
  assert.equal((await sql`SELECT uploaded_by FROM meeting_files WHERE r2_key = 'zztest/1'`)[0].uploaded_by, "HC:9");

  await sql.begin((tx) => tx.unsafe(migration030));
  assert.deepEqual(await attendeesOf(), attendees, "running it again changes nothing");
  assert.deepEqual(await backup(), original, "a re-run keeps the first backup");

  assert.ok(files.includes(FILE_TYPES_MIGRATION), `${FILE_TYPES_MIGRATION} exists`);
  await sql.begin((tx) => tx.unsafe(fs.readFileSync(new URL(FILE_TYPES_MIGRATION, MIGRATIONS), "utf8")));
  const types = await sql`SELECT r2_key, mime_type FROM meeting_files ORDER BY r2_key`;
  assert.deepEqual(types.map((file) => file.mime_type), ["application/pdf", "application/octet-stream", "application/octet-stream"], "stored HTML / SVG types become a download");

  // The deploy window: migrations ran, the old Worker still answers for a moment and writes the old shape.
  await sql.unsafe(`
    UPDATE meeting_people SET person_key = 'md@zztest.example', synced_at = now() WHERE system_code = 'HC' AND external_id = '9';
    INSERT INTO meetings (id, title, starts_at, ends_at, organizer, booked_by, created_in) VALUES
      (5, 'ZZTEST booked in the window', now(), now() + interval '1 hour', 'md@zztest.example', 'md@zztest.example', 'HC');
    INSERT INTO meeting_attendees (meeting_id, person_key) VALUES (5, 'sam@zztest.example'), (5, 'md@zztest.example');
    INSERT INTO meeting_files (meeting_id, r2_key, file_name, mime_type, size_bytes, uploaded_by) VALUES
      (5, 'zztest/4', 'window.html', 'text/html', 1, 'md@zztest.example');
    CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());
    INSERT INTO _migrations (name) VALUES ('${MIGRATION}'), ('${FILE_TYPES_MIGRATION}') ON CONFLICT DO NOTHING;
  `);
  const postDeploy = spawnSync(process.execPath, ["--import", "./test/support/quick-wait.mjs", "scripts/post-deploy.mjs"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${port}/postgres` },
    encoding: "utf8",
  });
  assert.equal(postDeploy.status, 0, postDeploy.stderr);
  assert.match(postDeploy.stdout, /^waited 60000 ms$/m, "waits for the old Worker to stop before putting rows right");
  assert.match(postDeploy.stdout, /\[030\] rewriting: organizer 1, booked_by 1, organizer fallbacks to the booker 0, attendees 2,/, "the deploy log shows counts");
  assert.doesNotMatch(postDeploy.stdout + postDeploy.stderr, /@|zztest/i, "and nothing personal");
  assert.deepEqual((await sql`SELECT organizer, booked_by FROM meetings WHERE id = 5`).map((meeting) => [meeting.organizer, meeting.booked_by]), [["HC:9", "HC:9"]]);
  assert.deepEqual((await sql`SELECT person_key FROM meeting_attendees WHERE meeting_id = 5 ORDER BY 1`).map((row) => row.person_key), ["HC:11", "HC:9"],
    "an email whose person row is already re-keyed is still mapped (sam@ in an HC meeting is the HC Sam)");
  assert.equal((await sql`SELECT person_key FROM meeting_people WHERE system_code = 'HC' AND external_id = '9'`)[0].person_key, "HC:9");
  assert.equal((await sql`SELECT mime_type FROM meeting_files WHERE r2_key = 'zztest/4'`)[0].mime_type, "application/octet-stream");
  assert.deepEqual(await attendeesOf(), [...attendees, "5 HC:11", "5 HC:9"].sort(), "earlier meetings are untouched");

  // A later deploy: 030 was applied more than an hour ago, so an email key left unclaimed is not handed out.
  await sql.unsafe(`
    UPDATE _migrations SET applied_at = now() - interval '2 hours';
    INSERT INTO meetings (id, title, starts_at, ends_at, organizer, booked_by, created_in) VALUES
      (7, 'ZZTEST old orphan', now(), now() + interval '1 hour', 'md@zztest.example', 'md@zztest.example', 'HC');
    INSERT INTO meeting_files (meeting_id, r2_key, file_name, mime_type, size_bytes, uploaded_by) VALUES
      (7, 'zztest/5', 'later.html', 'text/html', 1, 'HC:9');
  `);
  const laterDeploy = spawnSync(process.execPath, ["--import", "./test/support/quick-wait.mjs", "scripts/post-deploy.mjs"], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${port}/postgres` },
    encoding: "utf8",
  });
  assert.equal(laterDeploy.status, 0, laterDeploy.stderr);
  assert.doesNotMatch(laterDeploy.stdout, /waited/, "nothing to put right: no wait");
  assert.deepEqual((await sql`SELECT organizer FROM meetings WHERE id = 7`).map((meeting) => meeting.organizer), ["md@zztest.example"], "no re-run after the deploy window");
  assert.equal((await sql`SELECT mime_type FROM meeting_files WHERE r2_key = 'zztest/5'`)[0].mime_type, "text/html");
  assert.deepEqual(await backup(), original, "the post-deploy re-run never overwrote the backup");

  // The rollback block in the header puts every original row back.
  const rollback = migration030.split("-- ROLLBACK SQL BEGIN\n")[1].split("-- ROLLBACK SQL END")[0]
    .split("\n").filter(Boolean).map((line) => line.replace(/^-- /, "")).join("\n");
  assert.match(rollback, /^BEGIN;[\s\S]*COMMIT;$/);
  await sql.unsafe(rollback);
  const restored = await snapshot();
  const withoutTypes = (state) => ({ ...state, files: state.files.map(({ mime_type: _type, ...rest }) => rest) });
  assert.deepEqual(withoutTypes(restored), withoutTypes(original), "rollback restores the originals");
  assert.deepEqual(restored.files.map((file) => file.mime_type), ["application/pdf", "application/octet-stream", "application/octet-stream"],
    "by default the rollback keeps the safe file types");
});

test("the deploy log never names a remote database", async () => {
  const saved = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgres://zztest:zztest@db.zztest.example:6543/postgres";
  try {
    const { connect } = await import("../scripts/db.mjs");
    const { sql, target } = connect();
    await sql.end();
    assert.equal(target, "target: production");
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
  }
  for (const script of ["migrate.mjs", "post-deploy.mjs"]) {
    const text = fs.readFileSync(new URL(`../scripts/${script}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /hostname|DATABASE_URL\b.*console/, `${script} prints no host`);
  }
});

test("the deploy re-runs 030 and 031 after the Worker is live", () => {
  const workflow = fs.readFileSync(new URL("../../.github/workflows/deploy.yml", import.meta.url), "utf8");
  const deployAt = workflow.indexOf("npx wrangler deploy");
  const migrateAt = workflow.indexOf("run db:migrate");
  const postDeployAt = workflow.indexOf("run db:post-deploy");
  assert.ok(migrateAt > 0 && deployAt > migrateAt, "migrations still run first");
  assert.ok(postDeployAt > deployAt, "the re-run comes after the Worker deploy");
  const script = fs.readFileSync(new URL("../scripts/post-deploy.mjs", import.meta.url), "utf8");
  assert.match(script, new RegExp(MIGRATION.replace(/\./g, "\\.")));
  assert.match(script, new RegExp(FILE_TYPES_MIGRATION.replace(/\./g, "\\.")));
  assert.match(script, /SET LOCAL lock_timeout/, "a re-run waits for locks only briefly");
  assert.match(script, /applied_at > now\(\) - /, "only right after the deploy that applied them");
});
