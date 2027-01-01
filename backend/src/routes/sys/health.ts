import { and, eq, lt } from "drizzle-orm";
import { Hono } from "hono";
import { getDb, schema } from "../../db/client";
import type { HealthReport, HealthStatus } from "../../db/schema";
import { systemForKey } from "../../middleware/system-auth";
import { nowIso } from "../../services/tickets";
import type { Env } from "../../types";

// No person is involved, so no X-Reporter-Id; the report is cut to the shape the health page draws.
const sysHealth = new Hono<{ Bindings: Env }>();

const MAX_BYTES = 64 * 1024;
const KEEP_DAYS = 7;
const DETAIL_CHARS = 2000;
const STATUSES: HealthStatus[] = ["ok", "warning", "critical", "off"];

const str = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : value == null ? "" : String(value).slice(0, max));
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null);
const asRecord = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

function clean(raw: Record<string, unknown>): HealthReport {
  const db = asRecord(raw.db);
  // The Conts and Hookka call file storage "r2"; either name is accepted.
  const storageReport = asRecord(raw.storage) ?? asRecord(raw.r2);
  const counts: Record<string, number | string | null> = {};
  for (const [countKey, countValue] of Object.entries(asRecord(raw.counts) ?? {}).slice(0, 40)) {
    counts[str(countKey, 60)] = typeof countValue === "number" && Number.isFinite(countValue) ? countValue : countValue == null ? null : str(countValue, 80);
  }
  const checks = (Array.isArray(raw.checks) ? raw.checks : []).slice(0, 40).flatMap((x) => {
    const rawCheck = asRecord(x);
    if (!rawCheck) return [];
    const status = STATUSES.includes(rawCheck.status as HealthStatus) ? (rawCheck.status as HealthStatus) : "warning";
    const detail = str(rawCheck.detail, DETAIL_CHARS);
    return [{ key: str(rawCheck.key, 60), label: str(rawCheck.label, 80), value: str(rawCheck.value, 40), status, summary: str(rawCheck.summary, 200), ...(detail ? { detail } : {}) }];
  });
  const problems = (Array.isArray(raw.problems) ? raw.problems : []).slice(0, 30).flatMap((x) => {
    const problem = asRecord(x);
    return problem ? [{ at: str(problem.at, 40), what: str(problem.what, 200), where: problem.where ? str(problem.where, 120) : null, error: problem.error ? str(problem.error, 300) : null }] : [];
  });
  return {
    ok: raw.ok === true,
    time: typeof raw.time === "string" ? raw.time.slice(0, 40) : null,
    published_at: typeof raw.published_at === "string" && !Number.isNaN(Date.parse(raw.published_at)) ? raw.published_at.slice(0, 40) : null,
    db: db ? { ok: db.ok === true, latency_ms: num(db.latency_ms), ...(db.error ? { error: str(db.error, 200) } : {}) } : null,
    storage: storageReport ? { bound: storageReport.bound !== false, ok: storageReport.ok === true, latency_ms: num(storageReport.latency_ms) } : null,
    counts,
    checks,
    problems,
  };
}

sysHealth.post("/", async (c) => {
  const system = await systemForKey(c);
  if (system instanceof Response) return system;
  const text = await c.req.text();
  if (text.length > MAX_BYTES) return c.json({ error: "Report too large (64 KB at most)" }, 413);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return c.json({ error: "Report must be JSON" }, 400);
  }
  if (!asRecord(raw)) return c.json({ error: "Report must be a JSON object" }, 400);

  const report = clean(raw as Record<string, unknown>);
  const db = getDb(c.env);
  await db.insert(schema.healthReports).values({ systemCode: system.code, receivedAt: nowIso(), ok: report.ok ? 1 : 0, report });
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400_000).toISOString();
  await db.delete(schema.healthReports).where(and(eq(schema.healthReports.systemCode, system.code), lt(schema.healthReports.receivedAt, cutoff)));
  return c.json({ ok: true }, 201);
});

export default sysHealth;
