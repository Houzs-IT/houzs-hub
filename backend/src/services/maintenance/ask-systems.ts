import type { AddressAnswer } from "./switch-rules";
import { findSystem } from "./systems";

const ANSWER_MS = 5_000;
const STATES = new Set(["open", "soon", "closed"]);

// null: the system could not count, which is not the same as nothing waiting.
const readCount = (value: unknown): number | null => (value === null ? null : (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0));

async function askAddress(url: string): Promise<AddressAnswer> {
  const silent: AddressAnswer = { url, state: null, changedAt: null, held: 0, failed: 0, isWrong: false };
  try {
    const response = await fetch(`${url}?detail=1`, { headers: { Accept: "application/json", "User-Agent": "HouzsHub-Maintenance/1.0" }, signal: AbortSignal.timeout(ANSWER_MS) });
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
      held: readCount(answer.held), failed: readCount(answer.failed), isWrong: false,
    };
  } catch {
    return silent;
  }
}

// overrides: only for local tests against a stand-in.
export function listStatusUrls(code: string, overrides: string | undefined): string[] {
  if (overrides) return (JSON.parse(overrides) as Record<string, string[]>)[code] ?? [];
  return findSystem(code)?.statusUrls ?? [];
}

export const askSystem = (code: string, overrides: string | undefined): Promise<AddressAnswer[]> => Promise.all(listStatusUrls(code, overrides).map(askAddress));
