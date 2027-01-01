// When a company domain runs out every system on it goes dark at once, so IT hears weeks ahead.
import { and, eq, lt, sql } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import type { HealthReport } from "../../db/schema";
import { readCostChecks } from "./cost-watch";
import { readBackupChecks } from "./backup-age";
import { readJobCheck } from "./job-failures";

type HealthCheckEntry = HealthReport["checks"][number];
import { mytNow } from "../mcp/proactive";

const LOOKUP_TIMEOUT_MS = 10_000;
const REGISTRIES: Record<string, string> = { com: "https://rdap.verisign.com/com/v1", net: "https://rdap.verisign.com/net/v1" };
const WARNING_DAYS = 30;
const CRITICAL_DAYS = 14;
const FAILED_DAYS_ALARM = 3;
const KEEP_REPORT_DAYS = 7;
// The hub's own code in the systems table.
const HUB_SYSTEM_CODE = "IT";
// Cloudflare renews these, not us.
const NOT_OURS = ["workers.dev", "pages.dev", "localhost"];
// Under a country ending these are not a company's own name: example.com.my is one domain, not "com.my".
const SHARED_SECOND_LEVELS = ["com", "net", "org", "edu", "gov", "co", "ac"];

type Row = typeof schema.domainExpiry.$inferSelect;
export type Lookup = { outcome: "ok"; expiresAt: string } | { outcome: "hidden" } | { outcome: "failed" };
export type DomainState = { domain: string; expiresAt: string | null; outcome: Row["outcome"] | null; failedDays: number };

export function findApex(url: string): string | null {
  const host = URL.canParse(url) ? new URL(url).hostname.toLowerCase().replace(/\.$/, "") : "";
  if (!host.includes(".") || host.startsWith("[") || /^[\d.]+$/.test(host)) return null;
  if (NOT_OURS.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) return null;
  const labels = host.split(".");
  const isShared = labels.at(-1)!.length === 2 && SHARED_SECOND_LEVELS.includes(labels.at(-2)!);
  return labels.slice(isShared ? -3 : -2).join(".");
}

// The registry's answer is untrusted: only the expiration date is taken from it.
export function parseExpiry(body: unknown): string | null {
  const events = (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) return null;
  for (const event of events as ({ eventAction?: unknown; eventDate?: unknown } | null)[]) {
    if (event?.eventAction !== "expiration" || typeof event.eventDate !== "string") continue;
    const expiresMs = Date.parse(event.eventDate);
    if (!Number.isNaN(expiresMs)) return new Date(expiresMs).toISOString();
  }
  return null;
}

// The registry itself first: rdap.org only forwards to it, and the hub's look-ups there failed for days (December 2026).
export async function lookUpExpiry(domain: string): Promise<Lookup> {
  const registry = REGISTRIES[domain.split(".").at(-1)!];
  const direct = registry ? await askRegistry(`${registry}/domain/${encodeURIComponent(domain)}`) : null;
  return direct && direct.outcome !== "failed" ? direct : askRegistry(`https://rdap.org/domain/${encodeURIComponent(domain)}`);
}

async function askRegistry(url: string): Promise<Lookup> {
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/rdap+json" },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    // rdap.org answers 404 for endings with no lookup service at all (.my on 2026-12-26): not a fault to raise.
    if (response.status === 404) return { outcome: "hidden" };
    if (!response.ok) return { outcome: "failed" };
    const body: unknown = await response.json();
    if (!body || typeof body !== "object") return { outcome: "failed" };
    const expiresAt = parseExpiry(body);
    return expiresAt ? { outcome: "ok", expiresAt } : { outcome: "hidden" };
  } catch {
    return { outcome: "failed" };
  }
}

export function nextRow(domain: string, previous: Row | undefined, lookup: Lookup, nowMs: number): Row {
  const isSameDay = previous !== undefined && mytNow(Date.parse(previous.checkedAt)).day === mytNow(nowMs).day;
  const streak = previous?.outcome === "failed" ? previous.failedDays : 0;
  return {
    domain,
    expiresAt: lookup.outcome === "ok" ? lookup.expiresAt : (previous?.expiresAt ?? null),
    outcome: lookup.outcome,
    failedDays: lookup.outcome !== "failed" ? 0 : isSameDay && streak ? streak : streak + 1,
    checkedAt: new Date(nowMs).toISOString(),
  };
}

const dateFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "long", year: "numeric" });
const countDays = (days: number) => `${days} day${days === 1 ? "" : "s"}`;
const sayLeft = (days: number) => (days < 0 ? "has run out" : `${countDays(days)} left`);

export function describeDomains(domains: DomainState[], nowMs: number): HealthReport["checks"][number] {
  const dated = domains
    .flatMap(({ domain, expiresAt }) => (expiresAt ? [{ domain, expiresAt, days: Math.floor((Date.parse(expiresAt) - nowMs) / 86_400_000) }] : []))
    .sort((first, second) => first.days - second.days);
  const nearest = dated[0];
  const stuck = domains.filter((state) => state.failedDays >= FAILED_DAYS_ALARM).map((state) => state.domain);
  const isDue = nearest !== undefined && nearest.days < WARNING_DAYS;
  const status = stuck.length || (nearest && nearest.days < CRITICAL_DAYS) ? "critical" : isDue ? "warning" : nearest ? "ok" : "off";

  const sentences: string[] = [];
  if (isDue) {
    const when = dateFormat.format(new Date(nearest.expiresAt));
    const fact = nearest.days < 0 ? `${nearest.domain} ran out on ${when}` : `${nearest.domain} runs out in ${countDays(nearest.days)} (${when})`;
    sentences.push(`${fact}. Renew it now, or every system on it stops opening.`);
  }
  if (stuck.length) sentences.push(`Could not look up ${stuck.join(", ")} for ${FAILED_DAYS_ALARM} days or more. Check the renewal date by hand.`);
  if (nearest && !isDue) sentences.push(`Next to renew: ${nearest.domain}, ${countDays(nearest.days)} left (${dateFormat.format(new Date(nearest.expiresAt))}).`);
  if (!sentences.length) {
    if (!domains.length) sentences.push("There are no company domain names to watch.");
    else if (domains.every((state) => !state.outcome)) sentences.push("Not looked up yet. This runs once a day.");
    else sentences.push("No renewal date could be read. Check them with the company the names were bought from.");
  }

  const lines = domains.map((state) => {
    const known = dated.find((entry) => entry.domain === state.domain);
    const note =
      state.outcome === "failed" ? "the last look-up failed" : state.outcome === "hidden" ? "the date cannot be read, check it by hand" : state.outcome ? "" : "not looked up yet";
    return `${state.domain}: ${[known ? sayLeft(known.days) : "", note].filter(Boolean).join(", ")}`;
  });

  let value = "-";
  if (nearest && (isDue || !stuck.length)) value = nearest.days < 0 ? "Run out" : countDays(nearest.days);
  else if (stuck.length) value = "Cannot check";
  else if (domains.length) value = "Cannot read";
  return { key: "domains", label: "Domain names", value, status, summary: sentences.join(" "), ...(lines.length ? { detail: `${lines.join("; ")}.` } : {}) };
}

async function readApexes(db: DB): Promise<string[]> {
  const targets = await db.select({ checkUrl: schema.healthTargets.checkUrl }).from(schema.healthTargets).where(eq(schema.healthTargets.active, 1));
  return [...new Set(targets.flatMap((target) => findApex(target.checkUrl) ?? []))].sort();
}

// onlyFailed: ask again only for the names whose last look-up failed, so a red light does not stand until the next day.
export async function checkDomainExpiry(db: DB, nowMs = Date.now(), onlyFailed = false) {
  const domainExpiry = schema.domainExpiry;
  const [everyApex, previousRows] = await Promise.all([readApexes(db), db.select().from(domainExpiry)]);
  const apexes = onlyFailed ? everyApex.filter((domain) => previousRows.some((row) => row.domain === domain && row.outcome === "failed")) : everyApex;
  const rows = await Promise.all(apexes.map(async (domain) => nextRow(domain, previousRows.find((row) => row.domain === domain), await lookUpExpiry(domain), nowMs)));
  for (const row of rows) await db.insert(domainExpiry).values(row).onConflictDoUpdate({ target: domainExpiry.domain, set: row });
}

