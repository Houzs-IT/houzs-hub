// The four golden signals: which of them each system's own report checks watch. No database here.
import type { HealthReport, HealthStatus } from "../../db/schema";
import { findStuck, type DatabaseCheck } from "./database-state.ts";
import type { StaffSignal } from "./staff-waits.ts";

export const GOLDEN_SIGNALS = ["speed", "load", "errors", "capacity"] as const;
export type GoldenSignal = (typeof GOLDEN_SIGNALS)[number];
export type Signal = GoldenSignal | "jobs" | "other";
export type SignalStatus = "ok" | "warning" | "critical" | "not_watched" | "not_measured";
export type SignalStatuses = Record<GoldenSignal, SignalStatus>;
export type SignalNotes = Partial<Record<GoldenSignal, string[]>>;
// A system sends every 5 minutes; after three missed reports its last colours say nothing about now.
export const STALE_REPORT_MS = 15 * 60_000;

// notes: what the staff's own browsers measured, in words.
export type SystemSignals = { code: string; system: string; receivedAt: string | null; signals: SignalStatuses; notes: SignalNotes };

export const SIGNAL_NAMES: Record<GoldenSignal, string> = { speed: "Speed", load: "Load", errors: "Errors", capacity: "Capacity" };

// By the system's code in the systems table, then the check's key.
const KNOWN_CHECKS: Record<string, Record<string, Signal[]>> = {
  HC: {
    // Email and AI checks count what failed.
    email: ["errors"],
    ai: ["errors"],
    crashes: ["errors"],
    logins: ["errors"],
    db_load: ["speed"],
    db_size: ["capacity"],
    // Outside services that fail or hold the system up.
    services: ["speed", "errors"],
    // Whether the cache and the supply-chain connection answer, and whether posted documents moved their stock.
    connections: ["errors"],
    ledger: ["errors"],
    // The daily copy of the database and the daily checks on GitHub: red there is something that failed.
    backup: ["errors"],
    github_checks: ["errors"],
    db_memory: ["capacity"],
    traffic: ["load"],
    jobs: ["jobs"],
    queues: ["jobs"],
  },
  HK: {
    database: ["speed"],
    speed_errors: ["speed", "errors"],
    // Lists the slowest and the busiest addresses.
    apis: ["speed", "load"],
    email: ["errors"],
    history: ["jobs"],
    scans: ["jobs"],
  },
  CONTS: {
    db_size: ["capacity"],
    // Counts both what was sent and what failed.
    emails_24h: ["load", "errors"],
    email: ["errors"],
    problems: ["errors"],
    screens: ["errors"],
    channels: ["errors"],
    channex: ["errors"],
    hostplatform: ["errors"],
    jobs: ["jobs"],
    queue: ["jobs"],
    bookings: ["other"],
    whatsapp: ["other"],
  },
  CARRES: {
    email: ["errors"],
    ai: ["errors"],
    jobs: ["jobs"],
    queues: ["jobs"],
  },
  CONNECT: {
    database: ["speed"],
    // Says only whether file storage answered, not how full it is.
    files: ["errors"],
    messages_failed: ["errors"],
    automation_failed: ["errors"],
    erp_payments: ["errors"],
    messages_waiting: ["jobs"],
    automation_overdue: ["jobs"],
    drip_overdue: ["jobs"],
    scheduled_jobs: ["jobs"],
  },
  HR: {
    database: ["speed"],
    hr_mail: ["errors"],
    sign_ins: ["errors"],
    // Says only whether the document storage answered, not how full it is.
    storage: ["errors"],
    morning_brief: ["jobs"],
    reminder_email: ["jobs"],
  },
  IT: {
    domains: ["other"],
    db_size: ["capacity"],
    probes: ["load"],
    probe_failures: ["errors"],
    money_ai_cost: ["load"],
    money_egress: ["load"],
    egress_month: ["capacity"],
  },
};

// For a check added after this list was written, judged by the words in its key.
const KEY_WORDS: [RegExp, Signal][] = [
  [/db_size|storage|disk|capacity|quota/, "capacity"],
  [/speed|latency|slow/, "speed"],
  [/traffic|requests/, "load"],
  [/error|crash|problem|screens|fail/, "errors"],
  [/job|queue|cron|schedule/, "jobs"],
];

export function signalsFor(system: string, key: string): Signal[] {
  const known = KNOWN_CHECKS[system]?.[key];
  if (known) return known;
  const guessed = KEY_WORDS.filter(([pattern]) => pattern.test(key.toLowerCase())).map(([, signal]) => signal);
  return guessed.length ? guessed : ["other"];
}

// Another source that is fine must not turn a signal green whose own report stopped.
const RANKS: Record<SignalStatus, number> = { not_watched: 0, ok: 1, not_measured: 2, warning: 3, critical: 4 };

const SLOW_MS = 2000;

// Three quarters of the 8 GB of disk in the Supabase plan, for every system. Most reports only state their size.
const DB_SIZE_WARNING_GB = 6;
const isDatabaseLarge = (check: { key: string; value?: string }) => check.key === "db_size" && Number(/^([\d.]+) GB$/.exec(check.value ?? "")?.[1] ?? 0) >= DB_SIZE_WARNING_GB;

