import { useCallback, useEffect, useState } from "react";
import { Bell, Eye } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { goToSignIn } from "../../api/client";
import { NO_ANSWER_TO_READ, NO_ANSWER_TO_WRITE, sayError } from "../../lib/error-words";
import { fetchNoted } from "../../lib/load-failures";

type Sub = { briefEnabled: boolean; briefTime: string; briefDays: "weekdays" | "daily"; alertsEnabled: boolean };
type Sent = { kind: string; day: string; items: number; status: string; note: string; at: string };
type State = { allowed: boolean; saved: boolean; subscription: Sub; thresholds: string[]; schedule: string; recent: Sent[] };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetchNoted(`/api/v1/ai-brief/me${path}`, { credentials: "same-origin", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } }).catch(() => {
    throw new Error(!init?.method || init.method === "GET" ? NO_ANSWER_TO_READ : NO_ANSWER_TO_WRITE);
  });
  const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
  if (response.status === 401) return goToSignIn<T>(payload.code);
  if (!response.ok) throw new Error(sayError(response.status, payload.error));
  return payload as T;
}

const TIMES = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`).filter((t) => t >= "05:00" && t <= "22:00");
const KIND: Record<string, string> = { brief: "Morning brief", brief_test: "Test brief", alert: "Alert" };

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-primary" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>
        <span className="block text-sm font-medium text-ink">{label}</span>
        <span className="block text-body text-ink-subtle">{hint}</span>
      </span>
    </label>
  );
}

export default function AiBriefCard() {
  const [briefState, setBriefState] = useState<State | null>(null);
  const [form, setForm] = useState<Sub | null>(null);
  const [busy, setBusy] = useState<"" | "save" | "preview">("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const loadedState = await call<State>("");
      setBriefState(loadedState);
      setForm(loadedState.subscription);
    } catch (error) {
      setMsg({ ok: false, text: error instanceof Error ? error.message : String(error) });
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const showBrief = useCallback(async () => {
    setBusy("preview");
    setMsg(null);
    try {
      setPreview(await call<{ subject: string; html: string }>("/preview"));
    } catch (error) {
      setMsg({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy("");
    }
  }, []);
  // The "brief is ready" notice links here.
  const [params] = useSearchParams();
  const isBriefAsked = params.get("brief") === "1";
  useEffect(() => {
    if (isBriefAsked) void showBrief();
  }, [isBriefAsked, showBrief]);

  const save = async () => {
    if (!form) return;
    setBusy("save");
    setMsg(null);
    try {
      await call("", { method: "PUT", body: JSON.stringify(form) });
      setMsg({ ok: true, text: form.briefEnabled || form.alertsEnabled ? "Saved. You will be told in your hub notifications." : "Saved. Both are off." });
      await load();
    } catch (error) {
      setMsg({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy("");
    }
  };

  if (!briefState || !form) return msg ? <p className="text-sm text-err">{msg.text}</p> : null;
  if (!briefState.allowed) return null;
  const dirty = JSON.stringify(form) !== JSON.stringify(briefState.subscription) || !briefState.saved;

  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-ink">
            <Bell size={16} className="text-ink-subtle" aria-hidden="true" />
            Brief and alerts from the AI Connector
          </h2>
          <p className="text-body text-ink-subtle">Built as you, from only what your own login can see. Shown in the hub, never emailed. Both are off until you turn them on.</p>
        </div>
      </div>
      <div data-kept={dirty ? undefined : ""} className="flex flex-col gap-4 px-4 py-4 sm:px-5">
        <Toggle checked={form.briefEnabled} onChange={(v) => setForm({ ...form, briefEnabled: v })} label="Morning brief" hint="Your open tickets, urgent tickets nobody has, your meetings today and unread notifications. Monday adds the data gaps." />
        {form.briefEnabled && (
          <div className="ml-7 flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-2">
              <span className="text-ink-subtle">At</span>
              <select className="input" value={form.briefTime} onChange={(event) => setForm({ ...form, briefTime: event.target.value })}>
                {TIMES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </label>
            <span className="text-ink-subtle">Malaysia time,</span>
            <select className="input" value={form.briefDays} onChange={(event) => setForm({ ...form, briefDays: event.target.value as Sub["briefDays"] })} aria-label="Which days">
              <option value="weekdays">Monday to Friday</option>
              <option value="daily">Every day</option>
            </select>
          </div>
        )}
        <Toggle checked={form.alertsEnabled} onChange={(v) => setForm({ ...form, alertsEnabled: v })} label="Urgent alerts" hint="A hub notification when a ticket needs action now (rules below). Each alert at most once a day." />

        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={!!busy || !dirty} onClick={() => void save()}>
            {busy === "save" ? "Saving…" : "Save"}
          </button>
          <button type="button" className="btn-default" disabled={!!busy} onClick={() => void showBrief()}>
            <Eye size={14} aria-hidden="true" />
            {busy === "preview" ? "Building…" : "Show my brief"}
          </button>
        </div>
        {msg && (
          <p role="status" className={msg.ok ? "text-body text-synced" : "text-body text-err"}>
            {msg.text}
          </p>
        )}

        {preview && (
          <div className="rounded-md border border-line">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
              <span className="min-w-0 truncate text-body font-medium text-ink">{preview.subject}</span>
              <button type="button" className="btn-subtle" onClick={() => setPreview(null)}>
                Close
              </button>
            </div>
            {/* The brief as built; sandboxed: no scripts, links open in a new tab. */}
            <iframe title="Brief preview" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={preview.html.replace("<head>", '<head><base target="_blank">')} className="h-[480px] w-full bg-white" />
          </div>
        )}

        <details className="text-body text-ink-subtle">
          <summary className="cursor-pointer text-ink">When alerts and the brief appear</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {briefState.thresholds.map((t) => (
              <li key={t}>{t}</li>
            ))}
            <li>{briefState.schedule}</li>
          </ul>
        </details>

        {briefState.recent.length > 0 && (
          <div>
            <h3 className="section-title mb-1">Earlier briefs and alerts</h3>
            <ul className="divide-y divide-line text-body">
              {briefState.recent.map((sentEmail, i) => (
                <li key={i} className="flex flex-wrap justify-between gap-2 py-1.5">
                  <span className="text-ink">
                    {KIND[sentEmail.kind] ?? sentEmail.kind} · {sentEmail.day}
                    {sentEmail.items ? ` · ${sentEmail.items} item${sentEmail.items === 1 ? "" : "s"}` : ""}
                  </span>
                  <span className={sentEmail.status === "failed" ? "text-err" : "text-ink-subtle"}>
                    {sentEmail.status}
                    {sentEmail.note ? `: ${sentEmail.note}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
