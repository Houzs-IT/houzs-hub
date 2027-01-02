import { sayTime } from "./say-time";
import { findSystem, listCoveredCodes, listHealthCodes, MAINTENANCE_SYSTEMS, nameSystem } from "./systems";

export const SERVER_CLOSES_AFTER_MS = 90_000;
export const SAFE_AFTER_MS = 2 * 60_000;
export const SOON_MS = 5 * 60_000;
export const QUIET_AFTER_MS = 15 * 60_000;
export const ROUNDS_TO_CONFIRM = 3;
// Questions closer together than this may meet the same few seconds of a server's memory.
const ROUND_GAP_MS = 8_000;
export type SwitchEntry = {
  changedAt: number;
  on: boolean;
  windowId: string | null;
  startsAt: string | null;
  serverClosesAt: string | null;
  expectedEndAt: string | null;
  endedAt: string | null;
  note: string;
  testerHash: string | null;
  // When this window was switched on: an answer that knows an older change does not count.
  closedAt: number;
  closedBy: string | null;
  endedBy: string | null;
  // Asked to open, but only once this system says it is open.
  waitsFor: string | null;
  // At the expected end: open once the system answers healthy, instead of waiting for a person.
  opensItself: boolean;
  // Trying to open by itself, since when and how the last answers were.
  opening: { sinceMs: number; rounds: number; failures: number; lastRoundAt: number } | null;
  couldNotOpen: { at: string; why: string } | null;
  // The plan this window came from had been announced to staff from then.
  announceFrom: string | null;
};
export type Switches = Record<string, SwitchEntry>;

export type AnswerState = "open" | "soon" | "closed";
// state null: no answer. isWrong: something answered, but not the switch.
export type AddressAnswer = { url: string; state: AnswerState | null; changedAt: number | null; held: number | null; failed: number | null; isReady: boolean; missing: string[]; isForcedOpen: boolean; forcedOpenUntil: string | null; isWrong: boolean };
export type SystemCheck = {
  isJoined: boolean;
  // Everything the system needs to close without losing anything is set there.
  isReady: boolean;
  missing: string[];
  checkedAt: string | null;
  answers: AddressAnswer[];
  rounds: number;
  lastRoundAt: number;
  confirmedKey: string | null;
  confirmedAt: number;
  // The window the answers agreed was closed; reopening it completes a rehearsal.
  closedWindowId: string | null;
  rehearsedAt: string | null;
  held: number;
  failed: number;
  hasCounts: boolean;
  // The most that waited since the last time none did.
  heldPeak: number;
  heldFellAt: number;
};
export type Checks = Record<string, SystemCheck>;

export const EMPTY_ENTRY: SwitchEntry = {
  changedAt: 0, on: false, windowId: null, startsAt: null, serverClosesAt: null, expectedEndAt: null, endedAt: null,
  note: "", testerHash: null, closedAt: 0, closedBy: null, endedBy: null, waitsFor: null, opensItself: false, opening: null, couldNotOpen: null, announceFrom: null,
};
export const EMPTY_CHECK: SystemCheck = {
  isJoined: false, isReady: false, missing: [], checkedAt: null, answers: [], rounds: 0, lastRoundAt: 0, confirmedKey: null, confirmedAt: 0, closedWindowId: null, rehearsedAt: null,
  held: 0, failed: 0, hasCounts: true, heldPeak: 0, heldFellAt: 0,
};

export const entryOf = (switches: Switches, code: string): SwitchEntry => switches[code] ?? EMPTY_ENTRY;
export function checkOf(checks: Checks, code: string): SystemCheck {
  const leader = findSystem(code)?.follows;
  return leader ? { ...(checks[leader] ?? EMPTY_CHECK), held: 0, failed: 0, heldPeak: 0 } : (checks[code] ?? EMPTY_CHECK);
}
export const toMs = (iso: string | null): number => (iso ? Date.parse(iso) : 0);
export const toIso = (ms: number): string => new Date(ms).toISOString();

