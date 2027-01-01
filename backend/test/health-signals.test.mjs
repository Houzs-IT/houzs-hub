// Which golden signal each system's checks watch, and what the morning summary says is not watched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDigest } from "../src/services/health/digest-words.ts";
import { listSystemSignals, rateSignals, sayUnwatched, signalsFor } from "../src/services/health/signals.ts";

const KNOWN = {
  HC: { email: "errors", ai: "errors", crashes: "errors", logins: "errors", db_load: "speed", db_size: "capacity", services: "speed errors", backup: "errors", github_checks: "errors", db_memory: "capacity", traffic: "load", jobs: "jobs", queues: "jobs" },
  HK: { database: "speed", speed_errors: "speed errors", apis: "speed load", email: "errors", history: "jobs", scans: "jobs" },
  CONTS: { db_size: "capacity", emails_24h: "load errors", email: "errors", problems: "errors", screens: "errors", channels: "errors", channex: "errors", hostplatform: "errors", jobs: "jobs", queue: "jobs", bookings: "other", whatsapp: "other" },
  CARRES: { email: "errors", ai: "errors", jobs: "jobs", queues: "jobs" },
  CONNECT: { database: "speed", files: "errors", messages_failed: "errors", automation_failed: "errors", erp_payments: "errors", messages_waiting: "jobs", automation_overdue: "jobs", drip_overdue: "jobs", scheduled_jobs: "jobs" },
  HR: { database: "speed", hr_mail: "errors", sign_ins: "errors", storage: "errors", morning_brief: "jobs", reminder_email: "jobs" },
  IT: { domains: "other", db_size: "capacity", probes: "load", probe_failures: "errors" },
};

test("every known check maps as written down", () => {
  for (const [system, checks] of Object.entries(KNOWN)) {
    for (const [key, signals] of Object.entries(checks)) assert.deepEqual(signalsFor(system, key), signals.split(" "), `${system} ${key}`);
  }
});

test("an unknown check is judged by its key, and otherwise is other", () => {
  const guesses = { db_size: "capacity", file_storage: "capacity", page_speed: "speed", api_latency: "speed", requests_1h: "load", server_errors: "errors", app_crashes: "errors", screens: "errors", sync_queue: "jobs", nightly_job: "jobs", mystery: "other" };
  for (const [key, signal] of Object.entries(guesses)) assert.deepEqual(signalsFor("NEW", key), [signal], key);
});

const check = (key, status) => ({ key, status });

test("a signal takes its worst check, and a check that is off watches nothing", () => {
  assert.deepEqual(rateSignals("HC", [check("crashes", "warning"), check("logins", "ok"), check("services", "critical"), check("db_load", "ok"), check("db_size", "off"), check("jobs", "critical")]), { speed: "critical", load: "not_watched", errors: "critical", capacity: "not_watched" });
});

test("one Hookka check lights both speed and errors", () => {
  const signals = rateSignals("HK", [check("speed_errors", "critical")]);
  assert.deepEqual([signals.speed, signals.errors], ["critical", "critical"]);
});

test("a figure the system could not read is grey, never green, and a real warning beside it still shows", () => {
  const unread = { key: "backup", status: "warning", value: "Not measured", summary: "Could not be read" };
  assert.equal(rateSignals("HC", [unread]).errors, "not_measured");
  assert.equal(rateSignals("HC", [unread, check("crashes", "ok")]).errors, "not_measured");
  assert.equal(rateSignals("HC", [unread, check("crashes", "warning")]).errors, "warning");
  assert.equal(rateSignals("HC", [{ key: "backup", status: "critical", value: "Failed", summary: "Could not be checked" }]).errors, "critical");
});

const target = (systemCode, active = 1) => ({ systemCode, active });
const report = (systemCode, checks) => ({ systemCode, receivedAt: "2026-03-01T00:00:00Z", report: { checks } });
const NOW = Date.parse("2026-03-01T00:05:00Z");
const SYSTEMS = [{ code: "HC", name: "ZZTEST Alpha" }, { code: "HK", name: "ZZTEST Beta" }, { code: "IT", name: "ZZTEST Hub" }, { code: "CONTS", name: "ZZTEST Paused" }];

