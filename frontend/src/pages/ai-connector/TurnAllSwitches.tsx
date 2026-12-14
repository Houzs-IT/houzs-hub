import { useRef, useState } from "react";
import { Button } from "./connector-kit";
import type { ActionsState } from "./connector-kit";

// One request flips the main switch and every switch below it; the backend writes all or none.
export default function TurnAllSwitches({ a, busy, onSetAll }: { a: ActionsState; busy: boolean; onSetAll: (enabled: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [turningOn, setTurningOn] = useState(true);
  const allOn = a.enabled && a.list.every((x) => x.enabled);
  const allOff = !a.enabled && a.list.every((x) => !x.enabled);
  const willTurnOn = a.list.filter((x) => !x.enabled);

  const ask = (enabled: boolean) => {
    setTurningOn(enabled);
    dialog.current?.showModal();
  };
  const confirmChoice = () => {
    dialog.current?.close();
    onSetAll(turningOn);
  };

  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="secondary" disabled={busy || allOn} onClick={() => ask(true)}>
        Turn all on
      </Button>
      <Button variant="secondary" disabled={busy || allOff} onClick={() => ask(false)}>
        Turn all off
      </Button>
      <dialog ref={dialog} aria-label={turningOn ? "Turn all AI actions on" : "Turn all AI actions off"} className="card w-[480px] max-w-[calc(100vw-32px)] p-0 text-ink backdrop:bg-black/40">
        <div className="border-b border-line px-5 py-3 text-title font-bold">{turningOn ? "Turn all AI actions on?" : "Turn all AI actions off?"}</div>
        {turningOn ? (
          <div className="max-h-[60dvh] overflow-auto px-5 py-4 text-sm leading-6 text-ink-subtle">
            <p>This turns on:</p>
            <ul className="mt-1 list-disc pl-5 text-ink">
              {!a.enabled && <li>Allow AI actions (the main switch)</li>}
              {willTurnOn.map((x) => (
                <li key={x.key}>{x.label}</li>
              ))}
            </ul>
            <p className="mt-3">High-risk actions still need Approve on this page. Every action still uses the person's own permissions, needs their yes, and counts toward the daily limits.</p>
          </div>
        ) : (
          <p className="px-5 py-4 text-sm leading-6 text-ink-subtle">The main switch and every module switch go off. The AI can then only look things up.</p>
        )}
        <div className="flex justify-end gap-2 px-5 pb-4">
          <button className="btn-default" autoFocus onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button className="btn-primary" onClick={confirmChoice}>
            {turningOn ? "Turn all on" : "Turn all off"}
          </button>
        </div>
      </dialog>
    </div>
  );
}
