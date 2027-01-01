// AI use and database traffic cost money by the amount, and a fault in one screen once multiplied both for weeks before
// the bill showed it. The hub compares every finished day with the days before it and says so the next morning.
import { and, between, eq, gte } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import type { HealthReport } from "../../db/schema";
import type { Env } from "../../types";

type HealthCheckEntry = HealthReport["checks"][number];
type DayAmount = { day: string; source: string; amount: number };
type Jump = { source: string; day: string; amount: number; usual: number };

const DAY_MS = 86_400_000;
const COMPARED_DAYS = 14;
// A bill can settle a day late, so the day before yesterday is judged too.
const JUDGED_DAYS = 2;
const JUMP_TIMES = 2;
// Below these a doubling is small change.
const AI_MIN_USD = 5;
const EGRESS_MIN_GB = 10;
const AI_MONTH_MIN_USD = 20;
const AI_MONTH_TIMES = 1.5;
// A system that started later than this in last month has no full month to compare with.
const FULL_MONTH_FROM_DAY = 7;
const FORECAST_FROM_DAYS = 5;
// Included in the Supabase Pro plan per organisation and month, the same again for cached traffic.
const INCLUDED_GB = 250;
const USD_PER_EXTRA_GB = 0.09;
const USD_PER_EXTRA_CACHED_GB = 0.03;
const BYTES_PER_GB = 1_000_000_000;
// The usage API gives one figure per day up to 31 days.
const EGRESS_DAYS_BACK = 30;
const REQUEST_TIMEOUT_MS = 20_000;

const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (day: string, days: number) => toDay(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS);
const sayDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const sumAmounts = (rows: DayAmount[]) => rows.reduce((total, row) => total + row.amount, 0);
const listSources = (rows: DayAmount[]) => [...new Set(rows.map((row) => row.source))].sort();

// "Usual" is a busy day of the two weeks before, so a quiet weekend does not make every Monday look like a jump.
export function findJumps(rows: DayAmount[], today: string, smallest: number): Jump[] {
  return listSources(rows).flatMap((source) => {
    const amounts = new Map(rows.filter((row) => row.source === source).map((row) => [row.day, row.amount]));
    const firstDay = [...amounts.keys()].sort()[0]!;
    for (let back = 1; back <= JUDGED_DAYS; back += 1) {
      const day = addDays(today, -back);
      const amount = amounts.get(day) ?? 0;
      const earlierDays = Array.from({ length: COMPARED_DAYS }, (_, index) => addDays(day, -index - 1)).filter((earlierDay) => earlierDay >= firstDay);
      const earlier = earlierDays.map((earlierDay) => amounts.get(earlierDay) ?? 0).sort((first, second) => first - second);
      const usual = earlier[Math.floor((earlier.length - 1) * 0.75)] ?? 0;
      if (earlier.length >= JUDGED_DAYS && amount >= smallest && amount > usual * JUMP_TIMES) return [{ source, day, amount, usual }];
    }
    return [];
  });
}

// The month so far carried on to its last day; null while there are too few days to say.
export function forecastMonth(rows: DayAmount[], today: string): number | null {
  const finishedDays = Number(today.slice(8)) - 1;
  if (finishedDays < FORECAST_FROM_DAYS) return null;
  const daysInMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();
  const soFar = sumAmounts(rows.filter((row) => row.day.startsWith(today.slice(0, 7)) && row.day < today));
  return (soFar / finishedDays) * daysInMonth;
}

const sayUsd = (usd: number) => `US$${usd.toFixed(2)}`;
const sayGb = (gb: number) => `${gb.toFixed(1)} GB`;
const sayJumps = (jumps: Jump[], sayAmount: (amount: number) => string) =>
  jumps.map((jump) => `${jump.source} used ${sayAmount(jump.amount)} on ${sayDay(jump.day)}, a busy day is ${sayAmount(jump.usual)}`).join("; ");

