import { listCoveredCodes, listHealthCodes, MAINTENANCE_SYSTEMS, nameSystem } from "./systems";

export const SERVER_CLOSES_AFTER_MS = 90_000;
export const SAFE_AFTER_MS = 2 * 60_000;
export const SOON_MS = 5 * 60_000;
export const QUIET_AFTER_MS = 15 * 60_000;
export const ROUNDS_TO_CONFIRM = 3;
// Questions closer together than this may meet the same few seconds of a server's memory.
const ROUND_GAP_MS = 8_000;
const REPEAT_MS = 30 * 60_000;
const DAILY_MS = 24 * 60 * 60_000;
// The five-minute timer never runs on the exact second.
const TIMER_SLACK_MS = 60_000;
const UNCONFIRMED_AFTER_MS = 5 * 60_000;

export type Note = { en: string; zh: string };
export type SwitchEntry = {
  changedAt: number;
  on: boolean;
  windowId: string | null;
  startsAt: string | null;
  serverClosesAt: string | null;
  expectedEndAt: string | null;
  endedAt: string | null;
  note: Note;
  testerHash: string | null;
  // When this window was switched on: an answer that knows an older change does not count.
  closedAt: number;
  closedBy: string | null;
  endedBy: string | null;
  // Asked to open, but only once this system says it is open.
  waitsFor: string | null;
};
export type Switches = Record<string, SwitchEntry>;

export type AnswerState = "open" | "soon" | "closed";
// state null: no answer. isWrong: something answered, but not the switch.
export type AddressAnswer = { url: string; state: AnswerState | null; changedAt: number | null; held: number | null; failed: number | null; isWrong: boolean };
export type SystemCheck = {
  isJoined: boolean;
  checkedAt: string | null;
  answers: AddressAnswer[];
  rounds: number;
  lastRoundAt: number;
  confirmedKey: string | null;
  // The window the answers agreed was closed; reopening it completes a rehearsal.
  closedWindowId: string | null;
  rehearsedAt: string | null;
  held: number;
  failed: number;
  heldFellAt: number;
};
export type Checks = Record<string, SystemCheck>;

export const EMPTY_ENTRY: SwitchEntry = {
  changedAt: 0, on: false, windowId: null, startsAt: null, serverClosesAt: null, expectedEndAt: null, endedAt: null,
  note: { en: "", zh: "" }, testerHash: null, closedAt: 0, closedBy: null, endedBy: null, waitsFor: null,
};
export const EMPTY_CHECK: SystemCheck = { isJoined: false, checkedAt: null, answers: [], rounds: 0, lastRoundAt: 0, confirmedKey: null, closedWindowId: null, rehearsedAt: null, held: 0, failed: 0, heldFellAt: 0 };

export const entryOf = (switches: Switches, code: string): SwitchEntry => switches[code] ?? EMPTY_ENTRY;
export const checkOf = (checks: Checks, code: string): SystemCheck => checks[code] ?? EMPTY_CHECK;
const toMs = (iso: string | null): number => (iso ? Date.parse(iso) : 0);
const toIso = (ms: number): string => new Date(ms).toISOString();

// The time of the change, and always later than the change before it, also when the clock was put back.
function nextChangeTime(switches: Switches, nowMs: number): number {
  return Math.max(nowMs, ...Object.values(switches).map((entry) => entry.changedAt + 1));
}

export function listPublicState(switches: Switches) {
  return Object.fromEntries(
    MAINTENANCE_SYSTEMS.map(({ code }) => {
      const { changedAt, on, windowId, startsAt, serverClosesAt, expectedEndAt, endedAt, note, testerHash } = entryOf(switches, code);
      return [code, { changedAt, on, windowId, startsAt, serverClosesAt, expectedEndAt, endedAt, note, testerHash }];
    }),
  );
}

export type CloseRequest = { codes: string[]; isNow: boolean; expectedMinutes: number; note: Note; testerHash: string; windowId: string; by: string };
export type Planned = { refusal: string } | { switches: Switches; changedCodes: string[] };

