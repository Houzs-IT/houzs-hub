import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import AuthShell from "../account/AuthShell";
import { nameCode } from "./maintenance-api";
import { sayTime } from "./maintenance-times";

type State = { now: string; systems: Record<string, { on: boolean; startsAt: string | null }> };
// A system shows its warning from here on. Anything later is a plan, and staff are still working.
const WARNING_MS = 15 * 60_000;
const NO_ANSWER = "No answer came back. Check your internet connection and try again.";

// For the day nobody can sign in to the hub: it opens a closed system and can do nothing else.
export default function EmergencyPage() {
  const [state, setState] = useState<State | null>(null);
  const [left, setLeft] = useState<string[]>([]);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<{ codes: string[]; heldBack: number } | null>(null);

  const load = useCallback(async () => {
    const response = await fetch("/api/system-upgrade/state", { cache: "no-store" }).catch(() => null);
    setState(response?.ok ? ((await response.json().catch(() => null)) as State | null) : null);
  }, []);
  useEffect(() => void load(), [load]);

  const on = Object.entries(state?.systems ?? {}).filter(([, system]) => system.on);
  const closed = on.filter(([, system]) => Date.parse(system.startsAt ?? "") <= Date.parse(state!.now) + WARNING_MS);
  const chosen = closed.map(([systemCode]) => systemCode).filter((systemCode) => !left.includes(systemCode));

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setOpened(null);
    const systems = left.length && closed.length ? chosen : "all";
    const response = await fetch("/api/system-upgrade/emergency", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, systems }) }).catch(() => null);
    const answer = ((await response?.json().catch(() => null)) ?? {}) as { opened?: string[]; heldBack?: number; error?: string };
    // First what is closed now, so that the answer below never stands beside an old list.
    await load();
    if (response?.ok && answer.opened) setOpened({ codes: answer.opened, heldBack: answer.heldBack ?? 0 });
    else setError(answer.error ?? NO_ANSWER);
    setBusy(false);
  };
  const toggle = (systemCode: string) => setLeft(left.includes(systemCode) ? left.filter((leftCode) => leftCode !== systemCode) : [...left, systemCode]);

  return (
    <AuthShell>
      <form onSubmit={handleSubmit} className="[&_.input]:min-h-11 rounded-xl border border-line bg-surface p-6 shadow-stone">
        <h1 className="text-heading font-bold text-ink">Open a closed system</h1>
        <p className="mt-1 text-body text-ink-subtle">For when nobody can sign in to the hub. This page can only open a system, never close one. It also holds back what is planned for the next 24 hours, so nothing closes again behind you.</p>
        {opened && (
          <p role="status" className="mt-4 rounded-md bg-loz-green px-3 py-2 text-body text-ink">
            {opened.codes.length > 0 && `Done: ${opened.codes.map(nameCode).join(", ")}. `}
            {opened.heldBack > 0 && `${opened.heldBack} planned ${opened.heldBack === 1 ? "maintenance" : "maintenances"} of the next 24 hours will not start. `}
            {closed.length > 0 && `Still waiting: ${closed.map(([systemCode]) => nameCode(systemCode)).join(", ")}. If it does not open in two minutes, press the button once more.`}
          </p>
        )}
        {state && !closed.length && !opened && <p role="status" className="mt-4 rounded-md bg-loz-green px-3 py-2 text-body text-ink">No system is closed.{on.length > 0 && " Some maintenance is planned. The button below holds back what starts within 24 hours."}</p>}
        {!state && <p className="mt-4 rounded-md bg-loz-orange px-3 py-2 text-body text-loz-orange-ink">The hub did not say which systems are closed. The button below opens all of them.</p>}
        {closed.length > 0 && (
          <fieldset className="mt-4">
            <legend className="text-meta font-semibold text-ink-subtle">Closed now</legend>
            {closed.map(([systemCode, system]) => (
              <label key={systemCode} className="mt-1 flex min-h-11 cursor-pointer items-center gap-2.5 text-body text-ink">
                <input type="checkbox" className="h-5 w-5" checked={!left.includes(systemCode)} onChange={() => toggle(systemCode)} />
                <span>{nameCode(systemCode)} <span className="text-ink-subtle">{Date.parse(system.startsAt ?? "") > Date.parse(state!.now) ? "closes at" : "since"} {sayTime(system.startsAt, Date.parse(state!.now))}</span></span>
              </label>
            ))}
          </fieldset>
        )}
        <label className="mt-4 block text-meta font-semibold text-ink-subtle">
          Emergency code
          <input className="input mt-1 w-full font-docno" autoComplete="off" autoCapitalize="characters" spellCheck={false} required value={code} onChange={(event) => setCode(event.target.value)} />
        </label>
        {error && <p role="alert" className="mt-4 rounded-md bg-loz-red px-3 py-2 text-meta font-medium text-loz-red-ink">{error}</p>}
        <button className="btn-primary mt-5 min-h-11 w-full" disabled={busy || (closed.length > 0 && !chosen.length)}>
          {busy ? "One moment..." : state && !closed.length ? "Hold back what is planned" : "Open again"}
        </button>
        <Link to="/maintenance" className="mt-3 flex min-h-11 items-center justify-center text-center text-meta text-ink-subtle underline hover:text-ink">Sign in and use the Maintenance page</Link>
      </form>
    </AuthShell>
  );
}