export function describeAiCost(rows: DayAmount[], today: string): HealthCheckEntry {
  const base = { key: "money_ai_cost", label: "AI cost per day" };
  const finished = rows.filter((row) => row.day < today);
  if (!finished.length) return { ...base, value: "-", status: "off", summary: "No AI costs have been read yet." };
  const jumps = findJumps(finished, today, AI_MIN_USD);
  const lastMonth = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
  const risingMonths = listSources(finished).flatMap((source) => {
    const own = finished.filter((row) => row.source === source);
    const forecast = forecastMonth(own, today);
    const before = sumAmounts(own.filter((row) => row.day.startsWith(lastMonth)));
    const hasFullMonth = own.some((row) => row.day <= `${lastMonth}-${String(FULL_MONTH_FROM_DAY).padStart(2, "0")}`);
    return forecast !== null && hasFullMonth && forecast >= AI_MONTH_MIN_USD && forecast > before * AI_MONTH_TIMES
      ? [`${source} is on the way to ${sayUsd(forecast)} this month, last month was ${sayUsd(before)}`]
      : [];
  });
  const yesterday = addDays(today, -1);
  const value = sayUsd(sumAmounts(finished.filter((row) => row.day === yesterday)));
  const findings = [jumps.length ? sayJumps(jumps, sayUsd) : "", ...risingMonths].filter(Boolean);
  if (findings.length) return { ...base, value, status: "warning", summary: `${findings.join("; ")}. Look at what changed in that system.` };
  return { ...base, value, status: "ok", summary: `All systems together on ${sayDay(yesterday)}. No system is far above its usual day.` };
}

type EgressDay = typeof schema.egressDays.$inferSelect;

export function describeEgress(rows: EgressDay[], today: string): HealthCheckEntry[] {
  const jumpBase = { key: "money_egress", label: "Database traffic per day" };
  const monthBase = { key: "egress_month", label: "Database traffic this month" };
  const finished = rows.filter((row) => row.day < today);
  if (!finished.length) return [{ ...jumpBase, value: "-", status: "off", summary: "Not read yet: the hub needs a read-only Supabase token (SUPABASE_USAGE_TOKEN)." }];
  const yesterday = addDays(today, -1);
  const uncached = finished.map((row) => ({ day: row.day, source: row.organization, amount: row.uncachedBytes / BYTES_PER_GB }));
  const cached = finished.map((row) => ({ day: row.day, source: row.organization, amount: row.cachedBytes / BYTES_PER_GB }));
  const both = uncached.map((row, index) => ({ ...row, amount: row.amount + cached[index]!.amount }));
  const jumps = findJumps(both, today, EGRESS_MIN_GB);
  const jumpCheck: HealthCheckEntry = {
    ...jumpBase,
    value: sayGb(sumAmounts(both.filter((row) => row.day === yesterday))),
    status: jumps.length ? "warning" : "ok",
    summary: jumps.length ? `${sayJumps(jumps, sayGb)}. Look at what changed in that system.` : `All Supabase organisations together on ${sayDay(yesterday)}. None is far above its usual day.`,
  };
  const forecasts = listSources(uncached).map((source) => {
    const forecast = forecastMonth(uncached.filter((row) => row.source === source), today);
    const cachedForecast = forecastMonth(cached.filter((row) => row.source === source), today);
    const extraUsd = Math.max(0, (forecast ?? 0) - INCLUDED_GB) * USD_PER_EXTRA_GB + Math.max(0, (cachedForecast ?? 0) - INCLUDED_GB) * USD_PER_EXTRA_CACHED_GB;
    return { source, forecast, total: (forecast ?? 0) + (cachedForecast ?? 0), extraUsd };
  });
  if (forecasts.every((entry) => entry.forecast === null)) return [jumpCheck, { ...monthBase, value: "-", status: "ok", summary: `Told from day ${FORECAST_FROM_DAYS + 1} of the month.` }];
  const over = forecasts.filter((entry) => entry.extraUsd > 0);
  return [
    jumpCheck,
    {
      ...monthBase,
      value: sayGb(Math.max(...forecasts.map((entry) => entry.total))),
      status: over.length ? "warning" : "ok",
      summary: over.length
        ? `${over.map((entry) => `${entry.source} is on the way to ${sayGb(entry.total)}, about ${sayUsd(entry.extraUsd)} extra`).join("; ")}. ${INCLUDED_GB} GB a month is included.`
        : `Every organisation stays within the ${INCLUDED_GB} GB included a month at this pace.`,
    },
  ];
}

