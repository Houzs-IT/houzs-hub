// What the owners have to be told, worked out from how things stand.
import { namePlan, sayReminder, type Kept } from "./plan-rules";
import { sayTime } from "./say-time";
import { checkOf, entryOf, isConfirmed, QUIET_AFTER_MS, refuseCodes, toMs } from "./switch-rules";
import { MAINTENANCE_SYSTEMS, nameSystem } from "./systems";

export type Notice = { key: string; system: string; what: string };
const REPEAT_MS = 30 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;
// The five-minute timer never runs on the exact second.
const TIMER_SLACK_MS = 60_000;
const UNCONFIRMED_AFTER_MS = 5 * 60_000;
export const OPENS_SOON_MS = 10 * 60_000;

const sayMinutes = (ms: number): string => {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  return minutes < 120 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`;
};

const sayMessages = (count: number): string => `${count} ${count === 1 ? "message" : "messages"}`;

// told: when each notice last went out.
export function listDueNotices({ switches, checks, plans }: Omit<Kept, "announced">, told: Record<string, number>, nowMs: number): Notice[] {
  const found: { notice: Notice; repeatMs: number }[] = [];
  const overdueWindows = new Map<string, string[]>();
  for (const { code, name, follows, sharesDatabaseWith: leader } of MAINTENANCE_SYSTEMS) {
    if (follows) continue;
    const entry = entryOf(switches, code);
    const check = checkOf(checks, code);
    const isWithLeader = leader !== null && entryOf(switches, leader).on && entryOf(switches, leader).windowId === entry.windowId;
    const isOpening = (entry.opensItself && !entry.waitsFor) || (leader !== null && entry.waitsFor === leader && nowMs < toMs(entryOf(switches, leader).endedAt) + UNCONFIRMED_AFTER_MS);
    const wasToldWhy = entry.couldNotOpen !== null && nowMs - toMs(entry.couldNotOpen.at) < REPEAT_MS - TIMER_SLACK_MS;
    if (entry.on && !isWithLeader && !isOpening && !wasToldWhy && nowMs >= toMs(entry.expectedEndAt)) {
      const windowKey = `${entry.windowId}:${entry.expectedEndAt}`;
      overdueWindows.set(windowKey, [...(overdueWindows.get(windowKey) ?? []), code]);
    }
    if (entry.on && !isWithLeader && entry.opensItself && !entry.waitsFor && nowMs >= toMs(entry.expectedEndAt) - OPENS_SOON_MS && nowMs < toMs(entry.expectedEndAt)) {
      found.push({ notice: { key: `opens:${entry.windowId}:${code}:${entry.expectedEndAt}`, system: name, what: `opens by itself at ${sayTime(entry.expectedEndAt!, nowMs)}, even if the work is not finished. To stop that, press Keep it closed on the Maintenance page.` }, repeatMs: Infinity });
    }
    // Closed along with another before it ever had the switch: the page said so, and there is nothing to wait for.
    const hadSwitch = check.isJoined || !isWithLeader || check.closedWindowId === entry.windowId;
    const isForcedOpen = entry.on && check.answers.some((answer) => answer.isForcedOpen);
    if (isForcedOpen) {
      found.push({ notice: { key: `forced:${code}:${entry.windowId}`, system: name, what: "is forced open by its own server setting, so staff can use it. Press Open again on the Maintenance page before that setting ends, or it closes again." }, repeatMs: REPEAT_MS });
    }
    if (entry.on && hadSwitch && !isForcedOpen && nowMs >= toMs(entry.serverClosesAt) + UNCONFIRMED_AFTER_MS && !isConfirmed(entry, check)) {
      found.push({ notice: { key: `unconfirmed:${code}:${entry.windowId}`, system: name, what: "has not confirmed that it is closed. Do not start, or stop the upgrade work, until it has." }, repeatMs: REPEAT_MS });
    }
    if (!entry.on && entry.changedAt && check.isJoined && nowMs >= toMs(entry.endedAt) + UNCONFIRMED_AFTER_MS && !isConfirmed(entry, check)) {
      found.push({ notice: { key: `notopen:${code}:${entry.windowId}`, system: name, what: "was opened again but has not confirmed it. Open the system yourself to see whether staff can get in." }, repeatMs: REPEAT_MS });
    }
    if (!entry.on && check.held > 0 && nowMs - Math.max(toMs(entry.endedAt), check.heldFellAt) >= QUIET_AFTER_MS) {
      found.push({ notice: { key: `held:${code}:${entry.windowId}`, system: name, what: `${sayMessages(check.held)} from outside still waiting. They came in during the maintenance and are not going in by themselves.` }, repeatMs: REPEAT_MS });
    }
    if (check.failed > 0) {
      found.push({ notice: { key: `failed:${code}:${entry.windowId}`, system: name, what: `${sayMessages(check.failed)} from the maintenance could not be put in. Somebody has to look at it on the page of this system.` }, repeatMs: DAY_MS });
    }
  }
  for (const [windowKey, codes] of overdueWindows) {
    const expectedMs = Math.min(...codes.map((code) => toMs(entryOf(switches, code).expectedEndAt)));
    const late = nowMs - expectedMs < TIMER_SLACK_MS * 5 ? "the expected end is now" : `${sayMinutes(nowMs - expectedMs)} past the expected end`;
    found.push({ notice: { key: `overdue:${windowKey}`, system: codes.map(nameSystem).join(", "), what: `still under maintenance, ${late}. Open it on the Maintenance page when the work is done, or give it more time there.` }, repeatMs: REPEAT_MS });
  }
  for (const plan of plans) {
    const aheadMs = toMs(plan.startsAt) - nowMs;
    const wasSavedBefore = (leadMs: number) => toMs(plan.savedAt) < toMs(plan.startsAt) - leadMs;
    const lead = aheadMs <= 0 || plan.heldBackAt ? null : aheadMs <= HOUR_MS ? { name: "hour", ms: HOUR_MS } : aheadMs <= DAY_MS ? { name: "day", ms: DAY_MS } : null;
    if (!lead || !wasSavedBefore(lead.ms)) continue;
    const refusal = refuseCodes(checks, plan.codes);
    const warning = refusal ? ` It will not start unless this is put right: ${refusal}` : "";
    found.push({ notice: { key: `plan:${plan.id}:${plan.startsAt}:${lead.name}`, system: namePlan(plan), what: `${sayReminder(plan, nowMs)}${warning}` }, repeatMs: Infinity });
  }
  return found.filter(({ notice, repeatMs }) => !(notice.key in told) || nowMs - told[notice.key]! >= repeatMs - TIMER_SLACK_MS).map(({ notice }) => notice);
}
