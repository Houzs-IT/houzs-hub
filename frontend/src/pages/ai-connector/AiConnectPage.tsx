import { useEffect, useState } from "react";
import { sayError } from "../../lib/error-words";
import { Check, Info, ShieldCheck } from "lucide-react";
import { goToSignIn } from "../../api/client";

// Lives beside /api/v1/dev, so it has its own fetch; an expired session goes back to login.
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1/ai-connector${path}`, {
    credentials: "same-origin",
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
  if (response.status === 401) return goToSignIn<T>(payload.code);
  if (!response.ok) throw Object.assign(new Error(sayError(response.status, payload.error)), { code: payload.code });
  return payload as T;
}
const hub = {
  get: <T,>(path: string, _o?: { signal?: AbortSignal }) => call<T>(path, { signal: _o?.signal }),
  post: <T,>(path: string, body?: unknown) => call<T>(path, { method: "POST", body: JSON.stringify(body ?? {}) }),
  del: <T,>(path: string) => call<T>(path, { method: "DELETE" }),
};

function Button({ variant = "primary", icon, className, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger"; icon?: React.ReactNode }) {
  const variantClass = variant === "primary" ? "btn-primary" : variant === "danger" ? "btn-default text-err border-err/40" : "btn-default";
  return (
    <button type="button" className={[variantClass, className].filter(Boolean).join(" ")} {...rest}>
      {icon}
      {children}
    </button>
  );
}

type Consent = { app: string; verified: boolean; local?: boolean; clientName: string; redirectHost: string; user: { name: string; email: string }; allowed: boolean };

const errText = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(message) as { error?: string };
    return parsed.error ?? message;
  } catch {
    return message;
  }
};

export default function AiConnectPage() {
  const id = new URLSearchParams(window.location.search).get("request") ?? "";
  const [consent, setConsent] = useState<Consent | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requested, setRequested] = useState(false);
  const [mustChoosePassword, setMustChoosePassword] = useState(false);

  useEffect(() => {
    if (!id) {
      setErr("This link is incomplete. Start again from the AI app.");
      return;
    }
    const abortController = new AbortController();
    hub
      .get<Consent>(`/consent/${encodeURIComponent(id)}`, { signal: abortController.signal })
      .then(setConsent)
      .catch((error: unknown) => {
        if (abortController.signal.aborted) return;
        if ((error as { code?: string }).code !== "must_change_password") return setErr(errText(error));
        setMustChoosePassword(true);
      });
    return () => abortController.abort();
  }, [id]);

  const decide = async (decision: "allow" | "deny") => {
    setBusy(true);
    try {
      const consentResult = await hub.post<{ redirect: string }>(`/consent/${encodeURIComponent(id)}`, { decision });
      window.location.assign(consentResult.redirect);
    } catch (error) {
      setErr(errText(error));
      setBusy(false);
    }
  };

  const request = async () => {
    setBusy(true);
    try {
      await hub.post("/me/request", { reason: `Connecting ${consent?.app ?? "an AI app"}` });
      setRequested(true);
    } catch (error) {
      setErr(errText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-screen items-start justify-center bg-surface-dim px-4 py-12">
      <div className="w-full max-w-[480px] card p-6 shadow-sm sm:p-8">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-primary text-primary-on" aria-hidden="true">
            <ShieldCheck size={22} />
          </div>
          <div className="font-semibold text-ink">Houzs IT Hub · AI Connector</div>
        </div>

        {err && (
          <div role="alert" className="rounded-lg border border-err/40 bg-err-bg p-3 text-sm text-err">
            {err}
          </div>
        )}

        {mustChoosePassword && (
          <>
            <p role="alert" className="mb-4 text-sm text-ink">Choose your own password first. Then start the connection again from your AI app.</p>
            <Button onClick={() => window.location.assign("/")} className="h-11 w-full justify-center">
              Choose my password
            </Button>
          </>
        )}

        {!err && !consent && !mustChoosePassword && <p className="text-sm text-ink-subtle">Loading…</p>}

        {consent && !consent.allowed && (
          <>
            <h1 className="mb-2 text-xl font-semibold text-ink">AI Connector is not turned on for your account</h1>
            <p className="mb-4 text-sm text-ink-subtle">
              Signed in as <b className="text-ink">{consent.user.name}</b>. Ask for access; you will be able to connect once it is approved.
            </p>
            {requested ? (
              <p className="rounded-lg bg-synced-bg p-3 text-sm text-ink">Request sent. Try connecting again after it is approved.</p>
            ) : (
              <Button onClick={() => void request()} disabled={busy} className="h-11 w-full justify-center">
                Request access
              </Button>
            )}
          </>
        )}

        {consent?.allowed && (
          <>
            <h1 className="mb-2 text-xl font-semibold text-ink">{consent.app} wants to read Houzs IT Hub as you</h1>
            <p className="mb-4 text-sm text-ink-subtle">
              Signed in as <b className="text-ink">{consent.user.name}</b>
            </p>
            {!consent.verified && (
              <div role="alert" className="mb-4 rounded-lg border border-err/40 bg-err-bg p-3 text-sm text-err">
                {consent.local ? (
                  <>The hub cannot check this app: it runs on your own computer (for example Claude Code){consent.clientName ? <> and calls itself &quot;{consent.clientName}&quot;</> : null}, and any program there could ask the same. Only allow it if you just started connecting it yourself; otherwise press Cancel.</>
                ) : (
                  <>The hub does not know this app. It is not Claude or ChatGPT{consent.clientName ? <>, though it calls itself &quot;{consent.clientName}&quot;</> : null}. Only allow it if IT told you to; otherwise press Cancel.</>
                )}
              </div>
            )}
            <ul className="mb-6 space-y-3 text-sm text-ink-subtle">
              <li className="flex gap-2.5">
                <Check size={18} className="mt-0.5 shrink-0 text-synced" aria-hidden="true" />
                <span>
                  <b className="text-ink">Looks things up; changes only with your yes.</b> If your admin has turned on AI actions, it can prepare a change you could make yourself in the hub (a ticket, a comment, a status, a meeting) and does it only after you confirm. Deletes, cancels and other high-risk changes are never done from the chat: they wait on the hub's AI Connector page until you click Approve there, and only if your admin allowed them.
                </span>
              </li>
              <li className="flex gap-2.5">
                <Check size={18} className="mt-0.5 shrink-0 text-synced" aria-hidden="true" />
                <span>
                  <b className="text-ink">Only what you can see.</b> The same pages and figures your ERP login shows you, nothing more.
                </span>
              </li>
              <li className="flex gap-2.5">
                <Check size={18} className="mt-0.5 shrink-0 text-synced" aria-hidden="true" />
                <span>
                  <b className="text-ink">Logged.</b> Your admin can see what was looked up and when.
                </span>
              </li>
              <li className="flex gap-2.5">
                <Info size={18} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
                <span>What it reads is sent to {consent.app} to answer you. Stop any time in AI Connector &gt; My connected apps.</span>
              </li>
            </ul>
            <div className="flex flex-wrap gap-3">
              <Button onClick={() => void decide("allow")} disabled={busy} className="h-11 flex-1 justify-center">
                Allow
              </Button>
              <Button variant="secondary" onClick={() => void decide("deny")} disabled={busy} className="h-11 flex-1 justify-center">
                Cancel
              </Button>
            </div>
            {consent.redirectHost && <p className="mt-4 text-xs text-ink-subtle">You will return to {consent.redirectHost}.</p>}
          </>
        )}
      </div>
    </main>
  );
}