// What the systems are told about a plan that has not started, by system. It is never taken away, only replaced, so that the time of the last change stays known.
export type Announcement = { kind: "planned" | "cancelled" | "over"; changedAt: number; planId: string; startsAt: string; expectedEndAt: string; announceFrom: string };
export type Announced = Record<string, Announcement>;

// The time of the change, and always later than the change before it, also when the clock was put back.
export function nextChangeTime(switches: Switches, announced: Announced, nowMs: number): number {
  return Math.max(nowMs, ...[...Object.values(switches), ...Object.values(announced)].map((entry) => entry.changedAt + 1));
}

export const closesServerAt = (startsAt: string): string => toIso(toMs(startsAt) + SERVER_CLOSES_AFTER_MS);

export function listPublicState(switches: Switches, announced: Announced, nowMs: number) {
  return Object.fromEntries(
    MAINTENANCE_SYSTEMS.map(({ code }) => {
      const { changedAt, on, windowId, startsAt, serverClosesAt, expectedEndAt, endedAt, note, testerHash, announceFrom } = entryOf(switches, code);
      const current = { changedAt, on, windowId, startsAt, serverClosesAt, expectedEndAt, endedAt, note: { en: note, zh: "" }, testerHash, announceFrom: on ? announceFrom : null, cancelled: null };
      const told = announced[code];
      if (on || !told) return [code, current];
      const latest = Math.max(changedAt, told.changedAt);
      if (told.kind !== "planned") {
        const isStillAhead = told.kind === "cancelled" && toMs(told.startsAt) > nowMs;
        return [code, { ...current, changedAt: latest, cancelled: isStillAhead ? { startsAt: told.startsAt, expectedEndAt: told.expectedEndAt } : null }];
      }
      const planned = { on: true, windowId: told.planId, startsAt: told.startsAt, serverClosesAt: closesServerAt(told.startsAt), expectedEndAt: told.expectedEndAt, endedAt: null };
      return [code, { ...current, ...planned, changedAt: latest, announceFrom: told.announceFrom }];
    }),
  );
}

export type WindowDetails = { windowId: string; startsAt: string; expectedEndAt: string; note: string; opensItself: boolean; testerHash: string | null; by: string; announceFrom: string | null };

// One window for every system the press covers.
export function switchOn(switches: Switches, announced: Announced, codes: string[], details: WindowDetails, nowMs: number): { switches: Switches; changedCodes: string[] } {
  const changedAt = nextChangeTime(switches, announced, nowMs);
  const { by, ...kept } = details;
  const fresh: SwitchEntry = { ...EMPTY_ENTRY, ...kept, changedAt, on: true, serverClosesAt: closesServerAt(details.startsAt), closedAt: changedAt, closedBy: by };
  const changedCodes = [...new Set(codes.flatMap(listCoveredCodes))];
  const next = { ...switches };
  for (const code of changedCodes) {
    const current = entryOf(switches, code);
    // Already closing on its own: it joins this window and keeps the earlier of the two times.
    const isEarlier = current.on && toMs(current.startsAt) < toMs(details.startsAt);
    next[code] = isEarlier ? { ...fresh, startsAt: current.startsAt, serverClosesAt: current.serverClosesAt, closedAt: current.closedAt } : fresh;
  }
  return { switches: next, changedCodes };
}

// A covered system that has no switch yet cannot be asked; the page warns that it stays open.
export function findUnready(checks: Checks, codes: string[]): { name: string; missing: string[] } | null {
  const code = [...new Set(codes.flatMap(listCoveredCodes))].find((covered) => checkOf(checks, covered).isJoined && !checkOf(checks, covered).isReady);
  return code ? { name: nameSystem(code), missing: checkOf(checks, code).missing } : null;
}
export const sayUnready = ({ name, missing }: { name: string; missing: string[] }): string => `${name} is not ready to be closed. ${missing.length ? missing.join(" ") : "It has not said that everything it needs is set."}`;

export function refuseCodes(checks: Checks, codes: string[]): string | null {
  if (!codes.length) return "Choose a system first.";
  for (const code of codes) {
    const system = findSystem(code);
    if (!system) return "That system is not on the page.";
    if (system.follows) return `${system.name} closes together with ${nameSystem(system.follows)}. It has no switch of its own.`;
    if (!checkOf(checks, code).isJoined) return `${system.name} is not covered yet, so it cannot be switched.`;
  }
  const unready = findUnready(checks, codes);
  return unready && sayUnready(unready);
}