export function planClose(switches: Switches, checks: Checks, request: CloseRequest, nowMs: number): Planned {
  if (!request.codes.length) return { refusal: "Choose a system first." };
  for (const code of request.codes) {
    const system = MAINTENANCE_SYSTEMS.find((candidate) => candidate.code === code);
    if (!system) return { refusal: "That system is not on the page." };
    if (system.follows) return { refusal: `${system.name} closes together with ${nameSystem(system.follows)}. It has no switch of its own.` };
    if (!checkOf(checks, code).isJoined) return { refusal: `${system.name} is not covered yet, so it cannot be switched.` };
    if (entryOf(switches, code).on) return { refusal: `${system.name} is already closing or closed.` };
  }
  const changedAt = nextChangeTime(switches, nowMs);
  const startsMs = request.isNow ? nowMs : nowMs + SOON_MS;
  const fresh: SwitchEntry = {
    changedAt, on: true, windowId: request.windowId, startsAt: toIso(startsMs), serverClosesAt: toIso(startsMs + SERVER_CLOSES_AFTER_MS),
    expectedEndAt: toIso(startsMs + request.expectedMinutes * 60_000), endedAt: null, note: request.note, testerHash: request.testerHash,
    closedAt: changedAt, closedBy: request.by, endedBy: null, waitsFor: null,
  };
  const changedCodes = [...new Set(request.codes.flatMap(listCoveredCodes))];
  const next = { ...switches };
  for (const code of changedCodes) {
    const current = entryOf(switches, code);
    // Already closing on its own: it joins this window and keeps the earlier of the two times.
    const isEarlier = current.on && toMs(current.startsAt) < startsMs;
    next[code] = isEarlier ? { ...fresh, startsAt: current.startsAt, serverClosesAt: current.serverClosesAt, closedAt: current.closedAt } : fresh;
  }
  return { switches: next, changedCodes };
}

const endEntry = (entry: SwitchEntry, changedAt: number, nowMs: number, by: string): SwitchEntry => ({
  ...entry, changedAt, on: false, endedAt: toIso(nowMs), note: { en: "", zh: "" }, testerHash: null, endedBy: by, waitsFor: null,
});

// Systems on one database: the owner of the database first, the other only after the first has confirmed.
export function planReopen(switches: Switches, checks: Checks, codes: string[], by: string, nowMs: number): Planned {
  const closedCodes = codes.filter((code) => entryOf(switches, code).on);
  if (!closedCodes.length) return { refusal: "That system is already open." };
  const changedAt = nextChangeTime(switches, nowMs);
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
        next[coveredCode] = { ...entryOf(next, coveredCode), waitsFor: code, endedBy: by };
        changedCodes.push(coveredCode);
      } else end(coveredCode);
    }
  }
  return { switches: next, changedCodes };
}

// What the answers have to say for this entry to count as done.
const goalOf = (entry: SwitchEntry) =>
  entry.on ? { key: `closed:${entry.closedAt}`, state: "closed" as const, since: entry.closedAt } : { key: `open:${entry.changedAt}`, state: "open" as const, since: entry.changedAt };
export const isConfirmed = (entry: SwitchEntry, check: SystemCheck): boolean => check.confirmedKey === goalOf(entry).key;

// The waiting system opens in the same step in which the other is found open.
export function openWaiting(switches: Switches, checks: Checks, nowMs: number): { switches: Switches; openedCodes: string[] } {
  const openedCodes = Object.keys(switches).filter((code) => {
    const entry = entryOf(switches, code);
    if (!entry.on || !entry.waitsFor) return false;
    const leader = entryOf(switches, entry.waitsFor);
    return !leader.on && isConfirmed(leader, checkOf(checks, entry.waitsFor));
  });
  if (!openedCodes.length) return { switches, openedCodes };
  const changedAt = nextChangeTime(switches, nowMs);
  return { switches: { ...switches, ...Object.fromEntries(openedCodes.map((code) => [code, endEntry(entryOf(switches, code), changedAt, nowMs, entryOf(switches, code).endedBy ?? "")])) }, openedCodes };
}

export function noteAnswers(check: SystemCheck, entry: SwitchEntry, answers: AddressAnswer[], nowMs: number): SystemCheck {
  if (!answers.length) return check;
  const isJoined = answers.every((answer) => answer.state) ? true : answers.some((answer) => answer.isWrong) ? false : check.isJoined;
  const held = answers.reduce((total, answer) => total + (answer.held ?? 0), 0);
  const failed = answers.reduce((total, answer) => total + (answer.failed ?? 0), 0);
  const hasCounts = answers.every((answer) => answer.state && answer.held !== null && answer.failed !== null);
  const next: SystemCheck = {
    ...check, isJoined, checkedAt: toIso(nowMs), answers,
    held: hasCounts ? held : check.held, failed: hasCounts ? failed : check.failed,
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
    ...next, rounds: 0, lastRoundAt: nowMs, confirmedKey: goal.key,
    closedWindowId: entry.on ? entry.windowId : check.closedWindowId,
    rehearsedAt: isRehearsed ? toIso(nowMs) : check.rehearsedAt,
  };
}

