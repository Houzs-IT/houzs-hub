import { DurableObject } from "cloudflare:workers";
import type { Env } from "./types";
import { checkOne } from "./services/health";
import { askDatabase } from "./services/health/database-check";
import { askSystem, isDatabaseAnswering } from "./services/maintenance/ask-systems";
import { findBadTimes } from "./services/maintenance/bad-times";
import { listDueNotices, OPENS_SOON_MS, type Notice } from "./services/maintenance/due-notices";
import {
  advancePlans, announcePlans, announceStopped, findOverlap, holdBackPlans, listPlanTimes, LONGEST_MS, namePlan, savePlan, sayOverlap, SHORTEST_MS, warnAgain,
  type Happening, type Kept, type PlanRequest,
} from "./services/maintenance/plan-rules";
import { sayTime } from "./services/maintenance/say-time";
import {
  changeWindow, checkOf, EMPTY_CHECK, entryOf, judgeOpening, listClosedCodes, listOpeningCodes, listPublicState, listQuietCodes, noteAnswers, openWaiting, planClose, planReopen, readAskDelay, toIso, toMs,
  type CloseRequest, type SwitchEntry,
} from "./services/maintenance/switch-rules";
import { findSystem, listCoveredCodes, MAINTENANCE_SYSTEMS, nameSystem } from "./services/maintenance/systems";
import { tellOwners } from "./services/maintenance/tell-owners";

const AT_ONCE_MS = 1_000;
const TELL_AGAIN_MS = 60_000;
const HISTORY_PAGE = 30;
const TRIES_KEPT_MS = 15 * 60_000;
const ADDRESSES_KEPT = 1_000;
const LONGEST_WAIT_MS = 10_000;
const TOLD_KEPT_MS = 7 * 24 * 60 * 60_000;
const MINUTE_MS = 60_000;

export type HistoryEntry = { at: string; action: string; codes: string[]; by: string; byUserId: number | null; startsAt: string | null; expectedEndAt: string | null; note: string; why: string };
type Actor = { id: number | null; name: string };
type Emergency = { hash: string; madeAt: string; madeBy: string };
type Told = Record<string, number>;
type Waiting = { notice: Notice; atMs: number };
type Written = Happening & { by?: Actor };
export type SwitchAnswer = { ok: true; codes: string[] } | { ok: false; error: string };
export type ShownWindow = { code: string; windowId: string };
export type ShownPlan = { id: string; version: number };

const HUB: Actor = { id: null, name: "IT Hub" };
const CHANGED = "This has changed since your page was loaded. Look at it again, then press once more.";
const PLAN_GONE = "That plan has started, was changed or was cancelled. Look at the page again.";
const refuse = (error: string): SwitchAnswer => ({ ok: false, error });

// Everything the switch needs is kept here and not in the database, so it still works while the database is being upgraded.
export class MaintenanceSwitch extends DurableObject<Env> {
  private wrongTries = new Map<string, { count: number; atMs: number }>();

  private async readStored<Stored>(key: string, empty: Stored): Promise<Stored> {
    return (await this.ctx.storage.get<Stored>(key)) ?? empty;
  }

  // What the clock has changed since the last look is settled first, so nobody reads or changes an outdated state.
  private async readKept(nowMs: number): Promise<Kept> {
    const stored: Kept = { switches: await this.readStored("switches", {}), checks: await this.readStored("checks", {}), plans: await this.readStored("plans", []), announced: await this.readStored("announced", {}) };
    const { kept, happenings: missed } = warnAgain(stored, nowMs);
    if (!missed.length && !kept.plans.length && !Object.keys(kept.announced).length) return kept;
    const begun = advancePlans(kept, nowMs);
    const advanced = { kept: begun.kept, happenings: [...missed, ...begun.happenings] };
    if (!advanced.happenings.length && JSON.stringify(advanced.kept.announced) === JSON.stringify(kept.announced)) return kept;
    const skipped = advanced.happenings.filter(({ action }) => action === "plan_skipped");
    const notices = skipped.map((happening) => ({ system: happening.codes.map(nameSystem).join(", "), what: `the maintenance planned for ${sayTime(happening.startsAt!, nowMs)} did not start. ${happening.why} Plan it again if it is still needed.` }));
    const warned = missed.filter(({ action }) => action === "warned_again");
    notices.push(...warned.map((happening) => ({ system: happening.codes.map(nameSystem).join(", "), what: `could not be closed on time. ${happening.why} Staff are warned again, and it closes at ${sayTime(happening.startsAt!, nowMs)}. To stop that, press Stop, keep it open on the Maintenance page.` })));
    await this.commit(advanced.kept, advanced.happenings, nowMs, notices);
    return advanced.kept;
  }