export async function readCostChecks(db: DB, nowMs: number): Promise<HealthCheckEntry[]> {
  const today = toDay(nowMs);
  const { usageCosts, vendorWorkspaces, egressDays } = schema;
  const readAiCost = async () => {
    const rows = await db
      .select({ day: usageCosts.day, source: vendorWorkspaces.name, workspaceId: usageCosts.workspaceId, usd: usageCosts.usd })
      .from(usageCosts)
      .leftJoin(vendorWorkspaces, and(eq(vendorWorkspaces.vendor, usageCosts.vendor), eq(vendorWorkspaces.workspaceId, usageCosts.workspaceId)))
      .where(gte(usageCosts.day, `${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`));
    return describeAiCost(rows.map((row) => ({ day: row.day, source: row.source ?? row.workspaceId, amount: Number(row.usd) })), today);
  };
  const readEgress = async () => describeEgress(await db.select().from(egressDays).where(gte(egressDays.day, addDays(today, -EGRESS_DAYS_BACK))), today);
  const unread = (key: string, label: string): HealthCheckEntry => ({ key, label, value: "-", status: "warning", summary: "Could not be read." });
  const [aiCost, egress] = await Promise.all([
    readAiCost().catch(() => unread("money_ai_cost", "AI cost per day")),
    readEgress().catch(() => [unread("money_egress", "Database traffic per day")]),
  ]);
  return [aiCost, ...egress];
}

type UsageBucket = { start_at: string; end_at: string; quantity: number; variants?: { variant: string; quantity: number }[] };

async function askSupabase(env: Env, path: string): Promise<unknown> {
  const response = await fetch((env.SUPABASE_API_BASE_URL || "https://api.supabase.com") + path, {
    headers: { Authorization: `Bearer ${env.SUPABASE_USAGE_TOKEN}`, "User-Agent": "HouzsITHub/1.0" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Supabase ${path.split("?")[0]}: HTTP ${response.status}`);
  return response.json();
}

export function readBuckets(body: unknown, organization: string): EgressDay[] {
  const buckets = (body as { data?: { attributes?: { buckets?: UsageBucket[] } } } | null)?.data?.attributes?.buckets;
  if (!Array.isArray(buckets)) throw new Error("Supabase usage: the answer has no days in it");
  const days = new Map<string, EgressDay>();
  for (const bucket of buckets) {
    if (!(Date.parse(bucket.end_at) - Date.parse(bucket.start_at) <= DAY_MS) || !Number.isFinite(bucket.quantity)) throw new Error("Supabase usage: a figure is not for one day");
    const day = toDay(Date.parse(bucket.start_at));
    const egressDay = days.get(day) ?? { day, organization, uncachedBytes: 0, cachedBytes: 0 };
    const cachedBytes = bucket.variants?.find((entry) => entry.variant === "cached")?.quantity ?? 0;
    egressDay.cachedBytes += Math.round(cachedBytes);
    egressDay.uncachedBytes += Math.round(bucket.quantity - cachedBytes);
    days.set(day, egressDay);
  }
  return [...days.values()];
}

// Every organisation the token may see, so a new one is watched without a change here.
export async function syncEgress(env: Env, db: DB, nowMs = Date.now()): Promise<void> {
  if (!env.SUPABASE_USAGE_TOKEN) return;
  const organizations = (await askSupabase(env, "/v1/organizations")) as { id: string; slug?: string; name: string }[];
  if (!Array.isArray(organizations) || !organizations.length) throw new Error("Supabase: the token sees no organisation");
  const today = toDay(nowMs);
  const firstDay = addDays(today, -EGRESS_DAYS_BACK);
  const period = `start_at=${encodeURIComponent(`${firstDay}T00:00:00Z`)}&end_at=${encodeURIComponent(`${today}T00:00:00Z`)}`;
  const answers = await Promise.all(
    organizations.map(async (organization) => readBuckets(await askSupabase(env, `/v2/organizations/${encodeURIComponent(organization.slug ?? organization.id)}/usage/meters/egress?${period}`), organization.name)),
  );
  const rows = answers.flat();
  const { egressDays } = schema;
  await db.transaction(async (tx) => {
    await tx.delete(egressDays).where(between(egressDays.day, firstDay, today));
    if (rows.length) await tx.insert(egressDays).values(rows);
  });
}