// A size over the line is a warning even when the report itself calls it ok.
export const rateCheck = (check: { key: string; status: HealthStatus; value?: string }): HealthStatus => (check.status === "ok" && isDatabaseLarge(check) ? "warning" : check.status);

// A system that could not read one of its own figures: the light is grey, while the alerts still tell it as a warning.
export const UNREAD = /^could not (be (checked|read|measured)|read)\b/i;
const isUnread = (check: { status: HealthStatus; value?: string; summary?: string }) => check.status === "warning" && (check.value?.toLowerCase() === "not measured" || UNREAD.test(check.summary ?? ""));

const timing = (ok: boolean, ms: number | null): SignalStatus => (!ok ? "critical" : (ms ?? 0) >= SLOW_MS ? "warning" : "ok");

const raise = (statuses: SignalStatuses, signal: GoldenSignal, status: SignalStatus) => {
  if (RANKS[status] > RANKS[statuses[signal]]) statuses[signal] = status;
};

// The worst check wins. A check that is switched off watches nothing. A report that carries its own
// database answer time (db.latency_ms) watches Speed with it, by the page's rule: slow is 2000 ms.
export function rateSignals(system: string, checks: { key: string; status: HealthStatus; value?: string; summary?: string }[], db?: { ok: boolean; latency_ms: number | null } | null): SignalStatuses {
  const statuses: SignalStatuses = { speed: "not_watched", load: "not_watched", errors: "not_watched", capacity: "not_watched" };
  for (const check of checks) {
    const { key } = check;
    const status = isUnread(check) ? "not_measured" : rateCheck(check);
    if (status === "off") continue;
    for (const signal of signalsFor(system, key)) {
      if (signal !== "jobs" && signal !== "other") raise(statuses, signal, status);
    }
  }
  if (db) raise(statuses, "speed", timing(db.ok, db.latency_ms));
  return statuses;
}

type Target = { id?: number; systemCode: string | null; active: number };
type Report = { systemCode: string; receivedAt: string; report: HealthReport };
export type ProbeSample = { targetId: number; checkedAt: string; ok: number; ms: number | null } & Partial<DatabaseCheck>;

const toDatabaseCheck = ({ targetId, checkedAt, dbAsked = null, dbFailed = null, dbMs = null, dbError = null }: ProbeSample): DatabaseCheck => ({ targetId, checkedAt, dbAsked, dbFailed, dbMs, dbError });

// Every system the hub checks or hears from. One whose addresses are all paused is left out, as in the alerts.
// The hub's own probe times every checked address from outside, so when probe results are passed in, Speed is
// watched for every checked system even when its report carries no speed check of its own.
export function listSystemSignals(targets: Target[], reports: Report[], systems: { code: string; name: string }[], probes: ProbeSample[] = [], staff: Map<string, StaffSignal[]> = new Map(), nowMs: number = Date.now()): SystemSignals[] {
  const names = new Map(systems.map((system) => [system.code, system.name]));
  const codes = new Set([...targets.flatMap((target) => (target.systemCode ? [target.systemCode] : [])), ...reports.map((report) => report.systemCode)]);
  return [...codes]
    .filter((code) => {
      const ownTargets = targets.filter((target) => target.systemCode === code);
      return !ownTargets.length || ownTargets.some((target) => target.active);
    })
    .map((code) => {
      const latest = reports.find((report) => report.systemCode === code);
      const signals = rateSignals(code, latest?.report.checks ?? [], latest?.report.db);
      const isStale = latest !== undefined && nowMs - Date.parse(latest.receivedAt) > STALE_REPORT_MS;
      for (const signal of GOLDEN_SIGNALS) if (isStale && signals[signal] !== "not_watched") signals[signal] = "not_measured";
      for (const target of targets) {
        if (target.systemCode !== code || !target.active || target.id == null) continue;
        const samples = probes.filter((probe) => probe.targetId === target.id).sort((first, second) => second.checkedAt.localeCompare(first.checkedAt));
        const [sample] = samples;
        if (sample) raise(signals, "speed", timing(!!sample.ok, sample.ms));
        // The alarm's own rule, so the light and the alarm never disagree.
        if (findStuck(target.id, samples.map(toDatabaseCheck), nowMs)) raise(signals, "speed", "critical");
      }
      const notes: SignalNotes = {};
      for (const { signal, status, note } of staff.get(code) ?? []) {
        raise(signals, signal, status);
        notes[signal] = [...(notes[signal] ?? []), note];
      }
      return { code, system: names.get(code) ?? code, receivedAt: latest?.receivedAt ?? null, signals, notes };
    })
    .sort((first, second) => first.system.localeCompare(second.system));
}

// One line for each signal that somebody does not watch, so it stays four lines at most.
export function sayUnwatched(systems: SystemSignals[]): string {
  const lines = GOLDEN_SIGNALS.flatMap((signal) => {
    const names = systems.filter((system) => system.signals[signal] === "not_watched").map((system) => system.system);
    return names.length ? [`- ${SIGNAL_NAMES[signal]}: ${names.join(", ")}`] : [];
  });
  return lines.length ? `Not watched yet:\n${lines.join("\n")}` : "";
}
