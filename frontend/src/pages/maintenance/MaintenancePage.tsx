import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, json } from "../../api/client";
import { usePoll } from "../../lib/use-poll";
import { Alert } from "./Alert";
import { EarlyStartDialog } from "./EarlyStartDialog";
import { EndDialog } from "./EndDialog";
import { Fold } from "./Fold";
import type { MaintenanceOverview, MaintenancePlan, MaintenanceSystem } from "./maintenance-api";
import { MaintenanceForm } from "./MaintenanceForm";
import { MaintenanceHistory } from "./MaintenanceHistory";
import { sayMoment, saySpan, sayTime } from "./maintenance-times";
import { PlanList, type PlanAction } from "./PlanList";
import { ReopenNotes } from "./ReopenNotes";
import { ShownCode } from "./ShownCode";
import { RunningCard } from "./RunningCard";
import { SwitchDialog } from "./SwitchDialog";
import { isOpeningUp, needsSomebody } from "./SystemNotes";
import { SystemRow, type SystemAction } from "./SystemRow";

// Somebody is watching the steps of a change for a few minutes; the rest of the time once a minute is enough.
const WATCHING_MS = 5_000;
const RESTING_MS = 60_000;

type Pressed = { action: Exclude<SystemAction, "start">; system: MaintenanceSystem } | { action: "start-plan" | "cancel-plan"; plan: MaintenancePlan } | { action: "emergency-code" };
type Shown = { kind: "tester" | "emergency"; code: string };

const CODE_WORDS = {
  tester: { title: "Tester code for this maintenance", advice: "Shown only once. Somebody who has to test while it is closed presses Tester on the notice, types this code and signs in as usual. A new code works after about 20 seconds." },
  emergency: { title: "Emergency code", advice: "Shown only once. Keep it outside the hub, on paper or in a password manager. It opens a closed system when nobody can sign in here." },
};

