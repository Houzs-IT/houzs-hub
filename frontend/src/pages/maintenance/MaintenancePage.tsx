import { useCallback, useEffect, useState } from "react";
import { api, json } from "../../api/client";
import { fmtDateTime } from "../../lib/format";
import { usePoll } from "../../lib/use-poll";
import { CloseDialog } from "./CloseDialog";
import type { MaintenanceOverview, MaintenanceSystem } from "./maintenance-api";
import { MaintenanceHistory } from "./MaintenanceHistory";
import { ShownCode } from "./ShownCode";
import { SwitchDialog } from "./SwitchDialog";
import { SystemCard, type SwitchAction } from "./SystemCard";

// Somebody is watching the steps of a change for a few minutes; the rest of the time once a minute is enough.
const WATCHING_MS = 5_000;
const RESTING_MS = 60_000;

type Pressed = { action: SwitchAction; systems: MaintenanceSystem[]; isAll: boolean } | { action: "emergency-code" };
type Shown = { kind: "tester" | "emergency"; code: string };

const CODE_WORDS = {
  tester: { title: "Tester code for this maintenance", advice: "Shown only once. Somebody who has to test while it is closed presses Tester on the notice, types this code and signs in as usual." },
  emergency: { title: "Emergency code", advice: "Shown only once. Keep it outside the hub, on paper or in a password manager. It opens a closed system when nobody can sign in here." },
};

const isChanging = (system: MaintenanceSystem) => system.isOn || (system.changedAt > 0 && !system.isConfirmed && system.isJoined);

