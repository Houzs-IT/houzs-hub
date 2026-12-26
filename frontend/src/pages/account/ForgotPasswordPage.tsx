import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import AuthShell from "./AuthShell";

export default function ForgotPasswordPage() {
  const [login, setLogin] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/v1/auth/forgot", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ login }) });
      const payload = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
      if (response.ok && payload.message) setAnswer(payload.message);
      else setError(payload.error ?? "That did not work. Try again, or ask an IT admin to reset your password.");
    } catch {
      setError("Cannot reach the server. Check your connection.");
    }
    setBusy(false);
  }

  return (
    <AuthShell>
      <form onSubmit={submit} className="rounded-xl border border-line bg-surface p-6 shadow-stone">
        <h1 className="text-heading font-bold text-ink">Forgot your password?</h1>
        {answer ? (
          <p role="status" className="mt-4 rounded-md bg-loz-green px-3 py-2 text-body text-loz-green-ink">
            {answer}
          </p>
        ) : (
          <>
            <p className="mt-1 text-body text-ink-subtle">We email a link to choose a new one. No email on your account? Ask an IT admin to reset your password.</p>
            <label className="mt-5 block text-meta font-semibold text-ink-subtle" htmlFor="login">
              Username or email
            </label>
            <input id="login" className="input mt-1 w-full" autoComplete="username" autoFocus required value={login} onChange={(event) => setLogin(event.target.value)} />
            {error && (
              <p role="alert" className="mt-4 rounded-md bg-loz-red px-3 py-2 text-meta font-medium text-loz-red-ink">
                {error}
              </p>
            )}
            <button type="submit" className="btn-primary mt-5 w-full" disabled={busy}>
              {busy ? "Sending..." : "Send me a link"}
            </button>
          </>
        )}
        <Link to="/login" className="tap mt-3 block text-center text-meta text-ink-subtle underline hover:text-ink">
          Back to sign in
        </Link>
      </form>
    </AuthShell>
  );
}
