import { asc, eq, lt } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import { nowIso } from "../tickets";

const TIMEOUT_MS = 10_000;
const KEEP_DAYS = 7;

type Result = { ok: number; status: number | null; ms: number | null; version: string | null; error: string | null };

async function checkOne(url: string): Promise<Result> {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": "HouzsHub-HealthCheck/1.0 (https://support.houzscentury.com)", Accept: "application/json, text/html" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const ms = Date.now() - started;
    let version: string | null = null;
    let saysDown = false;
    if ((response.headers.get("content-type") ?? "").includes("json")) {
      const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (body && body.ok === false) saysDown = true;
      const reportedVersion = body?.sha ?? body?.version ?? body?.build;
      if (typeof reportedVersion === "string" && reportedVersion) version = /^[0-9a-f]{40}$/i.test(reportedVersion) ? reportedVersion.slice(0, 7) : reportedVersion.slice(0, 40);
    } else {
      await response.body?.cancel();
    }
    const ok = response.ok && !saysDown;
    return { ok: ok ? 1 : 0, status: response.status, ms, version, error: ok ? null : saysDown ? "Says it is not OK" : `Answered ${response.status}` };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: 0, status: null, ms: null, version: null, error: timedOut ? `No answer in ${TIMEOUT_MS / 1000}s` : "Could not connect" };
  }
}

export async function runHealthChecks(db: DB) {
  const healthTargets = schema.healthTargets;
  const targets = await db.select({ id: healthTargets.id, checkUrl: healthTargets.checkUrl }).from(healthTargets).where(eq(healthTargets.active, 1)).orderBy(asc(healthTargets.sort));
  const checkedAt = nowIso();
  const results = await Promise.all(targets.map(async (target) => ({ targetId: target.id, checkedAt, ...(await checkOne(target.checkUrl)) })));
  if (results.length) await db.insert(schema.healthChecks).values(results);
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400_000).toISOString();
  await db.delete(schema.healthChecks).where(lt(schema.healthChecks.checkedAt, cutoff));
  return results;
}