export type CloseRequest = { codes: string[]; isNow: boolean; expectedMinutes: number; note: string; opensItself: boolean; testerHash: string; windowId: string; by: string };
export type Planned = { refusal: string } | { switches: Switches; changedCodes: string[] };

export function planClose(switches: Switches, checks: Checks, announced: Announced, request: CloseRequest, nowMs: number): Planned {
  const refusal = refuseCodes(checks, request.codes);
  if (refusal) return { refusal };
  const closedCode = request.codes.find((code) => entryOf(switches, code).on);
  if (closedCode) return { refusal: `${nameSystem(closedCode)} is already closing or closed.` };
  const { codes, isNow, expectedMinutes, ...details } = request;
  const startsMs = isNow ? nowMs : nowMs + SOON_MS;
  return switchOn(switches, announced, codes, { ...details, startsAt: toIso(startsMs), expectedEndAt: toIso(startsMs + expectedMinutes * 60_000), announceFrom: null }, nowMs);
}

export const endEntry = (entry: SwitchEntry, changedAt: number, nowMs: number, by: string): SwitchEntry => ({
  ...entry, changedAt, on: false, endedAt: toIso(nowMs), note: "", testerHash: null, endedBy: by, waitsFor: null, opensItself: false, opening: null, couldNotOpen: null,
});

// Systems on one database: the owner of the database first, the other only after the first has confirmed.
export function planReopen(switches: Switches, checks: Checks, announced: Announced, codes: string[], by: string, nowMs: number, isByItself = false): Planned {
  const closedCodes = codes.filter((code) => entryOf(switches, code).on);
  if (!closedCodes.length) return { refusal: "That system is already open." };
  const changedAt = nextChangeTime(switches, announced, nowMs);
  const next = { ...switches };
  const changedCodes: string[] = [];
  const end = (code: string) => {
    if (!entryOf(next, code).on) return;
    next[code] = endEntry(entryOf(next, code), changedAt, nowMs, by);
    changedCodes.push(code);
  };
  for (const code of closedCodes) {
    const system = MAINTENANCE_SYSTEMS.find((candidate) => candidate.code === code);
    if (!system) continue;
    const leader = system.sharesDatabaseWith ?? system.follows;
    if (leader && entryOf(switches, leader).on) {
      if (codes.includes(leader)) continue;
      return { refusal: `${nameSystem(leader)} is still closed and ${system.name} depends on it. Open ${nameSystem(leader)} first.` };
    }
    end(code);
    const hasStarted = toMs(entryOf(switches, code).startsAt) <= nowMs;
    for (const coveredCode of listCoveredCodes(code)) {
      if (coveredCode === code || !entryOf(next, coveredCode).on) continue;
      // It was closed on its own before this press, so stopping the press does not open it.
      if (!hasStarted && !codes.includes(coveredCode) && toMs(entryOf(next, coveredCode).startsAt) <= nowMs) continue;
      const isSharing = MAINTENANCE_SYSTEMS.some((candidate) => candidate.code === coveredCode && candidate.sharesDatabaseWith === code);
      if (isSharing && hasStarted && checkOf(checks, code).isJoined && checkOf(checks, coveredCode).isJoined) {
        next[coveredCode] = { ...entryOf(next, coveredCode), waitsFor: code, endedBy: by, opensItself: isByItself, opening: null };
        changedCodes.push(coveredCode);
      } else end(coveredCode);
    }
  }
  return { switches: next, changedCodes };
}

// Every system of the same window, so that a longer or shorter time and a new choice count for all of them.
export function changeWindow(switches: Switches, announced: Announced, windowId: string, changes: Partial<SwitchEntry>, nowMs: number): { switches: Switches; changedCodes: string[] } {
  const changedCodes = Object.keys(switches).filter((code) => entryOf(switches, code).on && entryOf(switches, code).windowId === windowId);
  const changedAt = nextChangeTime(switches, announced, nowMs);
  return { switches: { ...switches, ...Object.fromEntries(changedCodes.map((code) => [code, { ...entryOf(switches, code), ...changes, changedAt }])) }, changedCodes };
}