const WATCH_AFTER_CHANGE_MS = 30 * 60_000;
// True while the page is waiting for something: then the systems are asked every few seconds, otherwise every five minutes.
export function isWorthAsking(entry: SwitchEntry, check: SystemCheck, nowMs: number): boolean {
  if (!entry.changedAt || (!entry.on && !check.isJoined)) return false;
  const since = Math.max(entry.changedAt, toMs(entry.serverClosesAt), toMs(entry.endedAt));
  if (nowMs - since > WATCH_AFTER_CHANGE_MS) return false;
  return entry.waitsFor !== null || !isConfirmed(entry, check) || (!entry.on && check.held > 0);
}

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

export type Notice = { key: string; system: string; what: string };
const sayMinutes = (ms: number): string => {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  return minutes < 120 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`;
};

// told: when each notice last went out.
export function listDueNotices(switches: Switches, checks: Checks, told: Record<string, number>, nowMs: number): Notice[] {
  const found: { notice: Notice; repeatMs: number }[] = [];
  const overdueWindows = new Map<string, string[]>();
  for (const { code, name, follows, sharesDatabaseWith } of MAINTENANCE_SYSTEMS) {
    const entry = entryOf(switches, code);
    const check = checkOf(checks, code);
    const leader = follows ?? sharesDatabaseWith;
    const isWithLeader = leader !== null && entryOf(switches, leader).on && entryOf(switches, leader).windowId === entry.windowId;
    if (entry.on && nowMs >= toMs(entry.expectedEndAt)) {
      if (!isWithLeader) overdueWindows.set(entry.windowId ?? code, [...(overdueWindows.get(entry.windowId ?? code) ?? []), code]);
    }
    // Closed along with another before it ever had the switch: the page said so, and there is nothing to wait for.
    const hadSwitch = check.isJoined || !isWithLeader || check.closedWindowId === entry.windowId;
    if (entry.on && hadSwitch && nowMs >= toMs(entry.serverClosesAt) + UNCONFIRMED_AFTER_MS && !isConfirmed(entry, check)) {
      found.push({ notice: { key: `unconfirmed:${code}:${entry.windowId}`, system: name, what: "has not confirmed that it is closed. Do not start, or stop the upgrade work, until it has." }, repeatMs: REPEAT_MS });
    }
    if (!entry.on && entry.changedAt && check.isJoined && nowMs >= toMs(entry.endedAt) + UNCONFIRMED_AFTER_MS && !isConfirmed(entry, check)) {
      found.push({ notice: { key: `notopen:${code}:${entry.windowId}`, system: name, what: "was opened again but has not confirmed it. Open the system yourself to see whether staff can get in." }, repeatMs: REPEAT_MS });
    }
    if (!entry.on && check.held > 0 && nowMs - Math.max(toMs(entry.endedAt), check.heldFellAt) >= QUIET_AFTER_MS) {
      found.push({ notice: { key: `held:${code}:${entry.windowId}`, system: name, what: `${check.held} waiting items are stuck. They came in during the maintenance and are not being put back.` }, repeatMs: REPEAT_MS });
    }
    if (check.failed > 0) {
      found.push({ notice: { key: `failed:${code}:${entry.windowId}`, system: name, what: `${check.failed} items could not be put back after the maintenance. A person has to look at them.` }, repeatMs: DAILY_MS });
    }
  }
  for (const [windowId, codes] of overdueWindows) {
    const expectedMs = Math.min(...codes.map((code) => toMs(entryOf(switches, code).expectedEndAt)));
    const late = nowMs - expectedMs < TIMER_SLACK_MS * 5 ? "the expected end is now" : `${sayMinutes(nowMs - expectedMs)} past the expected end`;
    found.push({ notice: { key: `overdue:${windowId}`, system: codes.map(nameSystem).join(", "), what: `still under maintenance, ${late}. It does not open by itself. Open it on the Maintenance page when the work is done.` }, repeatMs: REPEAT_MS });
  }
  return found.filter(({ notice, repeatMs }) => !(notice.key in told) || nowMs - told[notice.key]! >= repeatMs - TIMER_SLACK_MS).map(({ notice }) => notice);
}