test("systems with a report or a checked address are listed; paused ones are left out", () => {
  const listed = listSystemSignals([target("HK"), target("CONTS", 0), target(null)], [report("IT", []), report("CONTS", [])], SYSTEMS, [], new Map(), NOW);
  assert.deepEqual(listed.map((entry) => [entry.system, entry.receivedAt]), [["ZZTEST Beta", null], ["ZZTEST Hub", "2026-03-01T00:00:00Z"]]);
});

test("the morning summary names what is not watched, one line per signal", () => {
  const coverage = listSystemSignals([], [report("HC", [check("db_load", "ok"), check("crashes", "ok"), check("db_size", "ok")]), report("HK", [check("apis", "ok"), check("speed_errors", "ok")])], SYSTEMS, [], new Map(), NOW);
  const expected = "Not watched yet:\n- Load: ZZTEST Alpha\n- Capacity: ZZTEST Beta";
  assert.equal(sayUnwatched(coverage), expected);
  const digest = buildDigest({ day: "2026-03-01", rows: [], openProblems: [], unchecked: [], coverage });
  assert.ok(digest.text.endsWith(`\n\n${expected}`));
  assert.ok(digest.notice.endsWith(expected));
});

test("nothing is said when every signal is watched", () => {
  const coverage = listSystemSignals([], [report("HC", [check("db_load", "ok"), check("crashes", "ok"), check("db_size", "ok"), check("traffic", "ok")])], SYSTEMS, [], new Map(), NOW);
  assert.equal(sayUnwatched(coverage), "");
  assert.doesNotMatch(buildDigest({ day: "2026-03-01", rows: [], openProblems: [], unchecked: [], coverage }).text, /Not watched/);
});

test("a report that carries its own database answer time watches Speed with it", () => {
  assert.equal(rateSignals("CONTS", [], { ok: true, latency_ms: 150 }).speed, "ok");
  assert.equal(rateSignals("CONTS", [], { ok: true, latency_ms: 3500 }).speed, "warning");
  assert.equal(rateSignals("CONTS", [], { ok: false, latency_ms: null }).speed, "critical");
  assert.equal(rateSignals("CONTS", []).speed, "not_watched");
});

test("the hub's own probe lights Speed for a checked system, by its newest sample", () => {
  const targets = [{ id: 7, systemCode: "CARRES", active: 1 }];
  const probe = (checkedAt, ok, ms) => ({ targetId: 7, checkedAt, ok, ms });
  const systems = [{ code: "CARRES", name: "ZZTEST Carres" }];
  const fast = listSystemSignals(targets, [], systems, [probe("2026-03-01T00:05:00Z", 1, 180), probe("2026-03-01T00:00:00Z", 1, 9000)]);
  assert.equal(fast[0].signals.speed, "ok");
  const slow = listSystemSignals(targets, [], systems, [probe("2026-03-01T00:05:00Z", 1, 2400)]);
  assert.equal(slow[0].signals.speed, "warning");
  const down = listSystemSignals(targets, [], systems, [probe("2026-03-01T00:05:00Z", 0, null)]);
  assert.equal(down[0].signals.speed, "critical");
  // A paused address's samples do not count: only the active one (id 8, no samples) is read.
  const paused = listSystemSignals(
    [{ id: 7, systemCode: "CARRES", active: 0 }, { id: 8, systemCode: "CARRES", active: 1 }],
    [{ systemCode: "CARRES", receivedAt: "2026-03-01T00:00:00Z", report: { checks: [] } }],
    systems,
    [probe("2026-03-01T00:05:00Z", 0, null)],
    new Map(),
    NOW,
  );
  assert.equal(paused[0].signals.speed, "not_watched");
});
