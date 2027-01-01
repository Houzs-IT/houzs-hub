import { Alert } from "./Alert";
import type { MaintenancePlan } from "./maintenance-api";
import { sayDay, saySpan, sayTime } from "./maintenance-times";

export type PlanAction = "start" | "change" | "cancel";
type Props = { plans: MaintenancePlan[]; nowMs: number; isOwner: boolean; onAct: (action: PlanAction, plan: MaintenancePlan) => void };

export function PlanList({ plans, nowMs, isOwner, onAct }: Props) {
  if (!plans.length) return <p className="mt-2 text-body text-ink-subtle">Nothing planned.</p>;
  return (
    <ul className="mt-2 space-y-2.5">
      {plans.map((plan) => (
        <li key={plan.id} className="card flex flex-wrap items-center gap-x-6 gap-y-3 p-4">
          <div className="min-w-0 flex-[1_1_260px]">
            <div className="text-body-lg font-semibold text-ink">{saySpan(plan.startsAt, plan.expectedEndAt)}</div>
            <div className="text-body text-ink">{plan.names.join(", ")}{plan.alsoCloses.length > 0 && <span className="text-ink-subtle">, with {plan.alsoCloses.join(", ")}</span>}</div>
            {!plan.heldBackAt && (
              <div className="mt-1 text-meta text-ink-subtle">
                Starts by itself. {plan.opensItself ? "Opens by itself." : "Opens when you press."} {Date.parse(plan.announceFrom) <= nowMs ? "Staff have been told." : `Staff are told from ${sayDay(Date.parse(plan.announceFrom))}.`} Planned by {plan.by}.
              </div>
            )}
            {plan.heldBackAt && (
              <div className="mt-2">
                <Alert tone="orange"><b>Held back, it will not start.</b> The emergency code was used at {sayTime(plan.heldBackAt, nowMs)}. Press Change and save it to use it again.</Alert>
              </div>
            )}
          </div>
          {isOwner && (
            <div className="flex flex-wrap gap-2">
              {!plan.heldBackAt && <button type="button" className="btn-default min-h-11" onClick={() => onAct("start", plan)}>Start now</button>}
              <button type="button" className="btn-default min-h-11" onClick={() => onAct("change", plan)}>Change</button>
              <button type="button" className="btn-default min-h-11" onClick={() => onAct("cancel", plan)}>Cancel</button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