  // One write for everything a press changes, its lines in the history and what the owners have to be told included.
  private async commit(kept: Kept, happenings: Written[], nowMs: number, notices: Omit<Notice, "key">[] = []) {
    const lines = happenings.map(({ by = HUB, action, codes, startsAt = null, expectedEndAt = null, note = "", why = "" }, place): [string, HistoryEntry] => [
      `history:${String(nowMs).padStart(15, "0")}:${place}:${crypto.randomUUID()}`,
      { at: toIso(nowMs), action, codes, by: by.name, byUserId: by.id, startsAt, expectedEndAt, note, why },
    ]);
    const waiting: Record<string, Waiting[]> = notices.length ? { waiting: [...(await this.readStored<Waiting[]>("waiting", [])), ...notices.map((notice) => ({ notice: { ...notice, key: `event:${crypto.randomUUID()}` }, atMs: nowMs }))] } : {};
    await this.ctx.storage.put({ switches: kept.switches, plans: kept.plans, announced: kept.announced, ...waiting, ...Object.fromEntries(lines) });
    await this.wakeInTime(kept, nowMs);
  }

  // There is only one timer, so it is always set to the nearest thing that still has to happen.
  private async wakeInTime(kept: Kept, nowMs: number, soonest = nowMs + AT_ONCE_MS) {
    const waiting = await this.readStored<Waiting[]>("waiting", []);
    const times = [
      ...listPlanTimes(kept.plans, nowMs),
      ...Object.keys(kept.switches).flatMap((code) => {
        const entry = entryOf(kept.switches, code);
        const askDelayMs = readAskDelay(entry, checkOf(kept.checks, code), nowMs);
        const ends = entry.on ? [toMs(entry.expectedEndAt) - OPENS_SOON_MS, toMs(entry.expectedEndAt)].filter((atMs) => atMs > nowMs) : [];
        const isNew = nowMs - entry.changedAt < AT_ONCE_MS;
        return [...ends, ...(askDelayMs === null ? [] : [nowMs + (isNew ? AT_ONCE_MS : askDelayMs)])];
      }),
      ...waiting.map(({ atMs }) => (nowMs - atMs < AT_ONCE_MS ? nowMs + AT_ONCE_MS : nowMs + TELL_AGAIN_MS)),
    ];
    if (times.length) await this.ctx.storage.setAlarm(Math.max(soonest, Math.min(...times)));
    else await this.ctx.storage.deleteAlarm();
  }

  async readState() {
    const nowMs = Date.now();
    const { switches, announced } = await this.readKept(nowMs);
    return listPublicState(switches, announced, nowMs);
  }

  async readOverview() {
    const { switches, checks, plans } = await this.readKept(Date.now());
    const emergency = await this.ctx.storage.get<Emergency>("emergency");
    return { switches, checks, plans, emergency: emergency ? { madeAt: emergency.madeAt, madeBy: emergency.madeBy } : null };
  }

  async readHistory(before: string | null) {
    const page = await this.ctx.storage.list<HistoryEntry>({ prefix: "history:", reverse: true, limit: HISTORY_PAGE, ...(before ? { end: before } : {}) });
    const keys = [...page.keys()];
    return { entries: [...page.values()], before: keys.length === HISTORY_PAGE ? keys[keys.length - 1]! : null };
  }

