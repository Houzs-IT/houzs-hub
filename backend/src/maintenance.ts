import { DurableObject } from "cloudflare:workers";
import type { Env } from "./types";
import { askSystem } from "./services/maintenance/ask-systems";
import {
  checkOf, EMPTY_CHECK, entryOf, isWorthAsking, listClosedCodes, listDueNotices, listPublicState, listQuietCodes, noteAnswers, openWaiting, planClose, planReopen,
  type Checks, type CloseRequest, type Notice, type Switches,
} from "./services/maintenance/switch-rules";
import { MAINTENANCE_SYSTEMS } from "./services/maintenance/systems";

const ASK_AGAIN_MS = 10_000;
const FIRST_ASK_MS = 1_000;
const HISTORY_PAGE = 30;
const TRIES_KEPT_MS = 15 * 60_000;
const ADDRESSES_KEPT = 1_000;
const LONGEST_WAIT_MS = 10_000;

export type HistoryAction = "closed" | "cancelled" | "reopened" | "opened_after" | "emergency_reopened" | "emergency_code" | "tester_code";
export type HistoryEntry = { at: string; action: HistoryAction; codes: string[]; by: string; byUserId: number | null; startsAt: string | null; expectedEndAt: string | null; note: string };
type Actor = { id: number | null; name: string };
type Emergency = { hash: string; madeAt: string; madeBy: string };
export type SwitchAnswer = { ok: true; codes: string[] } | { ok: false; error: string };

// Everything the switch needs is kept here and not in the database, so it still works while the database is being upgraded.
export class MaintenanceSwitch extends DurableObject<Env> {
  private wrongTries = new Map<string, { count: number; atMs: number }>();

  private readSwitches = async (): Promise<Switches> => (await this.ctx.storage.get<Switches>("switches")) ?? {};
  private readChecks = async (): Promise<Checks> => (await this.ctx.storage.get<Checks>("checks")) ?? {};

  // One write for all systems of a press, its line in the history included.
  private async save(switches: Switches, action: HistoryAction, codes: string[], by: Actor, nowMs: number, details: Partial<HistoryEntry> = {}) {
    const entry: HistoryEntry = { at: new Date(nowMs).toISOString(), action, codes, by: by.name, byUserId: by.id, startsAt: null, expectedEndAt: null, note: "", ...details };
    await this.ctx.storage.put({ switches, [`history:${String(nowMs).padStart(15, "0")}:${crypto.randomUUID()}`]: entry });
  }

  async readState() {
    return listPublicState(await this.readSwitches());
  }

  async readOverview() {
    const emergency = await this.ctx.storage.get<Emergency>("emergency");
    return { switches: await this.readSwitches(), checks: await this.readChecks(), emergency: emergency ? { madeAt: emergency.madeAt, madeBy: emergency.madeBy } : null };
  }

  async readHistory(before: string | null) {
    const page = await this.ctx.storage.list<HistoryEntry>({ prefix: "history:", reverse: true, limit: HISTORY_PAGE, ...(before ? { end: before } : {}) });
    const keys = [...page.keys()];
    return { entries: [...page.values()], before: keys.length === HISTORY_PAGE ? keys[keys.length - 1]! : null };
  }

  async readHealthCodes(nowMs: number) {
    const switches = await this.readSwitches();
    return { quiet: listQuietCodes(switches, nowMs), closed: listClosedCodes(switches, nowMs) };
  }

  async closeSystems(request: Omit<CloseRequest, "by" | "codes"> & { codes: string[] | "all" }, by: Actor): Promise<SwitchAnswer> {
    const nowMs = Date.now();
    const checks = await this.readChecks();
    let codes = request.codes;
    if (codes === "all") {
      const joined = MAINTENANCE_SYSTEMS.filter((system) => !system.isTest && !system.follows && checkOf(checks, system.code).isJoined);
      if (!joined.length || joined.some((system) => !checkOf(checks, system.code).rehearsedAt)) return { ok: false, error: "Every covered system needs its own rehearsal first." };
      codes = joined.map((system) => system.code);
    }
    const planned = planClose(await this.readSwitches(), checks, { ...request, codes, by: by.name }, nowMs);
    if ("refusal" in planned) return { ok: false, error: planned.refusal };
    const { startsAt, expectedEndAt } = entryOf(planned.switches, codes[0]!);
    await this.save(planned.switches, "closed", planned.changedCodes, by, nowMs, { startsAt, expectedEndAt, note: [request.note.en, request.note.zh].filter(Boolean).join(" / ") });
    await this.ctx.storage.setAlarm(nowMs + FIRST_ASK_MS);
    return { ok: true, codes: planned.changedCodes };
  }