export default function MaintenancePage() {
  const [overview, setOverview] = useState<MaintenanceOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pressed, setPressed] = useState<Pressed | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [changes, setChanges] = useState(0);
  const [params, setParams] = useSearchParams();

  const load = useCallback(() => {
    api<MaintenanceOverview>("/maintenance")
      .then((answer) => {
        setOverview(answer);
        setError(null);
      })
      .catch((failure: Error) => setError(failure.message));
  }, []);
  useEffect(load, [load, changes]);
  usePoll(load, overview?.systems.some((system) => system.isOn || isOpeningUp(system)) ? WATCHING_MS : RESTING_MS);

  const showList = () => setParams({});
  const send = async (path: string, body: object) => {
    // Also after a refusal or a lost answer: what is on the page may be out of date.
    const answer = await api<{ testerCode?: string; emergencyCode?: string }>(`/maintenance/${path}`, json("POST", body)).finally(() => setChanges((count) => count + 1));
    if (answer.testerCode) setShown({ kind: "tester", code: answer.testerCode });
    if (answer.emergencyCode) setShown({ kind: "emergency", code: answer.emergencyCode });
  };
  const actOnSystem = (action: SystemAction, system: MaintenanceSystem) => (action === "start" ? setParams({ start: system.code }) : setPressed({ action, system }));
  const actOnPlan = (action: PlanAction, plan: MaintenancePlan) => (action === "change" ? setParams({ plan: plan.id }) : setPressed({ action: action === "start" ? "start-plan" : "cancel-plan", plan }));

  const nowMs = overview ? Date.parse(overview.now) : 0;
  const isOwner = Boolean(overview?.isOwner);
  const live = overview?.systems.filter((system) => !system.isTest) ?? [];
  // What needs somebody comes first.
  const liveInOrder = [...live].sort((left, right) => Number(needsSomebody(right)) - Number(needsSomebody(left)));
  const testCopies = overview?.systems.filter((system) => system.isTest && (system.isJoined || system.isOn)) ?? [];
  const closed = live.filter((system) => system.isOn && !system.follows);
  const dialogProps = { asksForCode: Boolean(overview?.asksForCode), onClose: () => setPressed(null) };
  const windowOf = (system: MaintenanceSystem) => ({ system: system.code, windowId: system.windowId });
  const listWindowCodes = (windowId: string | null) => overview?.systems.filter((system) => system.isOn && system.windowId === windowId).map((system) => system.code) ?? [];
  const listClosingCodes = (plan: MaintenancePlan) => overview?.systems.filter((system) => plan.codes.includes(system.code) || plan.alsoCloses.includes(system.name)).map((system) => system.code) ?? [];

  // Goes up with each press here, and also when somebody else or the clock changed something.
  const historyVersion = [changes, ...(overview?.systems.map((system) => `${system.changedAt}${system.couldNotOpen?.at ?? ""}${system.held}`) ?? []), ...(overview?.plans.map((plan) => `${plan.id}${plan.version}${plan.heldBackAt ?? ""}`) ?? [])].join();
  const planParam = params.get("plan");
  const changedPlan = planParam && planParam !== "new" ? overview?.plans.find((plan) => plan.id === planParam) : undefined;
  const isFormOpen = overview !== null && isOwner && (params.has("start") || planParam === "new" || changedPlan !== undefined);

  const drawSystems = (systems: MaintenanceSystem[], title: string | null) => {
    const running = systems.filter((system) => system.isOn);
    const leading = running.filter((system) => !running.some(({ name }) => name === system.blockedByName));
    const openSystems = systems.filter((system) => !system.isOn);
    return {
      cards: leading.map((system) => <RunningCard key={system.code} system={system} along={running.filter((other) => other.blockedByName === system.name)} nowMs={nowMs} isOwner={isOwner} onAct={actOnSystem} />),
      rows: openSystems.length > 0 && (
        <section className={title ? "mt-6" : "mt-2"} aria-label={title ?? "Test copies"}>
          {title && <h2 className="text-body-lg font-semibold text-ink">{title}</h2>}
          <div className="card mt-2 overflow-hidden">
            {openSystems.map((system) => <SystemRow key={system.code} system={system} nowMs={nowMs} isOwner={isOwner} onAct={actOnSystem} />)}
          </div>
        </section>
      ),
    };
  };
  const liveSystems = drawSystems(liveInOrder, closed.length ? "Other systems" : "Systems");
  const testSystems = drawSystems(testCopies, null);
  // While something is closed, opening it again is the main button, and this one stands beside what is planned.
  const planButton = isOwner && <button type="button" className={`${closed.length ? "btn-default" : "btn-primary"} min-h-11`} onClick={() => setParams({ plan: "new" })}>Plan a time</button>;

  return (
    <div className="h-full overflow-auto px-4 py-6 md:px-8">
      <div className="mx-auto max-w-[920px]">
        {error && <div role="alert" className="mb-4 rounded bg-loz-red px-3 py-2 text-body text-loz-red-ink">{error}</div>}
        {!overview && !error && <div className="py-16 text-center text-body text-ink-subtle">Loading...</div>}
        {shown && <ShownCode {...CODE_WORDS[shown.kind]} code={shown.code} onDone={() => setShown(null)} />}

        {isFormOpen && (
          <MaintenanceForm
            key={params.toString()}
            overview={overview}
            plan={params.has("start") ? null : (changedPlan ?? "new")}
            startCode={params.get("start")}
            onBack={showList}
            onSend={async (path, body) => {
              await send(path, body);
              showList();
            }}
          />
        )}

        {overview && !isFormOpen && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
              <div>
                <h1 className="text-display font-extrabold tracking-tight text-ink">Maintenance</h1>
                <p role="status" className="mt-1 flex items-start gap-2 text-body text-ink">
                  <span aria-hidden="true" className={`mt-[5px] h-2.5 w-2.5 shrink-0 rounded-full ${closed.length ? "bg-loz-orange-ink" : "bg-loz-green-ink"}`} />
                  <span>{closed.length ? `Closed or closing: ${live.filter((system) => system.isOn).map((system) => system.name).join(", ")}.` : "All systems are open."}{!isOwner && " You can look, but not switch."}</span>
                </p>
              </div>
              {!closed.length && planButton}
            </div>
            {isOwner && !overview.emergency && (
              <div className="mt-4">
                <Alert tone="orange">
                  <p><b>Make the emergency code first.</b> Nothing can be closed or planned before there is one.</p>
                  <button type="button" className="btn-default my-2 min-h-11" onClick={() => setPressed({ action: "emergency-code" })}>Make the code</button>
                </Alert>
              </div>
            )}
            {planParam && planParam !== "new" && <div className="mt-4"><Alert tone="orange">That plan has started, was changed or was cancelled.</Alert></div>}

            {liveSystems.cards}
            <section className="mt-6" aria-label="Planned">
              <div className="flex items-center justify-between gap-4">
                <h2 className="text-body-lg font-semibold text-ink">Planned</h2>
                {closed.length > 0 && planButton}
              </div>
              <PlanList plans={overview.plans} nowMs={nowMs} isOwner={isOwner} onAct={actOnPlan} />
            </section>
            {liveSystems.rows}

            <div className="card mt-6 divide-y divide-line overflow-hidden">
              {testCopies.length > 0 && (
                <Fold title="Test copies" hint="To try the switch. Staff do not notice." isOpen={testCopies.some((system) => system.isOn)}>
                  {testSystems.cards}
                  {testSystems.rows}
                </Fold>
              )}
              {isOwner && (
                <Fold title="Emergency code" hint={overview.emergency ? `Made ${sayMoment(overview.emergency.madeAt)}` : "There is none yet"}>
                  <p className="text-body text-ink">
                    It opens a system at <a href="/maintenance/emergency" className="break-all font-semibold text-primary underline">{location.host}/maintenance/emergency</a> when nobody can sign in here.
                    {overview.emergency && ` Made by ${overview.emergency.madeBy}. A new one replaces it.`}
                  </p>
                  {overview.emergency && <button type="button" className="btn-default mt-3 min-h-11" onClick={() => setPressed({ action: "emergency-code" })}>Make a new code</button>}
                </Fold>
              )}
              <Fold title="History" hint="Who closed and opened what, and when">
                <MaintenanceHistory version={historyVersion} />
              </Fold>
            </div>
          </>
        )}
      </div>

      {pressed?.action === "reopen" && (
        <SwitchDialog {...dialogProps} title={Date.parse(pressed.system.startsAt!) > nowMs ? `Stop, keep ${pressed.system.name} open` : `Open ${pressed.system.name} again`} submitLabel={Date.parse(pressed.system.startsAt!) > nowMs ? "Stop" : "Open again"} onSend={(proof) => send("reopen", { ...windowOf(pressed.system), ...proof })}>
          <ReopenNotes system={pressed.system} nowMs={nowMs} />
        </SwitchDialog>
      )}
      {(pressed?.action === "more" || pressed?.action === "change-end") && (
        <EndDialog {...dialogProps} system={pressed.system} closingCodes={listWindowCodes(pressed.system.windowId)} badTimes={overview!.badTimes} isMore={pressed.action === "more"} onSend={(body) => send("change-end", body)} />
      )}
      {(pressed?.action === "keep-closed" || pressed?.action === "open-itself") && (
        <SwitchDialog {...dialogProps} title={pressed.action === "keep-closed" ? `Keep ${pressed.system.name} closed` : `Let ${pressed.system.name} open by itself`} submitLabel={pressed.action === "keep-closed" ? "Keep it closed" : "Open by itself"} onSend={(proof) => send("ending", { ...windowOf(pressed.system), opensItself: pressed.action === "open-itself", ...proof })}>
          <p>{pressed.action === "keep-closed" ? "It no longer opens by itself. It stays closed until you press Open again." : `Opens at ${sayTime(pressed.system.expectedEndAt, nowMs)} even if the work is not finished. Choose this only for work that ends by itself.`}</p>
        </SwitchDialog>
      )}
      {pressed?.action === "tester-code" && (
        <SwitchDialog {...dialogProps} title="Tester code" submitLabel="Make the code" onSend={(proof) => send("tester-code", { ...windowOf(pressed.system), ...proof })}>
          <p>{pressed.system.hasTesterCode ? "The code made before stops working." : "With it somebody can test while the system is closed to everyone else."}</p>
        </SwitchDialog>
      )}
      {pressed?.action === "start-plan" && <EarlyStartDialog {...dialogProps} plan={pressed.plan} closingCodes={listClosingCodes(pressed.plan)} badTimes={overview!.badTimes} onSend={(body) => send("close", body)} />}
      {pressed?.action === "cancel-plan" && (
        <SwitchDialog {...dialogProps} title="Cancel this plan" submitLabel="Cancel the plan" cancelLabel="Keep it" onSend={(proof) => send("cancel-plan", { planId: pressed.plan.id, version: pressed.plan.version, ...proof })}>
          <p><b>{pressed.plan.names.join(", ")}</b>, {saySpan(pressed.plan.startsAt, pressed.plan.expectedEndAt)}.</p>
          <p>{Date.parse(pressed.plan.announceFrom) <= nowMs ? "Staff who were told see that it is cancelled." : "Staff have not been told yet, so they see nothing."}</p>
        </SwitchDialog>
      )}
      {pressed?.action === "emergency-code" && (
        <SwitchDialog {...dialogProps} title="Emergency code" submitLabel="Make the code" onSend={(proof) => send("emergency-code", proof)}>
          <p>A code made before stops working. The new one is shown once, so have somewhere ready to write it down.</p>
        </SwitchDialog>
      )}
    </div>
  );
}
