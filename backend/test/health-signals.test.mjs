// Which golden signal each system's checks watch, and what the morning summary says is not watched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDigest } from "../src/services/health/digest-words.ts";
import { listSystemSignals, rateSignals, sayUnwatched, signalsFor } from "../src/services/health/signals.ts";

const KNOWN = {
  HC: { email: "errors", ai: "errors", crashes: "errors", logins: "errors", db_load: "speed", db_size: "capacity", services: "speed errors", jobs: "jobs", queues: "jobs" },
  HK: { database: "speed", speed_errors: "speed errors", apis: "speed load", email: "errors", history: "jobs", scans: "jobs" },
  CONTS: { db_size: "capacity", emails_24h: "load errors", email: "errors", problems: "errors", screens: "errors", channels: "errors", channex: "errors", hostplatform: "errors", jobs: "jobs", queue: "jobs", bookings: "other", whatsapp: "other" },
  CARRES: { email: "errors", ai: "errors", jobs: "jobs", queues: "jobs" },
  CONNECT: { database: "speed", files: "errors", messages_failed: "errors", automation_failed: "errors", erp_payments: "errors", messages_waiting: "jobs", automation_overdue: "jobs", drip_overdue: "jobs", scheduled_jobs: "jobs" },
  HR: { database: "speed", hr_mail: "errors", sign_ins: "errors", storage: "capacity", morning_brief: "jobs", reminder_email: "jobs" },
  IT: { domains: "other" },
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

const target = (systemCode, active = 1) => ({ systemCode, active });
const report = (systemCode, checks) => ({ systemCode, receivedAt: "2026-03-01T00:00:00Z", report: { checks } });
const SYSTEMS = [{ code: "HC", name: "ZZTEST Alpha" }, { code: "HK", name: "ZZTEST Beta" }, { code: "IT", name: "ZZTEST Hub" }, { code: "CONTS", name: "ZZTEST Paused" }];

test("systems with a report or a checked address are listed; paused ones are left out", () => {
  const listed = listSystemSignals([target("HK"), target("CONTS", 0), target(null)], [report("IT", []), report("CONTS", [])], SYSTEMS);
  assert.deepEqual(listed.map((entry) => [entry.system, entry.receivedAt]), [["ZZTEST Beta", null], ["ZZTEST Hub", "2026-03-01T00:00:00Z"]]);
});

test("the morning summary names what is not watched, one line per signal", () => {
  const coverage = listSystemSignals([], [report("HC", [check("db_load", "ok"), check("crashes", "ok"), check("db_size", "ok")]), report("HK", [check("apis", "ok"), check("speed_errors", "ok")])], SYSTEMS);
  const expected = "Not watched yet:\n- Load: ZZTEST Alpha\n- Capacity: ZZTEST Beta";
  assert.equal(sayUnwatched(coverage), expected);
  const digest = buildDigest({ day: "2026-03-01", rows: [], openProblems: [], unchecked: [], coverage });
  assert.ok(digest.text.endsWith(`\n\n${expected}`));
  assert.ok(digest.notice.endsWith(expected));
});

test("nothing is said when every signal is watched", () => {
  const coverage = listSystemSignals([], [report("HC", [check("db_load", "ok"), check("crashes", "ok"), check("db_size", "ok"), check("traffic", "ok")])], SYSTEMS);
  assert.equal(sayUnwatched(coverage), "");
  assert.doesNotMatch(buildDigest({ day: "2026-03-01", rows: [], openProblems: [], unchecked: [], coverage }).text, /Not watched/);
});