  async readHealthCodes(nowMs: number) {
    const { switches } = await this.readKept(nowMs);
    return { quiet: listQuietCodes(switches, nowMs), closed: listClosedCodes(switches, nowMs) };
  }

  private async refuseWithoutEmergencyCode(codes: string[]): Promise<string | null> {
    if (codes.every((code) => findSystem(code)?.isTest) || (await this.ctx.storage.get("emergency"))) return null;
    return "Make the emergency code first, further down on this page. It is the way back in when nobody can sign in here.";
  }

  private refuseBadTimes(codes: string[], startMs: number, endMs: number, isAccepted: boolean): string | null {
    const badTimes = isAccepted ? [] : findBadTimes(codes.flatMap(listCoveredCodes), startMs, endMs);
    return badTimes.length ? `${badTimes.join(" ")} Tick the box to go on anyway.` : null;
  }

  async closeSystems(request: Omit<CloseRequest, "by">, by: Actor, isBadTimeAccepted = false, shownPlan: ShownPlan | null = null): Promise<SwitchAnswer> {
    const nowMs = Date.now();
    const kept = await this.readKept(nowMs);
    const plan = shownPlan ? kept.plans.find(({ id, version }) => id === shownPlan.id && version === shownPlan.version) : undefined;
    if (shownPlan && !plan) return refuse(PLAN_GONE);
    // The same press sent twice, because its first answer was lost.
    if (!plan && Object.keys(kept.switches).some((code) => entryOf(kept.switches, code).windowId === request.windowId)) return refuse("This was pressed already.");
    const plannedLengthMs = plan ? toMs(plan.expectedEndAt) - toMs(plan.startsAt) : 0;
    const wanted: CloseRequest = plan
      ? { codes: plan.codes, isNow: request.isNow, expectedMinutes: plannedLengthMs / MINUTE_MS, note: plan.note, opensItself: plan.opensItself, testerHash: request.testerHash, windowId: request.windowId, by: by.name }
      : { ...request, by: by.name };
    const closing = planClose(kept.switches, kept.checks, kept.announced, wanted, nowMs);
    if ("refusal" in closing) return refuse(closing.refusal);
    const { startsAt, expectedEndAt } = entryOf(closing.switches, wanted.codes[0]!);
    const overlap = findOverlap(kept.plans, wanted.codes, toMs(startsAt), toMs(expectedEndAt), plan?.id ?? null);
    const refusal = (await this.refuseWithoutEmergencyCode(wanted.codes)) ?? (overlap && sayOverlap(overlap, nowMs)) ?? this.refuseBadTimes(wanted.codes, toMs(startsAt), toMs(expectedEndAt), isBadTimeAccepted);
    if (refusal) return refuse(refusal);
    const next = { ...kept, switches: closing.switches, plans: kept.plans.filter(({ id }) => id !== plan?.id) };
    next.announced = announcePlans(next, nowMs);
    await this.commit(next, [{ action: plan ? "plan_started_early" : "closed", codes: closing.changedCodes, by, startsAt: startsAt!, expectedEndAt: expectedEndAt!, note: wanted.note }], nowMs);
    return { ok: true, codes: closing.changedCodes };
  }

  async savePlan(request: Omit<PlanRequest, "by">, shownVersion: number | null, by: Actor, isBadTimeAccepted = false): Promise<SwitchAnswer> {
    const nowMs = Date.now();
    const kept = await this.readKept(nowMs);
    const previous = kept.plans.find(({ id }) => id === request.id) ?? null;
    if (shownVersion === null && previous) return { ok: true, codes: previous.codes };
    if (shownVersion !== null && previous?.version !== shownVersion) return refuse(PLAN_GONE);
    const saved = savePlan(kept, { ...request, by: by.name }, previous, nowMs);
    if ("refusal" in saved) return refuse(saved.refusal);
    const refusal = (await this.refuseWithoutEmergencyCode(request.codes)) ?? this.refuseBadTimes(request.codes, toMs(request.startsAt), toMs(request.expectedEndAt), isBadTimeAccepted);
    if (refusal) return refuse(refusal);
    const { startsAt, expectedEndAt, note, codes } = saved.plan;
    await this.commitPlans({ ...kept, plans: saved.plans }, [{ action: previous ? "plan_changed" : "planned", codes, by, startsAt, expectedEndAt, note }], nowMs);
    return { ok: true, codes };
  }

