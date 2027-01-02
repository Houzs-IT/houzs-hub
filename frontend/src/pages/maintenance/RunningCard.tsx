import { Check, Circle, Loader2 } from "lucide-react";
import { Alert } from "./Alert";
import { Fold } from "./Fold";
import type { MaintenanceSystem } from "./maintenance-api";
import { sayLength, sayTime } from "./maintenance-times";
import { SystemNotes } from "./SystemNotes";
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

function sayStage(system: MaintenanceSystem, nowMs: number): { words: string; tone: string } {
  if (system.waitsForName) return { words: `Waiting for ${system.waitsForName}`, tone: "text-loz-orange-ink" };
  if (system.couldNotOpen) return { words: "Did not open", tone: "text-loz-red-ink" };
  if (system.isOpening) return { words: "Opening", tone: "text-loz-orange-ink" };
  if (toMs(system.startsAt) > nowMs) return { words: `Closes at ${sayTime(system.startsAt, nowMs)}`, tone: "text-loz-orange-ink" };
  if (system.isSafe) return { words: "Safe to start", tone: "text-ink" };
  return { words: system.isForcedOpen ? "Maintenance" : "Closing, please wait", tone: "text-loz-orange-ink" };
}

function RunningAlerts({ system, nowMs }: { system: MaintenanceSystem; nowMs: number }) {
  const lateMs = nowMs - toMs(system.expectedEndAt);
  const isLate = lateMs > 0 && !system.blockedByName && !system.isOpening && !system.waitsForName && !system.couldNotOpen;
  return (
    <>
      <SystemNotes system={system} nowMs={nowMs} />
      {system.couldNotOpen && !system.waitsForName && !system.blockedByName && <Alert tone="red"><b>Did not open at {sayTime(system.couldNotOpen.at, nowMs)}: {system.couldNotOpen.why}.</b> It stays closed until you press Open again.</Alert>}
      {system.isOpening && !system.waitsForName && <Alert tone="orange">The time is up. Checking that the system and its database answer, then it opens.</Alert>}
      {system.waitsForName && <Alert tone="orange">Opens by itself once {system.waitsForName} says it is open. They use the same database.</Alert>}
      {isLate && <Alert tone="red">{sayLength(lateMs)} longer than planned.</Alert>}
      {toMs(system.startsAt) <= nowMs && !system.blockedByName && system.isConfirmed && !system.isSafe && system.openStill.length > 0 && <Alert tone="red">Not safe yet: {system.openStill.join(", ")} has not said it is closed.</Alert>}
      {!system.isJoined && <Alert tone="red">This system does not say that it has the switch turned on. Staff may still be able to work there.</Alert>}
      {system.isJoined && !system.isAnswering && system.checkedAt && <Alert tone="orange">The system gives no answer right now, last asked at {sayTime(system.checkedAt, nowMs)}.</Alert>}
      {system.held > 0 && <Alert tone="orange">{system.held} waiting {system.held === 1 ? "message" : "messages"} from outside. They go in after it opens.</Alert>}
      {system.isConfirmed && !system.hasCounts && <Alert tone="orange">The waiting messages could not be counted just now.</Alert>}
    </>
  );
}

type Props = { system: MaintenanceSystem; along: MaintenanceSystem[]; nowMs: number; isOwner: boolean; onAct: (action: SystemAction, system: MaintenanceSystem) => void };

// One maintenance that is running. What closed along with it stands in the same card, because it opens with the same press.
export function RunningCard({ system, along, nowMs, isOwner, onAct }: Props) {
  const isStarted = toMs(system.startsAt) <= nowMs;
  const isOver = toMs(system.expectedEndAt) <= nowMs;
  const steps = system.isSafe || system.waitsForName || system.isForcedOpen ? [] : listSteps(system, nowMs);
  const nextStep = steps.findIndex((step) => !step.isDone);
  const stage = sayStage(system, nowMs);
  const isEndShown = !system.waitsForName && !system.couldNotOpen;
  const mayPress = isOwner && !system.follows;
  const draw = (action: SystemAction, label: string) => (
    <button type="button" className="btn-default min-h-11 max-sm:w-full" onClick={() => onAct(action, system)}>{label}</button>
  );
  return (
    <section className="card mt-4 overflow-hidden" aria-label={system.name}>
      <div className="space-y-4 p-4 sm:p-5">
        <div>
          <h2 className="text-heading font-bold text-ink">{system.name}</h2>
          {along.length > 0 && <p className="text-body text-ink-subtle">With {along.map(({ name }) => name).join(", ")}</p>}
        </div>
        <dl className="flex flex-wrap gap-x-10 gap-y-3">
          <div>
            <dt className="text-meta text-ink-subtle">Now</dt>
            <dd className={`flex items-center gap-2 text-heading-lg font-bold ${stage.tone}`}>
              {stage.words === "Safe to start" && <Check aria-hidden="true" className="h-5 w-5 shrink-0 text-loz-green-ink" />}
              {stage.words}
            </dd>
          </div>
          {isEndShown && (
            <div>
              <dt className="text-meta text-ink-subtle">{system.opensItself ? "Opens by itself at" : isOver ? "Should have been open at" : "Should be open again at"}</dt>
              <dd className="text-heading-lg font-bold text-ink">{sayTime(system.expectedEndAt, nowMs)}</dd>
            </div>
          )}
        </dl>
        {system.isSafe && system.couldNotOpen && <p className="text-body text-ink">Still closed to everyone, so it is safe to work on.</p>}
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
        <div className="space-y-2 empty:hidden"><RunningAlerts system={system} nowMs={nowMs} /></div>
        {along.map((other) => (
          <div key={other.code} className="space-y-2 [&:not(:has(div))]:hidden">
            <h3 className="text-body font-semibold text-ink">{other.name}</h3>
            <RunningAlerts system={other} nowMs={nowMs} />
          </div>
        ))}
        <div>
          {mayPress && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary min-h-11 max-sm:w-full" onClick={() => onAct("reopen", system)}>
                {system.waitsForName ? "Open it now" : isStarted ? "Open again" : "Stop, keep it open"}
              </button>
              {!system.waitsForName && draw("more", "30 minutes more")}
            </div>
          )}
          {isEndShown && !system.opensItself && <p className="mt-2 text-meta text-ink-subtle">It stays closed until {isOwner ? "you open it" : "somebody opens it"}.</p>}
        </div>
      </div>
      {mayPress && !system.waitsForName && (
        <div className="border-t border-line">
          <Fold title="More choices">
            <div className="flex flex-wrap gap-2">
              {draw("change-end", "Change end time")}
              {system.opensItself ? draw("keep-closed", "Keep it closed") : !isOver && draw("open-itself", "Open by itself")}
              {draw("tester-code", system.hasTesterCode ? "New tester code" : "Tester code")}
            </div>
            {system.closedBy && <p className="mt-3 text-meta text-ink-subtle">Started by {system.closedBy}.</p>}
          </Fold>
        </div>
      )}
    </section>
  );
}
