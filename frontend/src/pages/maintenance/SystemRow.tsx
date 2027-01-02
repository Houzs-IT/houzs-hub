import type { MaintenanceSystem } from "./maintenance-api";
import { isOpeningUp, SystemNotes } from "./SystemNotes";

export type SystemAction = "start" | "reopen" | "more" | "change-end" | "keep-closed" | "open-itself" | "tester-code";

function sayLine(system: MaintenanceSystem): string {
  if (system.follows) return `Closes with ${system.followsName}`;
  if (!system.isJoined) return "";
  return [system.sharesWithName && `Also closes with ${system.sharesWithName}`, !system.rehearsedAt && "Not tried yet"].filter(Boolean).join(". ");
}

function sayState(system: MaintenanceSystem): { word: string; tone: string } {
  if (!system.isJoined) return { word: "Not covered yet", tone: "text-ink-subtle" };
  return isOpeningUp(system) ? { word: "Opening", tone: "text-loz-orange-ink" } : { word: "Open", tone: "text-ink" };
}

type Props = { system: MaintenanceSystem; nowMs: number; isOwner: boolean; onAct: (action: SystemAction, system: MaintenanceSystem) => void };

// A system that is open. One that is closed or closing has its own card, RunningCard.
export function SystemRow({ system, nowMs, isOwner, onAct }: Props) {
  const { word, tone } = sayState(system);
  const mayPress = isOwner && !system.follows && system.isJoined && !system.notReady;
  return (
    <section className="border-b border-line px-4 py-2 last:border-b-0" aria-label={system.name}>
      <div className="flex min-h-11 items-center justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-body-lg font-semibold text-ink">{system.name}</h3>
          <p className="text-meta text-ink-subtle empty:hidden">{sayLine(system)}</p>
        </div>
        {mayPress ? (
          <button type="button" role="switch" aria-checked={false} aria-label={`${system.name} maintenance`} className={`flex min-h-11 shrink-0 items-center gap-2.5 text-right text-body ${tone}`} onClick={() => onAct("start", system)}>
            {word}
            <span aria-hidden="true" className="flex h-[30px] w-[52px] shrink-0 items-center rounded-full bg-ink-subtlest p-[3px]">
              <span className="h-[24px] w-[24px] rounded-full bg-surface" />
            </span>
          </button>
        ) : (
          <span className={`max-w-32 shrink-0 text-right text-body ${tone}`}>{word}</span>
        )}
      </div>
      <div className="mb-2 mt-1 space-y-2 empty:hidden"><SystemNotes system={system} nowMs={nowMs} /></div>
    </section>
  );
}