  // A start that is only minutes away begins in the same step.
  private async commitPlans(kept: Kept, happenings: Written[], nowMs: number) {
    const advanced = advancePlans(kept, nowMs);
    await this.commit(advanced.kept, [...happenings, ...advanced.happenings], nowMs);
  }

  async cancelPlan(shownPlan: ShownPlan, by: Actor): Promise<SwitchAnswer> {
    const nowMs = Date.now();
    const kept = await this.readKept(nowMs);
    const plan = kept.plans.find(({ id, version }) => id === shownPlan.id && version === shownPlan.version);
    if (!plan) return refuse(PLAN_GONE);
    await this.commitPlans({ ...kept, plans: kept.plans.filter(({ id }) => id !== plan.id) }, [{ action: "plan_cancelled", codes: plan.codes, by, startsAt: plan.startsAt, expectedEndAt: plan.expectedEndAt }], nowMs);
    return { ok: true, codes: plan.codes };
  }

  private findShown(kept: Kept, shown: ShownWindow): SwitchEntry | null {
    const entry = entryOf(kept.switches, shown.code);
    return entry.on && entry.windowId === shown.windowId ? entry : null;
  }

  async reopenSystem(shown: ShownWindow, by: Actor): Promise<SwitchAnswer> {
    const nowMs = Date.now();
    const kept = await this.readKept(nowMs);
    if (!this.findShown(kept, shown)) return refuse(CHANGED);
    return this.openCodes(kept, [shown.code], by, "reopened", nowMs);
  }

  private async openCodes(kept: Kept, codes: string[], by: Actor, action: string, nowMs: number, notices: Omit<Notice, "key">[] = []): Promise<SwitchAnswer> {
    const opening = planReopen(kept.switches, kept.checks, kept.announced, codes, by.name, nowMs, action === "opened_itself");
    if ("refusal" in opening) return refuse(opening.refusal);
    // One that waits for another system is not open yet; it gets its own line once it is.
    const openedCodes = opening.changedCodes.filter((code) => !entryOf(opening.switches, code).on);
    const hasStarted = opening.changedCodes.some((code) => toMs(entryOf(kept.switches, code).startsAt) <= nowMs);
    const next = { ...kept, switches: opening.switches };
    next.announced = announcePlans({ ...next, announced: announceStopped(next, kept.switches, openedCodes, nowMs) }, nowMs);
    await this.commit(next, [{ action: action === "reopened" && !hasStarted ? "cancelled" : action, codes: openedCodes, by }], nowMs, notices);
    return { ok: true, codes: openedCodes };
  }

  // Nobody can sign in: what is closed opens, and what is planned for the next day cannot close it again behind their back.
  async reopenInEmergency(codes: string[] | "all"): Promise<(SwitchAnswer & { ok: true; heldBack: number }) | { ok: false; error: string }> {
    const nowMs = Date.now();
    const by = { id: null, name: "Emergency code" };
    const kept = await this.readKept(nowMs);
    const { plans, heldBack } = holdBackPlans(kept.plans, nowMs);
    const held = heldBack.length ? ` Held back, because they start within a day: ${heldBack.map((plan) => `${namePlan(plan)}, ${sayTime(plan.startsAt, nowMs)}`).join("; ")}. Save them again on the Maintenance page if they should still happen.` : "";
    const holding = heldBack.map((plan) => ({ action: "plan_held_back", codes: plan.codes, by, startsAt: plan.startsAt, expectedEndAt: plan.expectedEndAt }));
    const paused = { ...kept, plans };
    paused.announced = announcePlans(paused, nowMs);
    const closedCodes = Object.keys(paused.switches).filter((code) => entryOf(paused.switches, code).on && (codes === "all" || codes.includes(code)));
    const notice = { system: closedCodes.map(nameSystem).join(", ") || "All systems", what: `the emergency code was used.${held}` };
    if (heldBack.length) await this.commit(paused, holding, nowMs, [notice]);
    if (closedCodes.length) {
      const opened = await this.openCodes(paused, closedCodes, by, "emergency_reopened", nowMs, heldBack.length ? [] : [notice]);
      return opened.ok ? { ...opened, heldBack: heldBack.length } : opened;
    }
    if (!heldBack.length) return { ok: false, error: "No system is closed, and no maintenance is planned for the next 24 hours." };
    return { ok: true, codes: [], heldBack: heldBack.length };
  }