// What the answers have to say for this entry to count as done.
const goalOf = (entry: SwitchEntry) =>
  entry.on ? { key: `closed:${entry.closedAt}`, state: "closed" as const, since: entry.closedAt } : { key: `open:${entry.changedAt}`, state: "open" as const, since: entry.changedAt };
export const isConfirmed = (entry: SwitchEntry, check: SystemCheck): boolean => check.confirmedKey === goalOf(entry).key;

// The waiting system opens in the same step in which the other is found open.
export function openWaiting(switches: Switches, checks: Checks, announced: Announced, nowMs: number): { switches: Switches; openedCodes: string[] } {
  const openedCodes = Object.keys(switches).filter((code) => {
    const entry = entryOf(switches, code);
    if (!entry.on || !entry.waitsFor || (entry.opensItself && (entry.opening?.rounds ?? 0) < ROUNDS_TO_CONFIRM)) return false;
    const leader = entryOf(switches, entry.waitsFor);
    return !leader.on && isConfirmed(leader, checkOf(checks, entry.waitsFor));
  });
  if (!openedCodes.length) return { switches, openedCodes };
  const changedAt = nextChangeTime(switches, announced, nowMs);
  return { switches: { ...switches, ...Object.fromEntries(openedCodes.map((code) => [code, endEntry(entryOf(switches, code), changedAt, nowMs, entryOf(switches, code).endedBy ?? "")])) }, openedCodes };
}

export function noteAnswers(check: SystemCheck, entry: SwitchEntry, answers: AddressAnswer[], nowMs: number): SystemCheck {
  if (!answers.length) return check;
  const isJoined = answers.every((answer) => answer.state) ? true : answers.some((answer) => answer.isWrong) ? false : check.isJoined;
  const held = answers.reduce((total, answer) => total + (answer.held ?? 0), 0);
  const failed = answers.reduce((total, answer) => total + (answer.failed ?? 0), 0);
  const isAnswered = answers.every((answer) => answer.state);
  const hasCounts = answers.every((answer) => answer.state && answer.held !== null && answer.failed !== null);
  const next: SystemCheck = {
    ...check, isJoined, checkedAt: toIso(nowMs), answers,
    isReady: isAnswered ? answers.every((answer) => answer.isReady) : check.isReady, missing: isAnswered ? [...new Set(answers.flatMap((answer) => answer.missing))] : check.missing,
    held: hasCounts ? held : check.held, failed: hasCounts ? failed : check.failed,
    hasCounts: isAnswered ? hasCounts : check.hasCounts, heldPeak: hasCounts ? (held > 0 ? Math.max(check.heldPeak, held) : 0) : check.heldPeak,
    heldFellAt: hasCounts && held < check.held ? nowMs : check.heldFellAt,
  };
  const goal = goalOf(entry);
  if (entry.on && nowMs < toMs(entry.serverClosesAt)) return { ...next, rounds: 0, confirmedKey: null };
  const isRight = (answer: AddressAnswer) => answer.state === goal.state && (answer.changedAt === null || answer.changedAt >= goal.since);
  if (!answers.every(isRight)) {
    // No answer is not a wrong answer: what was confirmed stays, and the page says when it was last asked.
    // Something else answering is one: the upgrade may have taken the switch away, and then staff can get in.
    const isContradicted = answers.some((answer) => answer.isWrong || (answer.state && !isRight(answer)));
    return { ...next, rounds: 0, confirmedKey: isContradicted ? null : check.confirmedKey };
  }
  if (check.confirmedKey === goal.key) return next;
  if (check.rounds > 0 && nowMs - check.lastRoundAt < ROUND_GAP_MS) return next;
  const rounds = check.rounds + 1;
  if (rounds < ROUNDS_TO_CONFIRM) return { ...next, rounds, lastRoundAt: nowMs };
  const isRehearsed = !entry.on && entry.windowId !== null && check.closedWindowId === entry.windowId;
  return {
    ...next, rounds: 0, lastRoundAt: nowMs, confirmedKey: goal.key, confirmedAt: nowMs,
    closedWindowId: entry.on ? entry.windowId : check.closedWindowId,
    rehearsedAt: isRehearsed ? toIso(nowMs) : check.rehearsedAt,
  };
}

