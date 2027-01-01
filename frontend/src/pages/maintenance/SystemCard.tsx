import { Check, Circle, Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { fmtDateTime } from "../../lib/format";
import type { MaintenanceSystem } from "./maintenance-api";
import { sayLength, sayTime } from "./maintenance-times";

type Step = { label: string; isDone: boolean };
export type SwitchAction = "close" | "reopen" | "tester-code";

const SAFE_AFTER_MS = 2 * 60_000;
const toMs = (iso: string | null) => (iso ? Date.parse(iso) : 0);

function readPill(system: MaintenanceSystem, nowMs: number): { label: string; tone: string } {
  if (system.isOn) return toMs(system.startsAt) > nowMs ? { label: `Closes at ${sayTime(system.startsAt, nowMs)}`, tone: "bg-loz-orange text-loz-orange-ink" } : { label: "Under maintenance", tone: "bg-loz-blue text-loz-blue-ink" };
  if (!system.isJoined) return { label: "Not covered yet", tone: "bg-loz-grey text-loz-grey-ink" };
  return system.changedAt > 0 && !system.isConfirmed ? { label: "Opening", tone: "bg-loz-orange text-loz-orange-ink" } : { label: "Open", tone: "bg-loz-green text-loz-green-ink" };
}

function listSteps(system: MaintenanceSystem, nowMs: number): Step[] {
  return [
    { label: "Staff see the warning", isDone: system.isWarned },
    { label: `Closed to everyone (${sayTime(system.serverClosesAt, nowMs)})`, isDone: nowMs >= toMs(system.serverClosesAt) },
    { label: "The answers we checked are closed", isDone: system.isConfirmed },
    { label: system.isSafe ? "Safe to start" : `Safe to start, not before ${sayTime(new Date(toMs(system.serverClosesAt) + SAFE_AFTER_MS).toISOString(), nowMs)}`, isDone: system.isSafe },
  ];
}

const Alert = ({ tone, children }: { tone: "red" | "orange"; children: ReactNode }) => (
  <p className={`mt-3 rounded px-3 py-2 text-meta ${tone === "red" ? "bg-loz-red text-loz-red-ink" : "bg-loz-orange text-loz-orange-ink"}`}>{children}</p>
);

export function SystemCard({ system, nowMs, isOwner, onAct }: { system: MaintenanceSystem; nowMs: number; isOwner: boolean; onAct: (action: SwitchAction, system: MaintenanceSystem) => void }) {
  const pill = readPill(system, nowMs);
  const isStarted = system.isOn && toMs(system.startsAt) <= nowMs;
  const lateMs = nowMs - toMs(system.expectedEndAt);
  const steps = system.isOn && !system.waitsForName ? listSteps(system, nowMs) : [];
  const nextStep = steps.findIndex((step) => !step.isDone);
  const isOpening = !system.isOn && system.isJoined && system.changedAt > 0 && !system.isConfirmed;
  const isLate = system.isOn && lateMs > 0;
  return (
    <section className="card flex flex-col p-4" aria-label={system.name}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-body-lg font-semibold text-ink">{system.name}</h3>
        <span className={`pill ${pill.tone}`}>{pill.label}</span>
      </div>

      {system.follows && <p className="mt-2 text-body text-ink-subtle">Closes and opens together with {system.followsName}. It has no switch of its own.</p>}
      {!system.isJoined && !system.isOn && !system.follows && <p className="mt-2 text-body text-ink-subtle">This system does not have the switch yet, so it cannot be closed from here.</p>}

      {system.isOn && (
        <p className="mt-2 text-body text-ink">
          Should be open again at <b>{sayTime(system.expectedEndAt, nowMs)}</b>
          {system.closedBy && <span className="text-ink-subtle">, closed by {system.closedBy}</span>}
        </p>
      )}
      {system.waitsForName && <Alert tone="orange">Opens by itself once {system.waitsForName} says it is open. They use the same database.</Alert>}
      {isLate && <Alert tone="red">{sayLength(lateMs)} longer than planned.{!system.waitsForName && " It does not open by itself."}</Alert>}

      {steps.length > 0 && (
        <ol className="mt-3 space-y-1.5" aria-label="Steps">
          {steps.map((step, i) => (
            <li key={i} className={`flex items-start gap-2 text-body ${step.isDone ? "text-ink" : "text-ink-subtle"}`}>
              {step.isDone ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-loz-green-ink" aria-label="Done" /> : i === nextStep ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" aria-label="Waiting" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0" aria-label="Not yet" />}
              <span className={i === steps.length - 1 && step.isDone ? "font-semibold text-loz-green-ink" : ""}>{step.label}</span>
            </li>
          ))}
        </ol>
      )}
      {isStarted && system.isConfirmed && !system.isSafe && system.openStill.length > 0 && <Alert tone="red">Not safe yet: {system.openStill.join(", ")} has not said it is closed.</Alert>}
      {system.isOn && !system.isJoined && <Alert tone="red">This system does not say that it has the switch turned on. Staff may still be able to work there.</Alert>}
      {system.isOn && system.isJoined && !system.isAnswering && system.checkedAt && <Alert tone="orange">The system gives no answer right now, last asked at {sayTime(system.checkedAt, nowMs)}.</Alert>}

      {system.held > 0 && <Alert tone="orange">{system.held} waiting {system.held === 1 ? "message" : "messages"} from outside. {system.isOn || !system.isConfirmed ? "They go in after it opens." : "They are being put in now."}</Alert>}
      {system.failed > 0 && <Alert tone="red">{system.failed} {system.failed === 1 ? "message" : "messages"} could not be put in. Somebody has to look at {system.failed === 1 ? "it" : "them"}.</Alert>}
      {isOpening && <Alert tone="orange">Waiting for the system to say it is open.</Alert>}

      {!system.isOn && !isOpening && system.isJoined && !system.follows && (
        <p className="mt-2 text-meta text-ink-subtle">{system.rehearsedAt ? `Last closed and opened well: ${fmtDateTime(system.rehearsedAt)}` : "Never tried yet. Try it at a quiet time first."}</p>
      )}

      {isOwner && !system.follows && (system.isOn || system.isJoined) && (
        <div className="mt-auto flex flex-wrap gap-2 pt-3">
          {system.isOn ? (
            <>
              <button className="btn-primary min-h-10 flex-1" onClick={() => onAct("reopen", system)}>
                {system.waitsForName ? "Open it now" : isStarted ? "Open again" : "Stop, keep it open"}
              </button>
              <button className="btn-default min-h-10" onClick={() => onAct("tester-code", system)}>New tester code</button>
            </>
          ) : (
            <button className="btn-default min-h-10 flex-1" onClick={() => onAct("close", system)}>Close for maintenance</button>
          )}
        </div>
      )}
    </section>
  );
}