  // minutes: that much more, from now or from the expected end, whichever is later.
  async changeEnd(shown: ShownWindow, end: { minutes: number } | { at: string }, by: Actor, isBadTimeAccepted = false): Promise<SwitchAnswer> {
    const nowMs = Date.now();
    const kept = await this.readKept(nowMs);
    const entry = this.findShown(kept, shown);
    if (!entry) return refuse(CHANGED);
    const earliestMs = Math.max(nowMs, toMs(entry.startsAt));
    const endMs = "at" in end ? toMs(end.at) : Math.max(nowMs, toMs(entry.expectedEndAt)) + end.minutes * MINUTE_MS;
    if (!Number.isFinite(endMs) || endMs < earliestMs + SHORTEST_MS - MINUTE_MS) return refuse("The new finish must be at least 5 minutes from now.");
    if (endMs > earliestMs + LONGEST_MS) return refuse("The new finish can be at most 24 hours from now.");
    const codes = Object.keys(kept.switches).filter((code) => entryOf(kept.switches, code).on && entryOf(kept.switches, code).windowId === entry.windowId);
    const overlap = findOverlap(kept.plans, codes, nowMs, endMs, null);
    const addedFromMs = Math.max(nowMs, toMs(entry.expectedEndAt));
    const refusal = (overlap && sayOverlap(overlap, nowMs)) ?? (endMs > addedFromMs ? this.refuseBadTimes(codes, addedFromMs, endMs, isBadTimeAccepted) : null);
    if (refusal) return refuse(refusal);
    const changed = changeWindow(kept.switches, kept.announced, entry.windowId!, { expectedEndAt: toIso(endMs), opening: null, couldNotOpen: null }, nowMs);
    await this.commit({ ...kept, switches: changed.switches }, [{ action: "end_changed", codes: changed.changedCodes, by, expectedEndAt: toIso(endMs) }], nowMs);
    return { ok: true, codes: changed.changedCodes };
  }

  async chooseEnding(shown: ShownWindow, opensItself: boolean, by: Actor): Promise<SwitchAnswer> {
    const nowMs = Date.now();
    const kept = await this.readKept(nowMs);
    const entry = this.findShown(kept, shown);
    if (!entry) return refuse(CHANGED);
    if (opensItself && toMs(entry.expectedEndAt) <= nowMs) return refuse("The expected end has passed. Give it more time first, or open it now.");
    // Keep it closed also counts for one that was only waiting for the other system to open.
    const changed = changeWindow(kept.switches, kept.announced, entry.windowId!, { opensItself, opening: null, couldNotOpen: null, ...(opensItself ? {} : { waitsFor: null }) }, nowMs);
    await this.commit({ ...kept, switches: changed.switches }, [{ action: opensItself ? "will_open_itself" : "will_wait", codes: changed.changedCodes, by }], nowMs);
    return { ok: true, codes: changed.changedCodes };
  }

