import type { MaintenanceSystem } from "./maintenance-api";

type Props = { systems: MaintenanceSystem[]; codes: string[]; isStartingNow: boolean; onChange: (codes: string[]) => void };

function sayWhyNot(system: MaintenanceSystem, isStartingNow: boolean): string | null {
  if (!system.isJoined) return "Not covered yet";
  if (system.notReady) return "Not ready";
  return isStartingNow && system.isOn ? "Closed now" : null;
}

export function SystemPicks({ systems, codes, isStartingNow, onChange }: Props) {
  const chosenNames = systems.filter((system) => codes.includes(system.code)).map((system) => system.name);
  const isTaken = (system: MaintenanceSystem) => chosenNames.includes(system.sharesWithName ?? "") || chosenNames.includes(system.followsName ?? "");
  const flip = (system: MaintenanceSystem) => {
    if (codes.includes(system.code)) return onChange(codes.filter((code) => code !== system.code));
    // What closes along with it is not chosen a second time.
    const alongCodes = systems.filter((other) => other.sharesWithName === system.name).map((other) => other.code);
    onChange([...codes.filter((code) => !alongCodes.includes(code)), system.code]);
  };
  // A test copy only shows once one of them has the switch.
  const pickable = systems.filter((system) => !system.isTest || system.isJoined);
  const unready = pickable.filter((system) => !system.follows && system.isJoined && system.notReady);
  const testCopies = pickable.filter((system) => system.isTest);
  const drawPicks = (shown: MaintenanceSystem[]) => (
    <div className="mt-1 flex flex-wrap gap-2">
      {shown.map((system) => {
        const isAlong = isTaken(system);
        const whyNot = system.follows || isAlong ? null : sayWhyNot(system, isStartingNow);
        const isLocked = system.follows !== null || isAlong || (whyNot !== null && !codes.includes(system.code));
        const isChosen = isAlong || codes.includes(system.code);
        return (
          <label key={system.code} className={`flex min-h-11 items-center gap-2 rounded-md border px-3 ${isChosen ? "border-primary bg-surface-2" : "border-line"} ${isLocked ? "cursor-not-allowed text-ink-subtle" : "cursor-pointer"}`}>
            <input type="checkbox" className="h-[18px] w-[18px] shrink-0" checked={isChosen} disabled={isLocked} onChange={() => flip(system)} />
            <span>{system.name}{(system.follows || isAlong) && <span className="block text-meta">With {system.followsName ?? system.sharesWithName}</span>}{whyNot && <span className="block text-meta">{whyNot}</span>}</span>
          </label>
        );
      })}
    </div>
  );
  return (
    <fieldset className="min-w-0">
      <legend className="text-meta font-semibold text-ink-subtle">Which systems</legend>
      {drawPicks(pickable.filter((system) => !system.isTest))}
      {testCopies.length > 0 && (
        <details className="mt-1" open={testCopies.some((system) => codes.includes(system.code)) || undefined}>
          <summary className="min-h-11 cursor-pointer py-2.5 text-meta font-semibold">Test copies</summary>
          {drawPicks(testCopies)}
        </details>
      )}
      {unready.map((system) => <p key={system.code} className="mt-2 text-meta text-loz-orange-ink">{system.notReady!.name} is not ready to be closed. {system.notReady!.missing.join(" ")}</p>)}
    </fieldset>
  );
}
