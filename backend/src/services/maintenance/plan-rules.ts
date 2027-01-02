// Dates set ahead. A plan stays in its own list until 15 minutes before its start; then it becomes an ordinary window of the switch.
import { saySpan, sayTime } from "./say-time";
import {
  checkOf, closesServerAt, endEntry, entryOf, isConfirmed, nameClosed, nextChangeTime, refuseCodes, SOON_MS, switchOn, toIso, toMs,
  type Announced, type Announcement, type Checks, type Switches,
} from "./switch-rules";
import { listCoveredCodes, MAINTENANCE_SYSTEMS, nameSystem } from "./systems";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
export const WARNING_MS = 15 * MINUTE_MS;
export const FARTHEST_DAYS = 30;
export const LONGEST_MS = DAY_MS;
export const SHORTEST_MS = 5 * MINUTE_MS;
const HOLD_BACK_MS = DAY_MS;
const HUB_AWAY = "The hub was not reachable at the time.";

export type Plan = {
  id: string;
  // The time of the last change: a page that shows an older one may not change or cancel it.
  version: number;
  // The systems somebody ticked; what they take with them is worked out from these.
  codes: string[];
  startsAt: string;
  expectedEndAt: string;
  noticeDays: number;
  announceFrom: string;
  note: string;
  opensItself: boolean;
  // Held back by an emergency opening until an owner saves it again.
  heldBackAt: string | null;
  savedAt: string;
  by: string;
};
export type PlanRequest = Pick<Plan, "id" | "codes" | "startsAt" | "expectedEndAt" | "noticeDays" | "note" | "opensItself" | "by">;
export type Kept = { switches: Switches; checks: Checks; plans: Plan[]; announced: Announced };
export type Happening = { action: string; codes: string[]; startsAt?: string; expectedEndAt?: string; note?: string; why?: string };

export const listPlanCodes = (plan: Pick<Plan, "codes">): string[] => [...new Set(plan.codes.flatMap(listCoveredCodes))];
export const namePlan = (plan: Plan): string => plan.codes.map(nameSystem).join(", ");
export const sayPlan = (plan: Plan, nowMs: number): string => `${namePlan(plan)}, ${saySpan(plan.startsAt, plan.expectedEndAt, nowMs)}`;
const isTogether = (codes: string[], plan: Plan): boolean => listPlanCodes({ codes }).some((code) => listPlanCodes(plan).includes(code));

// The next plan of the same systems that this stretch of time would run into.
export function findOverlap(plans: Plan[], codes: string[], startMs: number, endMs: number, ownId: string | null): Plan | null {
  return sortPlans(plans).find((plan) => plan.id !== ownId && isTogether(codes, plan) && startMs < toMs(plan.expectedEndAt) && endMs > toMs(plan.startsAt)) ?? null;
}
export const sayOverlap = (plan: Plan, nowMs: number): string => `This runs into another plan: ${sayPlan(plan, nowMs)}. Move or cancel that one first.`;

export const sortPlans = (plans: Plan[]): Plan[] => [...plans].sort((left, right) => toMs(left.startsAt) - toMs(right.startsAt));

export function refuseTimes(startMs: number, endMs: number, nowMs: number): string | null {
  if (startMs < nowMs + SOON_MS - MINUTE_MS) return "The start must be at least 5 minutes from now. To begin at once, use the switch beside the system.";
  if (startMs > nowMs + FARTHEST_DAYS * DAY_MS) return `The start can be at most ${FARTHEST_DAYS} days ahead.`;
  if (endMs <= startMs) return "The finish must be after the start.";
  if (endMs - startMs < SHORTEST_MS) return "It must be at least 5 minutes long.";
  return endMs - startMs > LONGEST_MS ? "One maintenance can be at most 24 hours long." : null;
}

export function savePlan(kept: Kept, request: PlanRequest, previous: Plan | null, nowMs: number): { refusal: string } | { plans: Plan[]; plan: Plan } {
  const [startMs, endMs] = [toMs(request.startsAt), toMs(request.expectedEndAt)];
  const refusal = refuseCodes(kept.checks, request.codes) ?? refuseTimes(startMs, endMs, nowMs);
  if (refusal) return { refusal };
  const overlap = findOverlap(kept.plans, request.codes, startMs, endMs, request.id);
  if (overlap) return { refusal: sayOverlap(overlap, nowMs) };
  const closedCode = listPlanCodes(request).find((code) => entryOf(kept.switches, code).on && toMs(entryOf(kept.switches, code).expectedEndAt) > startMs);
  if (closedCode) return { refusal: `${nameClosed(entryOf(kept.switches, closedCode), closedCode, nowMs)}. Choose a later start.` };
  const noticeMs = Math.max(nowMs, startMs - request.noticeDays * DAY_MS);
  // Staff who have read the old date are told the new one at once.
  const wasAnnounced = previous !== null && previous.heldBackAt === null && toMs(previous.announceFrom) <= nowMs;
  const plan: Plan = { ...request, version: Math.max(nowMs, (previous?.version ?? 0) + 1), announceFrom: wasAnnounced ? previous.announceFrom : toIso(noticeMs), heldBackAt: null, savedAt: toIso(nowMs) };
  return { plan, plans: sortPlans([...kept.plans.filter(({ id }) => id !== plan.id), plan]) };
}

