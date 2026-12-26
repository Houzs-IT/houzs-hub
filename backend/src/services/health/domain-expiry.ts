// When a company domain runs out every system on it goes dark at once, so IT hears weeks ahead.
import { and, eq, lt } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import type { HealthReport } from "../../db/schema";
import { mytNow } from "../mcp/proactive";

const LOOKUP_TIMEOUT_MS = 10_000;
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

export async function lookUpExpiry(domain: string): Promise<Lookup> {
  try {
    const response = await fetch(`https://rdap.org/domain/${encodeURIComponent(domain)}`, {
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

export async function checkDomainExpiry(db: DB, nowMs = Date.now()) {
  const domainExpiry = schema.domainExpiry;
  const [apexes, previousRows] = await Promise.all([readApexes(db), db.select().from(domainExpiry)]);
  const rows = await Promise.all(apexes.map(async (domain) => nextRow(domain, previousRows.find((row) => row.domain === domain), await lookUpExpiry(domain), nowMs)));
  for (const row of rows) await db.insert(domainExpiry).values(row).onConflictDoUpdate({ target: domainExpiry.domain, set: row });
}

// The hub files its own report every 5 minutes, as other systems do: the health page draws it and the alerts read it.
export async function sendHubReport(db: DB, nowMs = Date.now()) {
  const [apexes, rows] = await Promise.all([readApexes(db), db.select().from(schema.domainExpiry)]);
  const domains = apexes.map((domain) => rows.find((row) => row.domain === domain) ?? { domain, expiresAt: null, outcome: null, failedDays: 0 });
  const check = describeDomains(domains, nowMs);
  const receivedAt = new Date(nowMs).toISOString();
  const report: HealthReport = { ok: check.status !== "critical", time: receivedAt, published_at: null, db: null, storage: null, counts: {}, checks: [check], problems: [] };
  const healthReports = schema.healthReports;
  await db.insert(healthReports).values({ systemCode: HUB_SYSTEM_CODE, receivedAt, ok: report.ok ? 1 : 0, report });
  const cutoff = new Date(nowMs - KEEP_REPORT_DAYS * 86_400_000).toISOString();
  await db.delete(healthReports).where(and(eq(healthReports.systemCode, HUB_SYSTEM_CODE), lt(healthReports.receivedAt, cutoff)));
}
