import type { AddressAnswer } from "./switch-rules";
import { findSystem } from "./systems";

const ANSWER_MS = 5_000;
// The systems give their own database eight seconds before they say that it does not answer.
const DATABASE_ANSWER_MS = 9_000;
const LONGEST_WORDS = 300;
const STATES = new Set(["open", "soon", "closed"]);
const HEADERS = { Accept: "application/json", "User-Agent": "HouzsHub-Maintenance/1.0" };

// null: the system could not count, which is not the same as nothing waiting.
const readCount = (value: unknown): number | null => (value === null ? null : (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0));
const readWords = (value: unknown): string[] => (Array.isArray(value) ? value.filter((line): line is string => typeof line === "string").slice(0, 10).map((line) => line.slice(0, LONGEST_WORDS)) : []);
const readInstant = (value: unknown): string | null => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null);

export const silentAnswer = (url: string): AddressAnswer => ({ url, state: null, changedAt: null, held: 0, failed: 0, isReady: false, missing: [], isForcedOpen: false, forcedOpenUntil: null, isWrong: false });

async function askAddress(url: string): Promise<AddressAnswer> {
  const silent = silentAnswer(url);
  try {
    const response = await fetch(`${url}?detail=1`, { headers: HEADERS, signal: AbortSignal.timeout(ANSWER_MS) });
    if (!response.ok) {
      await response.body?.cancel();
      return { ...silent, isWrong: response.status < 500 };
    }
    const answer = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    // covered false: the switch is in its code, but not turned on there.
    if (answer?.covered === false) return { ...silent, isWrong: true };
    if (!answer || typeof answer.state !== "string" || !STATES.has(answer.state)) return { ...silent, isWrong: true };
    return {
      url, state: answer.state as AddressAnswer["state"], changedAt: typeof answer.changedAt === "number" ? answer.changedAt : null,
      held: readCount(answer.held), failed: readCount(answer.failed), isReady: answer.ready === true, missing: readWords(answer.missing),
      isForcedOpen: answer.forcedOpen === true, forcedOpenUntil: readInstant(answer.forcedOpenUntil), isWrong: false,
    };
  } catch {
    return silent;
  }
}

// overrides: only for local tests against a stand-in. "HC" holds the status addresses, "HC:database" those of the database.
function readOverride(name: string, overrides: string | undefined): string[] | null {
  return overrides ? ((JSON.parse(overrides) as Record<string, string[]>)[name] ?? []) : null;
}

export const askSystem = (code: string, overrides: string | undefined): Promise<AddressAnswer[]> =>
  Promise.all((readOverride(code, overrides) ?? findSystem(code)?.statusUrls ?? []).map(askAddress));

async function askDatabaseAddress(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(DATABASE_ANSWER_MS) });
    const answer = (await response.json().catch(() => null)) as { ok?: unknown } | null;
    return response.status === 200 && answer !== null && answer.ok !== false;
  } catch {
    return false;
  }
}

export async function isDatabaseAnswering(code: string, overrides: string | undefined): Promise<boolean> {
  const addresses = readOverride(`${code}:database`, overrides) ?? findSystem(code)?.databaseUrls ?? [];
  return (await Promise.all(addresses.map(askDatabaseAddress))).every(Boolean);
}
