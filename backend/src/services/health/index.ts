import { asc, eq, lt, sql } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import type { Env } from "../../types";
import { nowIso } from "../tickets";
import { askFromAsia } from "./ask-from-asia";

const TIMEOUT_MS = 10_000;
const KEEP_DAYS = 7;
const SNIPPET_CHARS = 180;
// An error page can be large and only its start is kept.
const ERROR_BODY_BYTES = 16_384;

export type Result = { ok: number; status: number | null; ms: number | null; version: string | null; error: string | null };

async function readBodyStart(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let readBytes = 0;
  try {
    while (readBytes < ERROR_BODY_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      readBytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
  } catch {
    // A body that breaks off must not replace the status the system did answer with.
  }
  return text;
}

function describeFailure(summary: string, body: string): string {
  const snippet = body
    .replace(/<(script|style)\b[\s\S]*?(<\/\1>|$)/gi, " ")
    .replace(/<[^>]*(>|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SNIPPET_CHARS);
  return snippet ? `${summary}: ${snippet}` : summary;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    return JSON.parse(text) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

// The hub's public health answer. The route serves it, and the prober uses it for the hub itself.
export async function answerHubHealth(db: DB): Promise<Response> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isDbUp = await Promise.race([
    // now() is never answered from Hyperdrive's own store, a plain select can be.
    db.execute(sql`select now()`).then(() => true, () => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer ?? null);
  return Response.json({ ok: isDbUp, db_ms: Date.now() - started }, { status: isDbUp ? 200 : 503 });
}

// hubDb is set only for the hub's own address: a Worker cannot fetch its own custom domain.
export async function checkOne(url: string, hubDb: DB | null): Promise<Result> {
  const started = Date.now();
  try {
    const response = hubDb
      ? await answerHubHealth(hubDb)
      : await fetch(url, {
          headers: { "User-Agent": "HouzsHub-HealthCheck/1.0 (https://support.houzscentury.com)", Accept: "application/json, text/html" },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    const ms = Date.now() - started;
    let version: string | null = null;
    let saysDown = false;
    let bodyText = "";
    if ((response.headers.get("content-type") ?? "").includes("json")) {
      bodyText = await response.text().catch(() => "");
      const body = parseJsonObject(bodyText);
      if (body && body.ok === false) saysDown = true;
      const reportedVersion = body?.sha ?? body?.version ?? body?.build ?? body?.commit ?? body?.buildId;
      if (typeof reportedVersion === "string" && reportedVersion) version = /^[0-9a-f]{40}$/i.test(reportedVersion) ? reportedVersion.slice(0, 7) : reportedVersion.slice(0, 40);
    } else if (response.ok) {
      await response.body?.cancel();
    } else {
      bodyText = await readBodyStart(response);
    }
    const ok = response.ok && !saysDown;
    const error = ok ? null : describeFailure(saysDown ? "Says it is not OK" : `Answered ${response.status}`, bodyText);
    return { ok: ok ? 1 : 0, status: response.status, ms, version, error };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: 0, status: null, ms: null, version: null, error: timedOut ? `No answer in ${TIMEOUT_MS / 1000}s` : "Could not connect" };
  }
}

export const hubHealthUrlOf = (hubOrigin: string | undefined) => `${(hubOrigin || "https://support.houzscentury.com").replace(/\/+$/, "")}/api/health`;

const checkTarget = (env: Env, db: DB, url: string) =>
  url === hubHealthUrlOf(env.HUB_ORIGIN) ? checkOne(url, db) : askFromAsia(env, { address: url, longestMs: TIMEOUT_MS, ask: (asker) => asker.checkPage(url), askFromHere: () => checkOne(url, null) });

export async function runHealthChecks(env: Env, db: DB) {
  const healthTargets = schema.healthTargets;
  const targets = await db.select({ id: healthTargets.id, checkUrl: healthTargets.checkUrl }).from(healthTargets).where(eq(healthTargets.active, 1)).orderBy(asc(healthTargets.sort));
  const checkedAt = nowIso();
  const results = await Promise.all(targets.map(async (target) => ({ targetId: target.id, checkedAt, ...(await checkTarget(env, db, target.checkUrl)) })));
  const checkedRows = results.length ? await db.insert(schema.healthChecks).values(results).returning({ id: schema.healthChecks.id, targetId: schema.healthChecks.targetId }) : [];
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400_000).toISOString();
  await db.delete(schema.healthChecks).where(lt(schema.healthChecks.checkedAt, cutoff));
  return checkedRows;
}