export default function MaintenancePage() {
  const [overview, setOverview] = useState<MaintenanceOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pressed, setPressed] = useState<Pressed | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [changes, setChanges] = useState(0);

  const load = useCallback(() => {
    api<MaintenanceOverview>("/maintenance")
      .then((answer) => {
        setOverview(answer);
        setError(null);
      })
      .catch((failure: Error) => setError(failure.message));
  }, []);
  useEffect(load, [load, changes]);
  usePoll(load, overview?.systems.some(isChanging) ? WATCHING_MS : RESTING_MS);

  const noteChange = () => setChanges((count) => count + 1);
  const send = async (path: string, body: object) => {
    const answer = await api<{ testerCode?: string; emergencyCode?: string }>(`/maintenance/${path}`, json("POST", body));
    if (answer.testerCode) setShown({ kind: "tester", code: answer.testerCode });
    if (answer.emergencyCode) setShown({ kind: "emergency", code: answer.emergencyCode });
    noteChange();
  };
  const act = (action: SwitchAction, system: MaintenanceSystem) => setPressed({ action, systems: [system], isAll: false });

  const nowMs = overview ? Date.parse(overview.now) : 0;
  const isOwner = Boolean(overview?.isOwner);
  const live = overview?.systems.filter((system) => !system.isTest) ?? [];
  // What needs somebody comes first.
  const liveInOrder = [...live].sort((left, right) => Number(isChanging(right) || right.failed > 0) - Number(isChanging(left) || left.failed > 0));
  const testCopies = overview?.systems.filter((system) => system.isTest && (system.isJoined || system.isOn)) ?? [];
  const switchable = live.filter((system) => system.isJoined && !system.follows);
  const unrehearsed = switchable.filter((system) => !system.rehearsedAt);
  const closed = live.filter((system) => system.isOn && !system.follows);
  const mayCloseAll = switchable.length > 0 && unrehearsed.length === 0 && closed.length === 0;
  const dialogProps = { asksForCode: Boolean(overview?.asksForCode), onClose: () => setPressed(null) };

  const drawCards = (systems: MaintenanceSystem[]) => (
    <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
      {systems.map((system) => (
        <SystemCard key={system.code} system={system} nowMs={nowMs} isOwner={isOwner} onAct={act} />
      ))}
    </div>
  );

  return (
    <div className="h-full overflow-auto px-4 py-6 md:px-8">
      <div className="eyebrow">Houzs Hub · Admin</div>
      <h1 className="mt-1 text-display font-extrabold tracking-tight text-ink">Maintenance / 系统维护</h1>
      {overview && (
        <p role="status" className="mt-1 text-body text-ink-subtle">
          {closed.length ? `Closed or closing now: ${closed.map((system) => system.name).join(", ")}.` : "No system is closed."}
          {!isOwner && " You can look, but not switch."}
        </p>
      )}
      {error && <div role="alert" className="mt-4 rounded bg-loz-red px-3 py-2 text-body text-loz-red-ink">{error}</div>}
      {!overview && !error && <div className="py-16 text-center text-body text-ink-subtle">Loading...</div>}
      {shown && <ShownCode {...CODE_WORDS[shown.kind]} code={shown.code} onDone={() => setShown(null)} />}

      {overview && drawCards(liveInOrder)}
      {testCopies.length > 0 && (
        <details className="mt-5">
          <summary className="min-h-10 cursor-pointer py-2.5 text-body font-semibold text-ink">Test copies ({testCopies.length})</summary>
          {drawCards(testCopies)}
        </details>
      )}

      {overview && isOwner && (
        <section className="card mt-6 p-4" aria-label="All systems">
          <h2 className="text-body-lg font-semibold text-ink">All systems</h2>
          <p className="mt-1 text-body text-ink-subtle">
            {closed.length > 0
              ? "Open what is closed first, then all systems can be closed together."
              : mayCloseAll
                ? "Closes every covered system in one press."
                : switchable.length
                  ? `Works once each system was closed and opened by itself. Still to try: ${unrehearsed.map((system) => system.name).join(", ")}.`
                  : "Works once the systems have the switch and were each tried."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="btn-default min-h-10" disabled={!mayCloseAll} onClick={() => setPressed({ action: "close", systems: switchable, isAll: true })}>Close all systems</button>
            {closed.length > 1 && <button className="btn-primary min-h-10" onClick={() => setPressed({ action: "reopen", systems: closed, isAll: true })}>Open all again</button>}
          </div>
        </section>
      )}
      {overview && isOwner && (
        <section className="card mt-3 p-4" aria-label="Emergency code">
          <h2 className="text-body-lg font-semibold text-ink">Emergency code</h2>
          <p className="mt-1 text-body text-ink-subtle">
            {overview.emergency ? `Made ${fmtDateTime(overview.emergency.madeAt)} by ${overview.emergency.madeBy}. A new one replaces it.` : "There is none yet. Make one before you close a system for the first time."} It opens a system at{" "}
            <a href="/maintenance/emergency" className="break-all font-semibold text-primary underline">{location.host}/maintenance/emergency</a> when nobody can sign in here.
          </p>
          <button className="btn-default mt-3 min-h-10" onClick={() => setPressed({ action: "emergency-code" })}>{overview.emergency ? "Make a new code" : "Make the code"}</button>
        </section>
      )}
      {overview && <MaintenanceHistory version={changes} />}

      {pressed?.action === "close" && (
        <CloseDialog
          {...dialogProps}
          systems={pressed.systems}
          isAll={pressed.isAll}
          onClosed={(code) => {
            setShown({ kind: "tester", code });
            noteChange();
          }}
        />
      )}
      {pressed?.action === "reopen" && (
        <SwitchDialog {...dialogProps} title={`Open ${pressed.systems.map((system) => system.name).join(", ")} again`} submitLabel="Open again" onSend={(proof) => send("reopen", { systems: pressed.systems.map((system) => system.code), ...proof })}>
          <p>Staff can work again within a minute. Only do this when the work is done, or has not started.</p>
          {pressed.systems.some((system) => system.code.startsWith("HC")) && <p className="text-meta text-ink-subtle">Houzs Connect opens by itself a moment later, once Houzs ERP says it is open.</p>}
        </SwitchDialog>
      )}
      {pressed?.action === "tester-code" && (
        <SwitchDialog {...dialogProps} title="New tester code" submitLabel="Make a new code" onSend={(proof) => send("tester-code", { windowId: pressed.systems[0]!.windowId, ...proof })}>
          <p>The code made before stops working.</p>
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
