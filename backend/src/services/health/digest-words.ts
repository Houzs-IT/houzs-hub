// The words of the morning summary. No database here, so the AI Connector's quick answer can share them.

// Slower than this counts as Slow: the same line as the System health page (HealthPage.tsx SLOW_MS).
export const SLOW_MS = 2000;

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
};

export type DaySystem = { system: string; downMinutes: number; slowestAvgMs: number | null; criticals: number; warnings: number };

// A system with several checked addresses shows its worst one: adding them up would count one outage twice.
export function summariseDaySystems(rows: DayRow[]): DaySystem[] {
  const bySystem = new Map<string, DaySystem>();
  for (const row of rows) {
    const key = row.systemCode ?? `target:${row.targetId}`;
    const summary = bySystem.get(key) ?? { system: row.systemName ?? row.name, downMinutes: 0, slowestAvgMs: null, criticals: 0, warnings: 0 };
    summary.downMinutes = Math.max(summary.downMinutes, row.downMinutes);
    if (row.avgMs !== null) summary.slowestAvgMs = Math.max(summary.slowestAvgMs ?? 0, row.avgMs);
    summary.criticals = Math.max(summary.criticals, row.criticals);
    summary.warnings = Math.max(summary.warnings, row.warnings);
    bySystem.set(key, summary);
  }
  return [...bySystem.values()];
}

const countOf = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export function sayDaySystem({ system, downMinutes, slowestAvgMs, criticals, warnings }: DaySystem): string {
  const facts = [
    downMinutes ? `down about ${downMinutes} min` : "no downtime",
    slowestAvgMs === null ? "never answered" : `slowest average ${slowestAvgMs} ms${slowestAvgMs > SLOW_MS ? " (slow)" : ""}`,
    criticals ? countOf(criticals, "serious problem") : "no serious problems",
    ...(warnings ? [countOf(warnings, "warning")] : []),
  ];
  return `${system}: ${facts.join(", ")}`;
}

const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });

type Digest = { day: string; rows: DayRow[]; openProblems: { system: string; what: string }[]; unchecked: string[] };

export function buildDigest({ day, rows, openProblems, unchecked }: Digest) {
  const systems = summariseDaySystems(rows);
  const troubled = systems.filter((summary) => summary.downMinutes || summary.criticals || (summary.slowestAvgMs ?? 0) > SLOW_MS);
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
  const subject = `System health, ${date}: ${needs.length ? "needs a person today" : !systems.length ? "no results" : isAllFine ? "all fine" : "had trouble"}`;
  const sections = [
    headline.join("\n"),
    ...(systems.length ? [`Each system on ${date}:\n${systems.map((summary) => `- ${sayDaySystem(summary)}`).join("\n")}`] : []),
  ];
  return { subject, notice: `Daily system health: ${headline.join(" ")}`, text: sections.join("\n\n") };
}