// Nobody can sign in, so nobody could cancel what is about to begin. A page loaded before this may not bring it back unseen.
export function holdBackPlans(plans: Plan[], nowMs: number): { plans: Plan[]; heldBack: Plan[] } {
  const heldBack = plans.filter((plan) => plan.heldBackAt === null && toMs(plan.startsAt) < nowMs + HOLD_BACK_MS);
  return { heldBack, plans: plans.map((plan) => (heldBack.includes(plan) ? { ...plan, heldBackAt: toIso(nowMs), version: Math.max(nowMs, plan.version + 1) } : plan)) };
}

function findAnnounced(kept: Kept, code: string, nowMs: number): Plan | null {
  return sortPlans(kept.plans).find((plan) => plan.heldBackAt === null && listPlanCodes(plan).includes(code) && toMs(plan.announceFrom) <= nowMs && nowMs < toMs(plan.startsAt) - WARNING_MS) ?? null;
}

// Each system is told its nearest plan from the notice day on, and that it is off when it no longer stands.
export function announcePlans(kept: Kept, nowMs: number): Announced {
  const changedAt = nextChangeTime(kept.switches, kept.announced, nowMs);
  const next = { ...kept.announced };
  for (const { code } of MAINTENANCE_SYSTEMS) {
    const current: Announcement | undefined = next[code];
    if (entryOf(kept.switches, code).on) {
      if (current && current.kind !== "over") next[code] = { ...current, kind: "over" };
      continue;
    }
    const plan = findAnnounced(kept, code, nowMs);
    if (plan) {
      const isKnown = current?.kind === "planned" && current.planId === plan.id && current.startsAt === plan.startsAt && current.expectedEndAt === plan.expectedEndAt;
      if (!isKnown) next[code] = { kind: "planned", changedAt, planId: plan.id, startsAt: plan.startsAt, expectedEndAt: plan.expectedEndAt, announceFrom: plan.announceFrom };
    } else if (current?.kind === "planned") next[code] = { ...current, kind: "cancelled", changedAt };
  }
  return next;
}

// An announced window that was stopped before it began: staff are told that it is off.
export function announceStopped(kept: Kept, before: Switches, codes: string[], nowMs: number): Announced {
  const stopped = codes.filter((code) => !entryOf(kept.switches, code).on && entryOf(before, code).announceFrom !== null && toMs(entryOf(before, code).startsAt) > nowMs);
  return {
    ...kept.announced,
    ...Object.fromEntries(stopped.map((code) => {
      const { windowId, startsAt, expectedEndAt, announceFrom } = entryOf(before, code);
      return [code, { kind: "cancelled" as const, changedAt: entryOf(kept.switches, code).changedAt, planId: windowId ?? "", startsAt: startsAt!, expectedEndAt: expectedEndAt!, announceFrom: announceFrom! }];
    })),
  };
}

function findObstacle(kept: Kept, plan: Plan): string | null {
  if (plan.heldBackAt) return "It was held back by an emergency opening and nobody saved it again.";
  const closedCode = plan.codes.find((code) => entryOf(kept.switches, code).on);
  if (closedCode) return `${nameSystem(closedCode)} was still closed from the maintenance before.`;
  return refuseCodes(kept.checks, plan.codes);
}

