import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema, type DB } from "../../db/client";
import type { Env } from "../../types";
import { askFromAsia } from "./ask-from-asia";
import { hubHealthUrlOf } from "./index";
import { NO_ANSWER_IN_TIME } from "./database-state";

// Five at a time: a Worker may wait on six connections at once, and a seventh stands in line inside the hub, which would look like a slow database.
const ROUNDS = 2;
const QUESTIONS_PER_ROUND = 5;
const LIMITS = { giveUpMs: 5_000, budgetMs: 115_000 };

type Answer = { kind: "good"; ms: number } | { kind: "failed"; why: string } | { kind: "absent"; why: string };
export type Outcome = { dbAsked: number; dbFailed: number; dbMs: number | null; dbError: string | null };
export type CheckedRow = { id: number; targetId: number };

const NOT_THERE_STATUSES = [401, 403, 404, 405];

const readMs = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null);

async function askAddress(url: string, signal: AbortSignal): Promise<Answer> {
  const started = Date.now();
  const response = await fetch(url, { headers: { "User-Agent": "HouzsHub-HealthCheck/1.0 (https://support.houzscentury.com)", Accept: "application/json" }, signal });
  const bodyText = await response.text();
  const roundTripMs = Date.now() - started;
  if (NOT_THERE_STATUSES.includes(response.status)) return { kind: "absent", why: `Answered ${response.status}` };
  if (response.status !== 200) return { kind: "failed", why: `Answered ${response.status}` };
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return { kind: "absent", why: "Answered with a page" };
  const { ok, db_ms: databaseMs, elapsedMs } = body as Record<string, unknown>;
  if (ok === false) return { kind: "failed", why: "Said its database is not OK" };
  // The system's own measure is the database alone; the round trip has the internet in it.
  return { kind: "good", ms: readMs(databaseMs) ?? readMs(elapsedMs) ?? roundTripMs };
}

async function askOwnDatabase(hubDb: DB): Promise<Answer> {
  const started = Date.now();
  await hubDb.execute(sql`select now()`);
  return { kind: "good", ms: Date.now() - started };
}

async function giveUpAfter(giveUpMs: number, ask: (signal: AbortSignal) => Promise<Answer>): Promise<Answer> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lateAnswer = new Promise<Answer>((resolve) => {
    timer = setTimeout(() => {
      resolve({ kind: "failed", why: NO_ANSWER_IN_TIME });
      controller.abort();
    }, giveUpMs);
  });
  try {
    return await Promise.race([ask(controller.signal), lateAnswer]);
  } catch (error) {
    // The hub's own allowance of calls ran out: that says nothing about anybody's database.
    if (/too many subrequests/i.test(String(error))) throw error;
    return { kind: "failed", why: "Could not connect" };
  } finally {
    clearTimeout(timer ?? null);
  }
}

export async function askTenTimes(ask: (signal: AbortSignal) => Promise<Answer>, giveUpMs = LIMITS.giveUpMs): Promise<Outcome> {
  const answers: Answer[] = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    answers.push(...(await Promise.all(Array.from({ length: QUESTIONS_PER_ROUND }, () => giveUpAfter(giveUpMs, ask)))));
    // Most of the first answers, so one stray refusal cannot hide a stuck database.
    const absent = answers.flatMap((answer) => (answer.kind === "absent" ? [answer.why] : []));
    if (round === 0 && absent.length > QUESTIONS_PER_ROUND / 2) return { dbAsked: 0, dbFailed: 0, dbMs: null, dbError: `Not set up yet: ${absent[0]}` };
  }
  const goodMs = answers.flatMap((answer) => (answer.kind === "good" ? [answer.ms] : []));
  const problems = answers.flatMap((answer) => (answer.kind === "failed" ? [answer.why] : []));
  // A stray refusal (a release half way out) never reached the database, so it counts neither way.
  return { dbAsked: goodMs.length + problems.length, dbFailed: problems.length, dbMs: goodMs.length ? Math.max(...goodMs) : null, dbError: problems[0] ?? null };
}

// The hub's own questions get their own connections, closed at once: ones that hang must not hold up
// what the hub does next, nor take the places of the next system's questions.
async function askOwnTenTimes(env: Env, giveUpMs: number): Promise<Outcome> {
  const ownDb = getDb(env);
  try {
    return await askTenTimes(() => askOwnDatabase(ownDb), giveUpMs);
  } finally {
    ownDb.$client.end({ timeout: 0 }).catch(() => {});
  }
}

// No address: the hub's own database.
export const askDatabase = (env: Env, address: string | null, giveUpMs: number): Promise<Outcome> =>
  address === null ? askOwnTenTimes(env, giveUpMs) : askTenTimes((signal) => askAddress(address, signal), giveUpMs);

// Two systems on one database are asked once and get the same answer.
async function readQuestions(db: DB, hubHealthUrl: string, checkedRows: CheckedRow[]) {
  const healthTargets = schema.healthTargets;
  const targets = await db
    .select({ id: healthTargets.id, checkUrl: healthTargets.checkUrl, dbCheckUrl: healthTargets.dbCheckUrl })
    .from(healthTargets)
    .where(and(eq(healthTargets.active, 1), inArray(healthTargets.id, checkedRows.map((row) => row.targetId))))
    .orderBy(asc(healthTargets.sort), asc(healthTargets.id));
  const rowIdsByAddress = new Map<string | null, number[]>();
  for (const target of targets) {
    const isHub = target.checkUrl === hubHealthUrl;
    if (!isHub && !target.dbCheckUrl) continue;
    const address = isHub ? null : target.dbCheckUrl;
    const rowIds = checkedRows.filter((row) => row.targetId === target.id).map((row) => row.id);
    rowIdsByAddress.set(address, [...(rowIdsByAddress.get(address) ?? []), ...rowIds]);
  }
  return rowIdsByAddress;
}

// Fills in the rows the page checks just wrote.
export async function checkDatabases(env: Env, db: DB, checkedRows: CheckedRow[], limits: Partial<typeof LIMITS> = {}) {
  if (!checkedRows.length) return;
  const { giveUpMs, budgetMs } = { ...LIMITS, ...limits };
  const deadline = Date.now() + budgetMs;
  const askAll = async () => {
    const questions = await readQuestions(db, hubHealthUrlOf(env.HUB_ORIGIN), checkedRows);
    let askedCount = 0;
    for (const [address, rowIds] of questions) {
      if (Date.now() + ROUNDS * giveUpMs > deadline) {
        console.error("[health-database]", `Out of time: ${questions.size - askedCount} of ${questions.size} databases were not asked`);
        return;
      }
      const outcome = await askFromAsia(env, {
        address: address ?? "hub database",
        longestMs: ROUNDS * giveUpMs,
        ask: (asker) => asker.askDatabase(address, giveUpMs),
        askFromHere: () => askDatabase(env, address, giveUpMs),
      });
      // Saved one by one, so what is known stays known when a later one goes wrong.
      await db.update(schema.healthChecks).set(outcome).where(inArray(schema.healthChecks.id, rowIds));
      askedCount += 1;
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outOfTime = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The database checks took too long")), budgetMs);
  });
  try {
    await Promise.race([askAll(), outOfTime]);
  } finally {
    clearTimeout(timer ?? null);
  }
}
