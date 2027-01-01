import { listPlanCodes, type Plan } from "./plan-rules";
import { checkOf, entryOf, findUnready, isConfirmed, SAFE_AFTER_MS, toIso, toMs, type Checks, type Switches } from "./switch-rules";
import { listCoveredCodes, MAINTENANCE_SYSTEMS, nameSystem } from "./systems";

// What the page shows for each system, worked out here so that the page only draws it.
export function buildOverview(switches: Switches, checks: Checks, nowMs: number) {
  return MAINTENANCE_SYSTEMS.map((system) => {
    const entry = entryOf(switches, system.code);
    const check = checkOf(checks, system.code);
    const isAnswering = check.answers.length > 0 && check.answers.every((answer) => answer.state !== null);
    const leader = system.follows ?? system.sharesDatabaseWith;
    // In one press with the system it depends on: neither is safe while the other still answers staff.
    const isWithLeader = leader !== null && entry.on && entryOf(switches, leader).on && entryOf(switches, leader).windowId === entry.windowId;
    const openStill = [...(isWithLeader ? [leader] : []), ...listCoveredCodes(system.code)].filter((code) => !entryOf(switches, code).on || !isConfirmed(entryOf(switches, code), checkOf(checks, code)));
    const safeFromMs = Math.max(toMs(entry.serverClosesAt) + SAFE_AFTER_MS, ...[system.code, ...(isWithLeader ? [leader] : []), ...listCoveredCodes(system.code)].map((code) => checkOf(checks, code).confirmedAt));
    // Waiting to open: the system beside it already works on the same database again.
    const isSafe = entry.on && entry.waitsFor === null && openStill.length === 0 && nowMs >= safeFromMs;
    // Once it was found closed, work may have begun. Losing Safe to start later, as an upgrade can cause, does not change that.
    const mayHaveBegun = entry.on && entry.waitsFor === null && check.closedWindowId === entry.windowId && nowMs >= toMs(entry.serverClosesAt) + SAFE_AFTER_MS;
    const forcedOpen = check.answers.find((answer) => answer.isForcedOpen);
    return {
      code: system.code,
      name: system.name,
      isTest: system.isTest,
      follows: system.follows,
      followsName: system.follows && nameSystem(system.follows),
      sharesWithName: system.sharesDatabaseWith && nameSystem(system.sharesDatabaseWith),
      affects: system.affects,
      // Closing this one leaves these running, because they do not have the switch yet.
      uncovered: listCoveredCodes(system.code).filter((code) => code !== system.code && !checkOf(checks, code).isJoined).map(nameSystem),
      // Closed by itself before this one: it would open together with this one.
      closedAlone: listCoveredCodes(system.code).filter((code) => code !== system.code && entryOf(switches, code).on && !entry.on).map(nameSystem),
      isJoined: check.isJoined,
      notReady: findUnready(checks, [system.code]),
      isForcedOpen: forcedOpen !== undefined,
      forcedOpenUntil: forcedOpen?.forcedOpenUntil ?? null,
      isOn: entry.on,
      windowId: entry.windowId,
      changedAt: entry.changedAt,
      startsAt: entry.startsAt,
      serverClosesAt: entry.serverClosesAt,
      expectedEndAt: entry.expectedEndAt,
      endedAt: entry.endedAt,
      note: entry.note,
      closedBy: entry.closedBy,
      endedBy: entry.endedBy,
      opensItself: entry.opensItself,
      isOpening: entry.opening !== null,
      couldNotOpen: entry.couldNotOpen,
      hasTesterCode: entry.testerHash !== null,
      // Cannot be opened while the system whose database it uses is still closed.
      blockedByName: entry.on && leader !== null && entryOf(switches, leader).on ? nameSystem(leader) : null,
      waitsForName: entry.on && entry.waitsFor ? nameSystem(entry.waitsFor) : null,
      isAnswering,
      isWarned: entry.on && (isConfirmed(entry, check) || (check.answers.length > 0 && check.answers.every((answer) => answer.state === "soon" || answer.state === "closed"))),
      isConfirmed: entry.changedAt > 0 && isConfirmed(entry, check),
      isSafe,
      workSince: mayHaveBegun ? toIso(safeFromMs) : null,
      openStill: entry.on ? openStill.filter((code) => code !== system.code).map(nameSystem) : [],
      checkedAt: check.checkedAt,
      held: check.held,
      failed: check.failed,
      hasCounts: check.hasCounts,
      rehearsedAt: check.rehearsedAt,
    };
  });
}

export const buildPlans = (plans: Plan[]) =>
  plans.map(({ id, version, codes, startsAt, expectedEndAt, noticeDays, announceFrom, note, opensItself, heldBackAt, by }) => ({
    id, version, codes, names: codes.map(nameSystem), alsoCloses: listPlanCodes({ codes }).filter((code) => !codes.includes(code)).map(nameSystem), startsAt, expectedEndAt, noticeDays, announceFrom, note, opensItself, heldBackAt, by,
  }));
