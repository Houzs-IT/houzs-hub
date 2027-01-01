import { checkOf, entryOf, isConfirmed, SAFE_AFTER_MS, type Checks, type Switches } from "./switch-rules";
import { listCoveredCodes, MAINTENANCE_SYSTEMS, nameSystem } from "./systems";

const toMs = (iso: string | null): number => (iso ? Date.parse(iso) : 0);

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
      isJoined: check.isJoined,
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
      waitsForName: entry.on && entry.waitsFor ? nameSystem(entry.waitsFor) : null,
      isAnswering,
      isWarned: entry.on && (isConfirmed(entry, check) || (check.answers.length > 0 && check.answers.every((answer) => answer.state === "soon" || answer.state === "closed"))),
      isConfirmed: entry.changedAt > 0 && isConfirmed(entry, check),
      isSafe: entry.on && openStill.length === 0 && nowMs >= toMs(entry.serverClosesAt) + SAFE_AFTER_MS,
      openStill: entry.on ? openStill.filter((code) => code !== system.code).map(nameSystem) : [],
      checkedAt: check.checkedAt,
      held: check.held,
      failed: check.failed,
      rehearsedAt: check.rehearsedAt,
    };
  });
}