// Measured, never guessed; when a read fails the check says so instead of the report not going.
async function hubOwnChecks(db: DB, nowMs: number): Promise<{ db: HealthReport["db"]; checks: HealthCheckEntry[] }> {
  const started = Date.now();
  const dbSample: HealthReport["db"] = await db
    .execute(sql`SELECT now()`)
    .then(() => ({ ok: true, latency_ms: Date.now() - started }))
    .catch((error: unknown) => ({ ok: false, latency_ms: null, error: error instanceof Error ? error.message : String(error) }));
  const checks: HealthCheckEntry[] = [];
  await db
    .execute(sql`SELECT pg_database_size(current_database())::bigint AS bytes`)
    .then((result) => {
      const bytes = Number((result[0] as { bytes: string | number }).bytes);
      const gb = bytes / 1024 ** 3;
      checks.push({ key: "db_size", label: "Database size", value: `${gb.toFixed(1)} GB`, status: gb >= 6 ? "warning" : "ok", summary: "Size of the whole hub database today" });
    })
    .catch(() => checks.push({ key: "db_size", label: "Database size", value: "-", status: "warning", summary: "Could not be measured." }));
  const since = new Date(nowMs - 86_400_000).toISOString();
  await Promise.all([
    db.execute(sql`SELECT count(*)::int AS n FROM health_checks WHERE checked_at >= ${since}`),
    db.execute(
      sql`SELECT count(*)::int AS n FROM health_targets t WHERE t.active = 1
          AND (SELECT (c.ok = 0) FROM health_checks c WHERE c.target_id = t.id ORDER BY c.checked_at DESC LIMIT 1)`,
    ),
  ])
    .then(([ran, failing]) => {
      const ranCount = Number((ran[0] as { n: number }).n);
      const failingCount = Number((failing[0] as { n: number }).n);
      checks.push({
        key: "probes",
        label: "Checks run (24 h)",
        value: String(ranCount),
        status: ranCount === 0 ? "critical" : "ok",
        summary: ranCount === 0 ? "No system was checked in 24 hours - the checker itself is not running." : `${ranCount} checks of the systems' addresses in 24 hours`,
      });
      checks.push({
        key: "probe_failures",
        label: "Addresses failing now",
        value: String(failingCount),
        status: failingCount > 0 ? "warning" : "ok",
        summary: failingCount > 0 ? `${failingCount} checked address(es) failed their latest check` : "Every checked address answered its latest check",
      });
    })
    .catch(() => checks.push({ key: "probes", label: "Checks run (24 h)", value: "-", status: "warning", summary: "Could not be measured." }));
  return { db: dbSample, checks };
}

// The hub files its own report every 5 minutes, as other systems do: the health page draws it and the alerts read it.
export async function sendHubReport(db: DB, nowMs = Date.now()) {
  const [apexes, rows, own, jobs, costs, backups] = await Promise.all([
    readApexes(db),
    db.select().from(schema.domainExpiry),
    hubOwnChecks(db, nowMs),
    readJobCheck(db),
    readCostChecks(db, nowMs),
    readBackupChecks(db, nowMs),
  ]);
  const domains = apexes.map((domain) => rows.find((row) => row.domain === domain) ?? { domain, expiresAt: null, outcome: null, failedDays: 0 });
  const check = describeDomains(domains, nowMs);
  const receivedAt = new Date(nowMs).toISOString();
  const allChecks = [check, jobs, ...own.checks, ...costs, ...backups];
  const report: HealthReport = { ok: allChecks.every((entry) => entry.status !== "critical"), time: receivedAt, published_at: null, db: own.db, storage: null, counts: {}, checks: allChecks, problems: [] };
  const healthReports = schema.healthReports;
  await db.insert(healthReports).values({ systemCode: HUB_SYSTEM_CODE, receivedAt, ok: report.ok ? 1 : 0, report });
  const cutoff = new Date(nowMs - KEEP_REPORT_DAYS * 86_400_000).toISOString();
  await db.delete(healthReports).where(and(eq(healthReports.systemCode, HUB_SYSTEM_CODE), lt(healthReports.receivedAt, cutoff)));
}
