import { Check, Circle, Loader2 } from "lucide-react";
import { Alert } from "./Alert";
import type { MaintenanceSystem } from "./maintenance-api";
import { sayLength, sayTime } from "./maintenance-times";
import type { SystemAction } from "./SystemRow";

const SAFE_AFTER_MS = 2 * 60_000;
const toMs = (iso: string | null) => (iso ? Date.parse(iso) : 0);

function listSteps(system: MaintenanceSystem, nowMs: number): { label: string; isDone: boolean }[] {
  const earliest = new Date(toMs(system.serverClosesAt) + SAFE_AFTER_MS).toISOString();
  return [
    { label: "Staff see the warning", isDone: system.isWarned },
    { label: `Closed to everyone (${sayTime(system.serverClosesAt, nowMs)})`, isDone: nowMs >= toMs(system.serverClosesAt) },
    { label: "The system says it is closed", isDone: system.isConfirmed },
    { label: `Safe to start, not before ${sayTime(earliest, nowMs)}`, isDone: false },
  ];
}

function sayEnd(system: MaintenanceSystem, nowMs: number): string {
  const end = sayTime(system.expectedEndAt, nowMs);
  return system.opensItself ? `Opens by itself at ${end}.` : `Should be open again at ${end}. It stays closed until you open it.`;
}

type Props = { system: MaintenanceSystem; nowMs: number; isOwner: boolean; onAct: (action: SystemAction, system: MaintenanceSystem) => void };

export function RunningPanel({ system, nowMs, isOwner, onAct }: Props) {
  const isStarted = toMs(system.startsAt) <= nowMs;
  const lateMs = nowMs - toMs(system.expectedEndAt);
  const isLate = lateMs > 0 && !system.blockedByName && !system.isOpening && !system.waitsForName && !system.couldNotOpen;
  const steps = system.isSafe || system.waitsForName || system.isForcedOpen ? [] : listSteps(system, nowMs);
  const nextStep = steps.findIndex((step) => !step.isDone);
  const mayPress = isOwner && !system.follows;
  const secondary = (action: SystemAction, label: string) => (
    <button type="button" className="btn-default min-h-11" onClick={() => onAct(action, system)}>{label}</button>
  );
  const alerts = (
    <>
      {system.couldNotOpen && !system.waitsForName && !system.blockedByName && <Alert tone="red"><b>Did not open at {sayTime(system.couldNotOpen.at, nowMs)}: {system.couldNotOpen.why}.</b> It stays closed until you press Open again.</Alert>}
      {system.isOpening && !system.waitsForName && <Alert tone="orange">The time is up. Checking that the system and its database answer, then it opens.</Alert>}
      {system.waitsForName && <Alert tone="orange">Opens by itself once {system.waitsForName} says it is open. They use the same database.</Alert>}
      {isLate && <Alert tone="red">{sayLength(lateMs)} longer than planned.</Alert>}
      {isStarted && !system.blockedByName && system.isConfirmed && !system.isSafe && system.openStill.length > 0 && <Alert tone="red">Not safe yet: {system.openStill.join(", ")} has not said it is closed.</Alert>}
      {!system.isJoined && <Alert tone="red">This system does not say that it has the switch turned on. Staff may still be able to work there.</Alert>}
      {system.isJoined && !system.isAnswering && system.checkedAt && <Alert tone="orange">The system gives no answer right now, last asked at {sayTime(system.checkedAt, nowMs)}.</Alert>}
      {system.held > 0 && <Alert tone="orange">{system.held} waiting {system.held === 1 ? "message" : "messages"} from outside. They go in after it opens.</Alert>}
      {system.isConfirmed && !system.hasCounts && <Alert tone="orange">The waiting messages could not be counted just now.</Alert>}
    </>
  );
  // What closed along shows its steps and buttons once, on the line of the system it follows.
  if (system.blockedByName) return <div className="mt-3 space-y-2 empty:hidden">{alerts}</div>;
  return (
    <div className="mt-3 rounded-lg bg-surface-2 p-3.5">
      {system.isSafe && <strong className="text-body-lg text-loz-green-ink">Safe to start</strong>}
      {steps.length > 0 && (
        <ol className="space-y-1.5" aria-label="Steps">
          {steps.map((step, i) => (
            <li key={step.label} className={`flex items-start gap-2 text-body ${step.isDone ? "text-ink" : "text-ink-subtle"}`}>
              {step.isDone ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-loz-green-ink" aria-label="Done" /> : i === nextStep ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" aria-label="Waiting" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0" aria-label="Not yet" />}
              <span>{step.label}</span>
            </li>
          ))}
        </ol>
      )}
      <p className={`text-body text-ink ${steps.length ? "mt-2.5" : ""}`}>
        {!system.waitsForName && !system.couldNotOpen && sayEnd(system, nowMs)}
        {system.closedBy && <span className="text-ink-subtle"> Started by {system.closedBy}.</span>}
      </p>

      <div className="mt-2 space-y-2 empty:hidden">{alerts}</div>

      {mayPress && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn-primary min-h-11" onClick={() => onAct("reopen", system)}>
            {system.waitsForName ? "Open it now" : isStarted ? "Open again" : "Stop, keep it open"}
          </button>
          {!system.waitsForName && (
            <>
              {secondary("more", "30 minutes more")}
              {secondary("change-end", "Change end time")}
              {system.opensItself ? secondary("keep-closed", "Keep it closed") : lateMs < 0 && secondary("open-itself", "Open by itself")}
              {secondary("tester-code", system.hasTesterCode ? "New tester code" : "Tester code")}
            </>
          )}
        </div>
      )}
    </div>
  );
}