  async reopenSystems(codes: string[] | "all", by: Actor, isEmergency = false): Promise<SwitchAnswer> {
    const nowMs = Date.now();
    const switches = await this.readSwitches();
    const wanted = codes === "all" ? Object.keys(switches).filter((code) => entryOf(switches, code).on) : codes;
    const planned = planReopen(switches, await this.readChecks(), wanted, by.name, nowMs);
    if ("refusal" in planned) return { ok: false, error: planned.refusal };
    // One that waits for another system is not open yet; it gets its own line once it is.
    const openedCodes = planned.changedCodes.filter((code) => !entryOf(planned.switches, code).on);
    const hasStarted = planned.changedCodes.some((code) => Date.parse(entryOf(switches, code).startsAt ?? "") <= nowMs);
    await this.save(planned.switches, isEmergency ? "emergency_reopened" : hasStarted ? "reopened" : "cancelled", openedCodes, by, nowMs);
    await this.ctx.storage.setAlarm(nowMs + FIRST_ASK_MS);
    return { ok: true, codes: openedCodes };
  }

  async replaceTesterCode(windowId: string, testerHash: string, by: Actor): Promise<SwitchAnswer> {
    const nowMs = Date.now();
    const switches = await this.readSwitches();
    const codes = Object.keys(switches).filter((code) => entryOf(switches, code).on && entryOf(switches, code).windowId === windowId);
    if (!codes.length) return { ok: false, error: "That system is already open." };
    const changedAt = Math.max(nowMs, ...Object.values(switches).map((entry) => entry.changedAt + 1));
    await this.save({ ...switches, ...Object.fromEntries(codes.map((code) => [code, { ...entryOf(switches, code), testerHash, changedAt }])) }, "tester_code", codes, by, nowMs);
    return { ok: true, codes };
  }

  async setEmergencyCode(hash: string, by: Actor) {
    const nowMs = Date.now();
    await this.ctx.storage.put<Emergency>("emergency", { hash, madeAt: new Date(nowMs).toISOString(), madeBy: by.name });
    await this.save(await this.readSwitches(), "emergency_code", [], by, nowMs);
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

  async askAllSystems() {
    await this.askSystems(MAINTENANCE_SYSTEMS.map((system) => system.code));
  }

  private async askSystems(codes: string[]) {
    const answers = await Promise.all(codes.map(async (code) => ({ code, answers: await askSystem(code, this.env.MAINTENANCE_STATUS_URLS) })));
    // Read after the questions: somebody may have pressed a button meanwhile.
    const nowMs = Date.now();
    const switches = await this.readSwitches();
    const checks = { ...(await this.readChecks()) };
    for (const answered of answers) {
      if (answered.answers.length) checks[answered.code] = noteAnswers(checks[answered.code] ?? EMPTY_CHECK, entryOf(switches, answered.code), answered.answers, nowMs);
    }
    await this.ctx.storage.put("checks", checks);
    const opened = openWaiting(switches, checks, nowMs);
    if (!opened.openedCodes.length) return;
    await this.save(opened.switches, "opened_after", opened.openedCodes, { id: null, name: "IT Hub" }, nowMs);
    await this.ctx.storage.setAlarm(nowMs + FIRST_ASK_MS);
  }

  private async listWaitingCodes(nowMs: number) {
    const [switches, checks] = [await this.readSwitches(), await this.readChecks()];
    return Object.keys(switches).filter((code) => isWorthAsking(entryOf(switches, code), checkOf(checks, code), nowMs));
  }

  async alarm() {
    try {
      const codes = await this.listWaitingCodes(Date.now());
      if (codes.length) await this.askSystems(codes);
    } catch (error) {
      console.error("[maintenance]", error);
    }
    if ((await this.listWaitingCodes(Date.now())).length && (await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + ASK_AGAIN_MS);
  }

  // Marked as told in the same step, so two runs cannot both send it. What could not be sent is handed back.
  async takeDueNotices(): Promise<Notice[]> {
    const nowMs = Date.now();
    const told = (await this.ctx.storage.get<Record<string, number>>("told")) ?? {};
    const due = listDueNotices(await this.readSwitches(), await this.readChecks(), told, nowMs);
    if (!due.length) return [];
    const recent = Object.entries(told).filter(([, atMs]) => nowMs - atMs < 7 * 24 * 60 * 60_000);
    await this.ctx.storage.put("told", { ...Object.fromEntries(recent), ...Object.fromEntries(due.map((notice) => [notice.key, nowMs])) });
    return due;
  }

  async returnNotices(keys: string[]) {
    const told = (await this.ctx.storage.get<Record<string, number>>("told")) ?? {};
    await this.ctx.storage.put("told", Object.fromEntries(Object.entries(told).filter(([key]) => !keys.includes(key))));
  }
}

export const getMaintenance = (env: Env) => env.MAINTENANCE.get(env.MAINTENANCE.idFromName("hub"), { locationHint: "apac" });
