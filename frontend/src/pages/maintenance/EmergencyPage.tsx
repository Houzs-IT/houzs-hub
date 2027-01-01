import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import AuthShell from "../account/AuthShell";
import { nameCode } from "./maintenance-api";
import { sayTime } from "./maintenance-times";

type State = { now: string; systems: Record<string, { on: boolean; startsAt: string | null }> };
const NO_ANSWER = "No answer came back. Check your internet connection and try again.";

// For the day nobody can sign in to the hub: it opens a closed system and can do nothing else.
export default function EmergencyPage() {
  const [state, setState] = useState<State | null>(null);
  const [left, setLeft] = useState<string[]>([]);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<string[] | null>(null);

  const load = useCallback(async () => {
    const response = await fetch("/api/system-upgrade/state", { cache: "no-store" }).catch(() => null);
    setState(response?.ok ? ((await response.json().catch(() => null)) as State | null) : null);
  }, []);
  useEffect(() => void load(), [load]);

  const closed = Object.entries(state?.systems ?? {}).filter(([, system]) => system.on);
  const chosen = closed.map(([systemCode]) => systemCode).filter((systemCode) => !left.includes(systemCode));

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setOpened(null);
    try {
      const systems = !left.length ? "all" : chosen;
      const response = await fetch("/api/system-upgrade/emergency", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, systems }) });
      const answer = (await response.json().catch(() => ({}))) as { opened?: string[]; error?: string };
      if (response.ok && answer.opened) setOpened(answer.opened);
      else setError(answer.error ?? NO_ANSWER);
    } catch {
      setError(NO_ANSWER);
    }
    await load();
    setBusy(false);
  };
  const toggle = (systemCode: string) => setLeft(left.includes(systemCode) ? left.filter((leftCode) => leftCode !== systemCode) : [...left, systemCode]);

  return (
    <AuthShell>
      <form onSubmit={handleSubmit} className="rounded-xl border border-line bg-surface p-6 shadow-stone">
        <h1 className="text-heading font-bold text-ink">Open a closed system</h1>
        <p className="mt-1 text-body text-ink-subtle">For when nobody can sign in to the hub. This page can only open a system, never close one.</p>
        {opened && (
          <p role="status" className="mt-4 rounded-md bg-loz-green px-3 py-2 text-body text-loz-green-ink">
            Done: {opened.map(nameCode).join(", ")}. {closed.length > 0 && `Still waiting: ${closed.map(([systemCode]) => nameCode(systemCode)).join(", ")}. If it does not open in two minutes, press the button once more.`}
          </p>
        )}
        {state && !closed.length && !opened && <p role="status" className="mt-4 rounded-md bg-loz-green px-3 py-2 text-body text-loz-green-ink">No system is closed.</p>}
        {!state && <p className="mt-4 rounded-md bg-loz-orange px-3 py-2 text-body text-loz-orange-ink">The hub did not say which systems are closed. The button below opens all of them.</p>}
        {closed.length > 0 && (
          <fieldset className="mt-4">
            <legend className="text-meta font-semibold text-ink-subtle">Closed now</legend>
            {closed.map(([systemCode, system]) => (
              <label key={systemCode} className="mt-1 flex min-h-10 cursor-pointer items-center gap-2.5 text-body text-ink">
                <input type="checkbox" className="h-5 w-5" checked={!left.includes(systemCode)} onChange={() => toggle(systemCode)} />
                <span>{nameCode(systemCode)} <span className="text-ink-subtle">since {sayTime(system.startsAt, Date.parse(state!.now))}</span></span>
              </label>
            ))}
          </fieldset>
        )}
        <label className="mt-4 block text-meta font-semibold text-ink-subtle">
          Emergency code
          <input className="input mt-1 w-full font-docno" autoComplete="off" autoCapitalize="characters" spellCheck={false} required value={code} onChange={(event) => setCode(event.target.value)} />
        </label>
        {error && <p role="alert" className="mt-4 rounded-md bg-loz-red px-3 py-2 text-meta font-medium text-loz-red-ink">{error}</p>}
        <button className="btn-primary mt-5 min-h-10 w-full" disabled={busy || (state !== null && !chosen.length)}>
          {busy ? "One moment..." : "Open again"}
        </button>
        <Link to="/maintenance" className="tap mt-3 block text-center text-meta text-ink-subtle underline hover:text-ink">Sign in and use the Maintenance page</Link>
      </form>
    </AuthShell>
  );
}
