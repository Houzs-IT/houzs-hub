import { useEffect, useRef, useState } from "react";
import { Button, hub } from "./connector-kit";
import type { ActionsState } from "./connector-kit";

const MAIN_SWITCH = "actions_enabled";
const MAIN_LABEL = "Allow AI actions";
const STALE = "The switches changed since you opened this. Check the list again.";

// One request flips the main switch and every switch below it; the backend writes all or none, and refuses (409) when
// the switches it would change are not exactly the ones this dialog listed.
export default function TurnAllSwitches({ a, busy, reload }: { a: ActionsState; busy: boolean; reload: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const reopenAfterReload = useRef(false);
  const [turningOn, setTurningOn] = useState(true);
  const [isWorking, setIsWorking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const switches = [{ key: MAIN_SWITCH, label: MAIN_LABEL, enabled: a.enabled }, ...a.list.map((x) => ({ key: x.key, label: x.name ?? x.label, enabled: x.enabled }))];
  const labelOf = (key: string) => switches.find((x) => x.key === key)?.label ?? key;
  const toChange = switches.filter((x) => x.enabled !== turningOn);
  const allOn = switches.every((x) => x.enabled);
  const allOff = switches.every((x) => !x.enabled);

  useEffect(() => {
    if (!reopenAfterReload.current) return;
    reopenAfterReload.current = false;
    dialog.current?.showModal();
  }, [a]);

  const ask = (enabled: boolean) => {
    setTurningOn(enabled);
    setError(null);
    dialog.current?.showModal();
  };
  const confirmChoice = async () => {
    const expected = toChange.map((x) => x.key);
    dialog.current?.close();
    setIsWorking(true);
    setNotice(null);
    setError(null);
    try {
      const reply = await hub.post<{ changed: string[] }>("/admin/actions/all", { enabled: turningOn, expected });
      setNotice(reply.changed.length ? `Turned ${turningOn ? "on" : "off"}: ${reply.changed.map(labelOf).join(", ")}.` : `Nothing changed: every switch was already ${turningOn ? "on" : "off"}.`);
      reload();
    } catch (caught) {
      if ((caught as { status?: number }).status === 409) {
        reopenAfterReload.current = true;
        setError(STALE);
        reload();
      } else {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      setIsWorking(false);
    }
  };

  return (
    <div className="flex max-w-full flex-col items-end gap-1">
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy || isWorking || allOn} onClick={() => ask(true)}>
          Turn all on
        </Button>
        <Button variant="secondary" disabled={busy || isWorking || allOff} onClick={() => ask(false)}>
          Turn all off
        </Button>
      </div>
      {notice && <p className="text-xs text-ink-subtle">{notice}</p>}
      {error && error !== STALE && (
        <p role="alert" className="text-xs text-err">
          {error}
        </p>
      )}
      <dialog ref={dialog} aria-label={turningOn ? "Turn all AI actions on" : "Turn all AI actions off"} className="card w-[480px] max-w-[calc(100vw-32px)] p-0 text-ink backdrop:bg-black/40">
        <div className="border-b border-line px-5 py-3 text-title font-bold">{turningOn ? "Turn all AI actions on?" : "Turn all AI actions off?"}</div>
        <div className="max-h-[60dvh] overflow-auto px-5 py-4 text-sm leading-6 text-ink-subtle">
          {error === STALE && <p className="mb-3 text-err">{STALE}</p>}
          <p>{turningOn ? "This turns on:" : "This turns off:"}</p>
          <ul className="mt-1 list-disc pl-5 text-ink">
            {toChange.map((x) => (
              <li key={x.key}>{x.label}</li>
            ))}
          </ul>
          {turningOn ? (
            <p className="mt-3">High-risk actions still need Approve on this page. Every action still uses the person's own permissions, needs their yes, and counts toward the daily limits.</p>
          ) : (
            <p className="mt-3">The AI can then only look things up.</p>
          )}
        </div>
        <div className="flex justify-end gap-2 px-5 pb-4">
          <button className="btn-default" autoFocus onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!toChange.length} onClick={confirmChoice}>
            {turningOn ? "Turn all on" : "Turn all off"}
          </button>
        </div>
      </dialog>
    </div>
  );
}
