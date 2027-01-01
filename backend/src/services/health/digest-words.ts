// The words of the morning summary. No database here, so the AI Connector's quick answer can share them.
import type { OptimizeEntry } from "./optimize.ts";
import { sayUnwatched, type SystemSignals } from "./signals.ts";

// Slower than this counts as Slow: the same line as the System health page (HealthPage.tsx SLOW_MS).
export const SLOW_MS = 2000;

export type DayEvent = { kind: "hub_fault" | "shared" | "stopped" | "restart"; words: string };

export type DayRow = {
  day: string;
  targetId: number;
  name: string;
  systemCode: string | null;
  systemName: string | null;
  checks: number;
  okCount: number;
  avgMs: number | null;
  maxMs: number | null;
  downMinutes: number;
  criticals: number;
  warnings: number;
  dbStuckMinutes?: number;
  events?: DayEvent[];
};

export type DaySystem = { system: string; downMinutes: number; slowestAvgMs: number | null; criticals: number; warnings: number; dbStuckMinutes: number; events: DayEvent[] };

// A system with several checked addresses shows its worst one: adding them up would count one outage twice.
export function summariseDaySystems(rows: DayRow[]): DaySystem[] {
  const bySystem = new Map<string, DaySystem>();
  for (const row of rows) {
    const key = row.systemCode ?? `target:${row.targetId}`;
    const summary = bySystem.get(key) ?? { system: row.systemName ?? row.name, downMinutes: 0, slowestAvgMs: null, criticals: 0, warnings: 0, dbStuckMinutes: 0, events: [] };
    summary.downMinutes = Math.max(summary.downMinutes, row.downMinutes);
    if (row.avgMs !== null) summary.slowestAvgMs = Math.max(summary.slowestAvgMs ?? 0, row.avgMs);
    summary.criticals = Math.max(summary.criticals, row.criticals);
    summary.warnings = Math.max(summary.warnings, row.warnings);
    summary.dbStuckMinutes = Math.max(summary.dbStuckMinutes, row.dbStuckMinutes ?? 0);
    for (const event of row.events ?? []) if (!summary.events.some((known) => known.words === event.words)) summary.events.push(event);
    bySystem.set(key, summary);
  }
  return [...bySystem.values()];
}

const countOf = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export function sayDaySystem({ system, downMinutes, slowestAvgMs, criticals, warnings, dbStuckMinutes, events }: DaySystem): string {
  const facts = [
    downMinutes ? `down about ${downMinutes} min` : "no downtime",
    ...(dbStuckMinutes ? [`database connection stuck about ${dbStuckMinutes} min`] : []),
    slowestAvgMs === null ? "never answered" : `slowest average ${slowestAvgMs} ms${slowestAvgMs > SLOW_MS ? " (slow)" : ""}`,
    criticals ? countOf(criticals, "serious problem") : "no serious problems",
    ...(warnings ? [countOf(warnings, "warning")] : []),
    ...events.map((event) => event.words),
  ];
  return `${system}: ${facts.join(", ")}`;
}

const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });

const sinceFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// A longer list is not read in a morning email; the rest is on the page.
const OPTIMIZE_SHOWN = 5;

function sayOptimizing(entries: OptimizeEntry[]): string {
  const active = entries.filter((entry) => !entry.quietSince);
  const quietCount = entries.length - active.length;
  const more = active.length - OPTIMIZE_SHOWN;
  const lines = active.slice(0, OPTIMIZE_SHOWN).map((entry) => `- ${entry.system}: ${entry.line}`);
  const quiet = quietCount ? `${countOf(quietCount, "earlier problem")} quiet since a day or more: see the System health page.` : "";
  if (!active.length) return quiet;
  return [`Needs optimizing this week:`, ...lines, ...(more > 0 ? [`And ${more} more on the System health page.`] : []), ...(quiet ? [quiet] : [])].join("\n");
}

type Digest = { day: string; rows: DayRow[]; openProblems: { system: string; what: string }[]; openWarnings?: { system: string; what: string; since: string }[]; unchecked: string[]; optimizing?: OptimizeEntry[]; coverage?: SystemSignals[] };

export function buildDigest({ day, rows, openProblems, openWarnings = [], unchecked, optimizing = [], coverage = [] }: Digest) {
  const systems = summariseDaySystems(rows);
  const troubled = systems.filter((summary) => summary.downMinutes || summary.dbStuckMinutes || summary.events.some((event) => event.kind === "stopped") || summary.criticals || (summary.slowestAvgMs ?? 0) > SLOW_MS);
  const isAllFine = systems.length > 0 && !troubled.length && !openProblems.length && !unchecked.length;
  const needs = openProblems.map((problem) => `${problem.system}: ${problem.what}`);

  const headline: string[] = [];
  if (needs.length) headline.push(`Needs a person today: ${needs.join("; ")}.`);
  if (!systems.length) headline.push("There are no health results for yesterday, so we cannot say if the systems were fine.");
  else if (isAllFine) headline.push("All systems were fine yesterday.");
  else {
    if (!needs.length) headline.push("Nothing is reported broken right now.");
    if (troubled.length) headline.push(`Trouble yesterday: ${troubled.map(sayDaySystem).join("; ")}.`);
  }
  if (systems.length && unchecked.length) headline.push(`Not checked yesterday: ${unchecked.join(", ")}.`);

  const date = dayFormat.format(new Date(`${day}T00:00:00Z`));
  const subject = `System health, ${date}: ${needs.length ? "needs a person today" : !systems.length ? "no results" : isAllFine ? (openWarnings.length ? `no problems, ${countOf(openWarnings.length, "warning")}` : "all fine") : "had trouble"}`;
  const unwatched = sayUnwatched(coverage);
  const warnings = openWarnings.length ? `Warnings:\n${openWarnings.map((warning) => `- ${warning.system}: ${warning.what} (since ${sinceFormat.format(new Date(warning.since))})`).join("\n")}` : "";
  const sections = [
    headline.join("\n"),
    ...(warnings ? [warnings] : []),
    ...(systems.length ? [`Each system on ${date}:\n${systems.map((summary) => `- ${sayDaySystem(summary)}`).join("\n")}`] : []),
    ...(optimizing.length ? [sayOptimizing(optimizing)] : []),
    ...(unwatched ? [unwatched] : []),
  ];
  const notice = [...headline, ...(warnings ? [warnings] : []), ...(optimizing.length ? [sayOptimizing(optimizing)] : []), ...(unwatched ? [unwatched] : [])].join(" ");
  return { subject, notice: `Daily system health: ${notice}`, text: sections.join("\n\n") };
}
