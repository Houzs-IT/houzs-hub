import type { ReactNode } from "react";
import { Alert } from "./Alert";
import type { MaintenanceSystem } from "./maintenance-api";
import { sayMoment, sayTime } from "./maintenance-times";
import { RunningPanel } from "./RunningPanel";

export type SystemAction = "start" | "reopen" | "more" | "change-end" | "keep-closed" | "open-itself" | "tester-code";
export const isOpeningUp = (system: MaintenanceSystem): boolean => !system.isOn && system.isJoined && system.changedAt > 0 && !system.isConfirmed;
export const needsSomebody = (system: MaintenanceSystem): boolean => system.isOn || isOpeningUp(system) || system.failed > 0;

function sayLine(system: MaintenanceSystem): string {
  if (system.follows) return `Closes and opens together with ${system.followsName}`;
  if (system.isOn) return system.blockedByName ? `Closed along with ${system.blockedByName}` : "";
  if (!system.isJoined) return "Does not have the switch yet, so it cannot be closed from here";
  const rehearsed = system.rehearsedAt ? `Last closed and opened well: ${sayMoment(system.rehearsedAt)}` : "Never tried yet. Try it at a quiet time first";
  return system.sharesWithName ? `Also closes with ${system.sharesWithName}. ${rehearsed}` : rehearsed;
}

function sayState(system: MaintenanceSystem, nowMs: number): { word: string; tone: string } {
  if (system.isOn) return Date.parse(system.startsAt!) > nowMs ? { word: `Closes at ${sayTime(system.startsAt, nowMs)}`, tone: "text-loz-orange-ink" } : { word: "Maintenance", tone: "text-loz-blue-ink" };
  if (!system.isJoined) return { word: "Not covered yet", tone: "text-ink-subtle" };
  return isOpeningUp(system) ? { word: "Opening", tone: "text-loz-orange-ink" } : { word: "Open", tone: "text-ink" };
}

type Props = { system: MaintenanceSystem; nowMs: number; isOwner: boolean; onAct: (action: SystemAction, system: MaintenanceSystem) => void };

export function SystemRow({ system, nowMs, isOwner, onAct }: Props) {
  const { word, tone } = sayState(system, nowMs);
  const mayPress = isOwner && !system.follows && !system.blockedByName && (system.isOn || (system.isJoined && !system.notReady));
  const notes: ReactNode[] = [];
  if (system.isForcedOpen) notes.push(<Alert tone="red" key="forced">Forced open on its own server{system.forcedOpenUntil && ` until ${sayTime(system.forcedOpenUntil, nowMs)}`}. {system.isOn && "Press Open again here before that ends, or it closes again."}</Alert>);
  if (isOpeningUp(system)) notes.push(<Alert tone="orange" key="opening">Waiting for the system to say it is open.</Alert>);
  if (!system.isOn && !system.follows && system.isJoined && system.notReady) notes.push(<Alert tone="orange" key="ready"><b>{system.notReady.name} is not ready to be closed.</b> {system.notReady.missing.join(" ")}</Alert>);
  if (system.failed > 0) notes.push(<Alert tone="red" key="failed">{system.failed} {system.failed === 1 ? "message" : "messages"} could not be put in. Somebody has to look at {system.failed === 1 ? "it" : "them"}.</Alert>);
  if (!system.isOn && system.held > 0) notes.push(<Alert tone="orange" key="held">{system.held} waiting {system.held === 1 ? "message is" : "messages are"} being put in now.</Alert>);
  return (
    <section className="border-b border-line px-4 py-3 last:border-b-0" aria-label={system.name}>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-body-lg font-semibold text-ink">{system.name}</h3>
          <p className="text-meta text-ink-subtle empty:hidden">{sayLine(system)}</p>
        </div>
        {mayPress ? (
          <button type="button" role="switch" aria-checked={system.isOn} aria-label={`${system.name} maintenance`} className={`flex min-h-11 shrink-0 items-center gap-2.5 text-right text-body font-semibold ${tone}`} onClick={() => onAct(system.isOn ? "reopen" : "start", system)}>
            <span className="max-w-32">{word}</span>
            <span aria-hidden="true" className={`flex h-[30px] w-[52px] shrink-0 items-center rounded-full p-[3px] ${system.isOn ? "justify-end bg-loz-blue-ink" : "bg-ink-subtlest"}`}>
              <span className="h-6 w-6 rounded-full bg-surface" />
            </span>
          </button>
        ) : (
          <span className={`max-w-32 shrink-0 text-right text-body font-semibold ${tone}`}>{word}</span>
        )}
      </div>
      {notes.length > 0 && <div className="mt-3 space-y-2">{notes}</div>}
      {system.isOn && <RunningPanel system={system} nowMs={nowMs} isOwner={isOwner} onAct={onAct} />}
    </section>
  );
}
