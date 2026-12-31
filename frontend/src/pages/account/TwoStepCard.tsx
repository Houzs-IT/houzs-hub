import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, json } from "../../api/client";
import { useHeldWork } from "../../lib/use-new-version";

type Status = { isAvailable: boolean; isEnabled: boolean; recoveryCodesLeft: number };
type Setup = { secret: string; otpauthUri: string };

// The optional second step at sign-in, turned on and off by the person on My account.
export default function TwoStepCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // The setup key and the recovery codes are shown once; reading them often means leaving for another app.
  useHeldWork(setup !== null || recoveryCodes.length > 0);

  const loadStatus = useCallback(() => {
    api<Status>("/me/two-step").then(setStatus).catch((failure: Error) => setError(failure.message));
  }, []);
  useEffect(loadStatus, [loadStatus]);

  async function send<T>(step: string, body: object, onDone: (answer: T) => void) {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      onDone(await api<T>(`/me/two-step/${step}`, json("POST", body)));
      setPassword("");
      setCode("");
    } catch (failure) {
      setError((failure as Error).message);
    }
    setBusy(false);
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (status?.isEnabled) {
      send("disable", { password, code }, () => {
        setRecoveryCodes([]);
        setNote("2-step sign-in is off. Your password is enough to sign in.");
        loadStatus();
      });
    } else if (setup) {
      send<{ recoveryCodes: string[] }>("enable", { code }, (answer) => {
        setRecoveryCodes(answer.recoveryCodes);
        setSetup(null);
        loadStatus();
      });
    } else send<Setup>("setup", { password }, setSetup);
  }

  if (status && !status.isAvailable) return null;

  return (
    <div className="card p-5">
      <div className="section-title">2-step sign-in</div>
      {status && (
        <form onSubmit={handleSubmit} className="mt-1 space-y-3">
          <p className="text-label text-ink-subtle">
            {status.isEnabled
              ? `On. Signing in asks for your password and a code from your authenticator app. Recovery codes left: ${status.recoveryCodesLeft}.`
              : "Optional. After your password, signing in also asks for a 6-digit code from an authenticator app on your phone, such as Google Authenticator or Microsoft Authenticator."}
          </p>
          {recoveryCodes.length > 0 && (
            <div className="rounded-md bg-loz-orange px-3 py-2 text-meta text-loz-orange-ink">
              <p className="font-semibold">Save these recovery codes now. They are shown only once.</p>
              <p>Each one works once, in place of the app code, if you lose your phone.</p>
              <div className="mt-2 grid grid-cols-2 gap-1 font-docno text-body">
                {recoveryCodes.map((recoveryCode) => (
                  <span key={recoveryCode} className="select-all">{recoveryCode}</span>
                ))}
              </div>
            </div>
          )}
          {setup && (
            <div className="rounded-md border border-line px-3 py-2 text-meta text-ink-subtle">
              <p>1. In your authenticator app, add an account and choose to enter a setup key. Type this key (time based):</p>
              <p className="my-1 select-all break-all font-docno text-body-lg font-semibold text-ink">{setup.secret.match(/.{1,4}/g)?.join(" ")}</p>
              <p>
                Reading this on your phone?{" "}
                <a href={setup.otpauthUri} className="font-semibold text-primary underline">Open it in your authenticator app</a> instead.
              </p>
              <p className="mt-1">2. Type the 6-digit code the app now shows.</p>
            </div>
          )}
          {!setup && (
            <label className="block">
              <span className="text-meta font-semibold text-ink-subtle">Your password</span>
              <input className="input mt-1 w-full" type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
            </label>
          )}
          {(setup || status.isEnabled) && (
            <label className="block">
              <span className="text-meta font-semibold text-ink-subtle">{status.isEnabled ? "Code from your app, or a recovery code" : "Code from your app"}</span>
              <input className="input mt-1 w-full" autoComplete="one-time-code" required value={code} onChange={(event) => setCode(event.target.value)} />
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" disabled={busy}>
              {status.isEnabled ? "Turn off 2-step sign-in" : setup ? "Turn on" : "Set up 2-step sign-in"}
            </button>
            {setup && (
              <button type="button" className="btn-subtle" onClick={() => { setSetup(null); setError(null); setCode(""); }}>
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
      {error && <p role="alert" className="mt-3 rounded-md bg-loz-red px-3 py-2 text-meta font-medium text-loz-red-ink">{error}</p>}
      {note && <p role="status" className="mt-3 rounded-md bg-loz-green px-3 py-2 text-meta font-medium text-loz-green-ink">{note}</p>}
    </div>
  );
}