const WATCH_AFTER_CHANGE_MS = 30 * 60_000;
const ASK_AGAIN_MS = 10_000;
const ASK_WHILE_CLOSED_MS = 60_000;
// How soon to ask the system again: every few seconds while the page waits for something, every minute while it is closed, and null for the five-minute round.
export function readAskDelay(entry: SwitchEntry, check: SystemCheck, nowMs: number): number | null {
  if (!entry.changedAt || (!entry.on && !check.isJoined)) return null;
  const since = Math.max(entry.changedAt, toMs(entry.serverClosesAt), toMs(entry.endedAt));
  const isWaitedFor = entry.waitsFor !== null || !isConfirmed(entry, check) || (!entry.on && check.held > 0);
  if (entry.opening || (isWaitedFor && nowMs - since <= WATCH_AFTER_CHANGE_MS)) return ASK_AGAIN_MS;
  return entry.on ? ASK_WHILE_CLOSED_MS : null;
}

const FAILURES_TO_STOP = 3;
const LONGEST_TRY_MS = 2 * 60_000;
// Opens by itself only after healthy answers in a row. Three without one, or two minutes, and a person has to decide.
export function judgeOpening(entry: SwitchEntry, isHealthy: boolean, nowMs: number): { opening: NonNullable<SwitchEntry["opening"]>; verdict: "open" | "stay" | "wait" } {
  const earlier = entry.opening ?? { sinceMs: nowMs, rounds: 0, failures: 0, lastRoundAt: 0 };
  if (earlier.lastRoundAt && nowMs - earlier.lastRoundAt < ROUND_GAP_MS) return { opening: earlier, verdict: "wait" };
  const opening = { ...earlier, lastRoundAt: nowMs, rounds: isHealthy ? earlier.rounds + 1 : 0, failures: earlier.failures + (isHealthy ? 0 : 1) };
  if (opening.rounds >= ROUNDS_TO_CONFIRM) return { opening, verdict: "open" };
  return { opening, verdict: opening.failures >= FAILURES_TO_STOP || nowMs - opening.sinceMs >= LONGEST_TRY_MS ? "stay" : "wait" };
}

// Systems whose time is over and that open by themselves. One that depends on another of the same window waits for that one.
export function listOpeningCodes(switches: Switches, nowMs: number): string[] {
  return Object.keys(switches).filter((code) => {
    const entry = entryOf(switches, code);
    if (!entry.on || !entry.opensItself) return false;
    if (entry.waitsFor) return !entryOf(switches, entry.waitsFor).on;
    const system = findSystem(code);
    const leader = system?.follows ?? system?.sharesDatabaseWith;
    return toMs(entry.expectedEndAt) <= nowMs && !(leader && entryOf(switches, leader).on);
  });
}

export const nameClosed = (entry: SwitchEntry, code: string, nowMs: number): string => `${nameSystem(code)} is under maintenance until ${sayTime(entry.expectedEndAt ?? toIso(nowMs), nowMs)}`;

export const isClosedNow = (entry: SwitchEntry, nowMs: number): boolean => entry.on && toMs(entry.startsAt) <= nowMs;

export function isQuiet(entry: SwitchEntry, nowMs: number): boolean {
  const startsMs = toMs(entry.startsAt);
  if (!startsMs || startsMs > nowMs) return false;
  if (entry.on) return true;
  const endedMs = toMs(entry.endedAt);
  return endedMs >= startsMs && nowMs < endedMs + QUIET_AFTER_MS;
}

export const listQuietCodes = (switches: Switches, nowMs: number): string[] => Object.keys(switches).filter((code) => isQuiet(entryOf(switches, code), nowMs)).flatMap(listHealthCodes);
export const listClosedCodes = (switches: Switches, nowMs: number): string[] => Object.keys(switches).filter((code) => isClosedNow(entryOf(switches, code), nowMs));