  async replaceTesterCode(shown: ShownWindow, testerHash: string, by: Actor): Promise<SwitchAnswer> {
    const nowMs = Date.now();
    const kept = await this.readKept(nowMs);
    const entry = this.findShown(kept, shown);
    if (!entry) return refuse(CHANGED);
    const changed = changeWindow(kept.switches, kept.announced, entry.windowId!, { testerHash }, nowMs);
    await this.commit({ ...kept, switches: changed.switches }, [{ action: "tester_code", codes: changed.changedCodes, by }], nowMs);
    return { ok: true, codes: changed.changedCodes };
  }

  async setEmergencyCode(hash: string, by: Actor) {
    const nowMs = Date.now();
    const kept = await this.readKept(nowMs);
    await this.ctx.storage.put<Emergency>("emergency", { hash, madeAt: toIso(nowMs), madeBy: by.name });
    await this.commit(kept, [{ action: "emergency_code", codes: [], by }], nowMs);
  }

  // The right code always works. Only a wrong one has to wait, longer each time, and only from the address it came from.
  async tryEmergencyCode(hash: string, address: string): Promise<{ isRight: boolean; waitMs: number }> {
    const emergency = await this.ctx.storage.get<Emergency>("emergency");
    if (emergency && emergency.hash === hash) return { isRight: true, waitMs: 0 };
    const nowMs = Date.now();
    const earlier = this.wrongTries.get(address);
    const count = earlier && nowMs - earlier.atMs < TRIES_KEPT_MS ? earlier.count + 1 : 1;
    if (this.wrongTries.size >= ADDRESSES_KEPT) this.wrongTries.clear();
    this.wrongTries.set(address, { count, atMs: nowMs });
    return { isRight: false, waitMs: Math.min(LONGEST_WAIT_MS, count * 1_000) };
  }

  isDatabaseAnswering(code: string): Promise<boolean> {
    return isDatabaseAnswering(code, this.env.MAINTENANCE_STATUS_URLS);
  }

  async askAllSystems() {
    await this.askSystems(MAINTENANCE_SYSTEMS.map((system) => system.code));
    await this.openDueSystems();
  }

  private async askSystems(codes: string[]) {
    const answers = await Promise.all(codes.map(async (code) => ({ code, answers: await askSystem(code, this.env.MAINTENANCE_STATUS_URLS) })));
    // Read after the questions: somebody may have pressed a button meanwhile.
    const nowMs = Date.now();
    const kept = await this.readKept(nowMs);
    const checks = { ...kept.checks };
    const happenings: Happening[] = [];
    for (const { code, answers: answered } of answers) {
      if (!answered.length) continue;
      const before = checks[code] ?? EMPTY_CHECK;
      const after = noteAnswers(before, entryOf(kept.switches, code), answered, nowMs);
      checks[code] = after;
      if (before.heldPeak > 0 && after.heldPeak === 0 && !entryOf(kept.switches, code).on) {
        happenings.push({ action: "messages_in", codes: [code], why: after.failed ? `${before.heldPeak} waiting messages were handled, ${after.failed} need a person` : `All ${before.heldPeak} waiting messages are in` });
      }
    }
    await this.ctx.storage.put("checks", checks);
    const opened = openWaiting(kept.switches, checks, kept.announced, nowMs);
    if (opened.openedCodes.length) happenings.push({ action: "opened_after", codes: opened.openedCodes });
    const next = { ...kept, checks, switches: opened.switches };
    if (happenings.length) await this.commit({ ...next, announced: announcePlans(next, nowMs) }, happenings, nowMs);
  }

  private async openDueSystems() {
    const dueCodes = listOpeningCodes((await this.readKept(Date.now())).switches, Date.now());
    for (const code of dueCodes) {
      const [answers, isDatabaseFine] = await Promise.all([askSystem(code, this.env.MAINTENANCE_STATUS_URLS), this.isDatabaseAnswering(code)]);
      const isAnswering = answers.length > 0 && answers.every((answer) => answer.state !== null);
      const nowMs = Date.now();
      const kept = await this.readKept(nowMs);
      if (!listOpeningCodes(kept.switches, nowMs).includes(code)) continue;
      const entry = entryOf(kept.switches, code);
      const { opening, verdict } = judgeOpening(entry, isAnswering && isDatabaseFine, nowMs);
      if (verdict === "open" && !entry.waitsFor) {
        await this.openCodes(kept, [code], HUB, "opened_itself", nowMs);
        continue;
      }
      if (verdict !== "stay") {
        await this.ctx.storage.put("switches", { ...kept.switches, [code]: { ...entry, opening } });
        continue;
      }
      await this.stayClosed(kept, code, isAnswering ? "the database gives no answer" : "the system gives no answer", nowMs);
    }
  }