// What the clock alone changes: a plan begins 15 minutes ahead, or is skipped when it cannot begin.
export function advancePlans(kept: Kept, nowMs: number): { kept: Kept; happenings: Happening[] } {
  const happenings: Happening[] = [];
  let next = kept;
  for (const plan of sortPlans(kept.plans)) {
    const startMs = toMs(plan.startsAt);
    if (nowMs < startMs - WARNING_MS) continue;
    const times = { startsAt: plan.startsAt, expectedEndAt: plan.expectedEndAt };
    // Nobody was there to begin it in time: staff still get their five minutes.
    const startsMs = Math.max(startMs, nowMs + SOON_MS);
    const isTooLate = nowMs >= startMs && startsMs >= toMs(plan.expectedEndAt);
    const obstacle = findObstacle(next, plan) ?? (isTooLate ? HUB_AWAY : null);
    if (obstacle) {
      if (nowMs < startMs) continue;
      happenings.push({ action: "plan_skipped", codes: plan.codes, ...times, why: obstacle });
      next = { ...next, plans: next.plans.filter(({ id }) => id !== plan.id) };
      continue;
    }
    const begun = switchOn(next.switches, next.announced, plan.codes, { windowId: plan.id, startsAt: toIso(startMs - nowMs >= SOON_MS - MINUTE_MS ? startMs : startsMs), expectedEndAt: plan.expectedEndAt, note: plan.note, opensItself: plan.opensItself, testerHash: null, by: plan.by, announceFrom: plan.announceFrom }, nowMs);
    happenings.push({ action: "plan_begun", codes: begun.changedCodes, startsAt: entryOf(begun.switches, plan.codes[0]!).startsAt!, expectedEndAt: plan.expectedEndAt, note: plan.note });
    next = { ...next, switches: begun.switches, plans: next.plans.filter(({ id }) => id !== plan.id) };
  }
  return { kept: { ...next, announced: announcePlans(next, nowMs) }, happenings };
}

// A system closes only when it heard the hub within this time before its server would close; otherwise it stays open.
const HEARD_WITHIN_MS = 5 * MINUTE_MS;

// The hub was away over the start, so the systems stayed open and staff are working. Closing them the moment the hub is back
// would cut that work off: they get a fresh five minutes, or the maintenance is dropped when its time is over.
export function warnAgain(kept: Kept, nowMs: number): { kept: Kept; happenings: Happening[] } {
  const { switches, checks } = kept;
  const missedCodes = Object.keys(switches).filter((code) => {
    const entry = entryOf(switches, code);
    const closesMs = toMs(entry.serverClosesAt);
    if (!entry.on || nowMs < closesMs || isConfirmed(entry, checkOf(checks, code))) return false;
    // The timer asks every system of a window every few seconds until its server closes, answer or not.
    const isSameWindow = (other: string) => entryOf(switches, other).on && entryOf(switches, other).windowId === entry.windowId;
    const askedMs = Object.keys(switches).filter(isSameWindow).map((other) => toMs(checkOf(checks, other).checkedAt));
    return Math.max(entry.closedAt, ...askedMs) < closesMs - HEARD_WITHIN_MS;
  });
  if (!missedCodes.length) return { kept, happenings: [] };
  const changedAt = nextChangeTime(switches, kept.announced, nowMs);
  const startsAt = toIso(nowMs + SOON_MS);
  const next = { ...switches };
  const happenings: Happening[] = [];
  for (const windowId of new Set(missedCodes.map((code) => entryOf(switches, code).windowId))) {
    const codes = missedCodes.filter((code) => entryOf(switches, code).windowId === windowId);
    const { startsAt: missedStart, expectedEndAt } = entryOf(switches, codes[0]!);
    const isOver = toMs(startsAt) >= toMs(expectedEndAt);
    for (const code of codes) {
      const entry = entryOf(switches, code);
      next[code] = isOver ? endEntry(entry, changedAt, nowMs, "IT Hub") : { ...entry, startsAt, serverClosesAt: closesServerAt(startsAt), changedAt, closedAt: changedAt };
    }
    happenings.push(isOver
      ? { action: "plan_skipped", codes, startsAt: missedStart!, expectedEndAt: expectedEndAt!, why: HUB_AWAY }
      : { action: "warned_again", codes, startsAt, expectedEndAt: expectedEndAt!, why: HUB_AWAY });
  }
  return { kept: { ...kept, switches: next }, happenings };
}

// When the clock next changes something about the plans.
export function listPlanTimes(plans: Plan[], nowMs: number): number[] {
  return plans.flatMap((plan) => {
    const startMs = toMs(plan.startsAt);
    const isWaiting = nowMs >= startMs - WARNING_MS;
    return [toMs(plan.announceFrom), startMs - WARNING_MS, startMs, ...(isWaiting ? [nowMs + MINUTE_MS] : [])].filter((atMs) => atMs > nowMs);
  });
}

export const sayReminder = (plan: Plan, nowMs: number): string => `planned from ${saySpan(plan.startsAt, plan.expectedEndAt, nowMs)}. It starts by itself. ${plan.opensItself ? `It opens by itself at ${sayTime(plan.expectedEndAt, nowMs)}, even if the work is not finished.` : "It stays closed until you open it."}`;