  private async stayClosed(kept: Kept, code: string, why: string, nowMs: number) {
    const entry = entryOf(kept.switches, code);
    const isLeft = (candidate: string) => entryOf(kept.switches, candidate).on && entryOf(kept.switches, candidate).windowId === entry.windowId;
    const leftCodes = listCoveredCodes(code).filter(isLeft);
    const stays = { opensItself: false, opening: null, waitsFor: null, couldNotOpen: { at: toIso(nowMs), why } };
    const switches = { ...kept.switches, ...Object.fromEntries(leftCodes.map((leftCode) => [leftCode, { ...entryOf(kept.switches, leftCode), ...stays }])) };
    const leaderName = entry.waitsFor ? `${nameSystem(entry.waitsFor)} is open. ` : "";
    const notice = { system: leftCodes.map(nameSystem).join(", "), what: `${leaderName}${nameSystem(code)} did not open by itself at ${sayTime(entry.expectedEndAt!, nowMs)}: ${why}. It stays closed until you open it on the Maintenance page.` };
    await this.commit({ ...kept, switches }, [{ action: "could_not_open", codes: leftCodes, why }], nowMs, [notice]);
  }

  // For the health checks (services/health/ask-from-asia.ts), which use a store of their own name.
  checkPage(url: string) {
    return checkOne(url, null);
  }

  askDatabase(address: string | null, giveUpMs: number) {
    return askDatabase(this.env, address, giveUpMs);
  }

  async alarm() {
    try {
      const nowMs = Date.now();
      const kept = await this.readKept(nowMs);
      const codes = Object.keys(kept.switches).filter((code) => readAskDelay(entryOf(kept.switches, code), checkOf(kept.checks, code), nowMs) !== null);
      if (codes.length) await this.askSystems(codes);
      await this.openDueSystems();
      await this.sendDueNotices();
    } catch (error) {
      console.error("[maintenance]", error);
    }
    const nowMs = Date.now();
    await this.wakeInTime(await this.readKept(nowMs), nowMs, nowMs + AT_ONCE_MS);
  }

  // Marked as told before it is sent, so two runs cannot both send it. What reached nobody waits for the next run.
  async sendDueNotices(): Promise<boolean> {
    const nowMs = Date.now();
    const kept = await this.readKept(nowMs);
    const waiting = await this.readStored<Waiting[]>("waiting", []);
    const told = await this.readStored<Told>("told", {});
    const due = [...waiting.map(({ notice }) => notice), ...listDueNotices(kept, told, nowMs)];
    if (!due.length) return true;
    const recent = Object.fromEntries(Object.entries(told).filter(([, atMs]) => nowMs - atMs < TOLD_KEPT_MS));
    await this.ctx.storage.put({ waiting: [], told: { ...recent, ...Object.fromEntries(due.map((notice) => [notice.key, nowMs])) } });
    if (await tellOwners(this.env, due)) return true;
    const dueKeys = new Set(due.map(({ key }) => key));
    const toldNow = await this.readStored<Told>("told", {});
    await this.ctx.storage.put({ waiting: [...waiting, ...(await this.readStored<Waiting[]>("waiting", []))], told: Object.fromEntries(Object.entries(toldNow).filter(([key]) => !dueKeys.has(key))) });
    return false;
  }
}

export const getMaintenance = (env: Env) => env.MAINTENANCE.get(env.MAINTENANCE.idFromName("hub"), { locationHint: "apac" });
