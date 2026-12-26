import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import AuthShell from "./AuthShell";
import PasswordForm from "./PasswordForm";

export default function ResetPasswordPage() {
  const navigate = useNavigate();
  const token = useLocation().hash.slice(1);
  const [isLinkDead, setIsLinkDead] = useState(!token);

  async function save(password: string): Promise<void> {
    const response = await fetch("/api/v1/auth/reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, password }) }).catch(() => null);
    if (!response) throw new Error("Cannot reach the server. Check your connection.");
    if (response.ok) return navigate("/login?changed=1", { replace: true });
    const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
    if (payload.code === "link_dead") return setIsLinkDead(true);
    throw new Error(payload.error ?? "Your password was not saved. Try again.");
  }

  return (
    <AuthShell>
      <div className="rounded-xl border border-line bg-surface p-6 shadow-stone">
        <h1 className="text-heading font-bold text-ink">Choose a new password</h1>
        {isLinkDead ? (
          <>
            <p role="alert" className="mt-4 rounded-md bg-loz-red px-3 py-2 text-meta font-medium text-loz-red-ink">
              This link no longer works. Ask for a new one.
            </p>
            <Link to="/forgot-password" className="btn-primary mt-5 w-full">
              Ask for a new link
            </Link>
          </>
        ) : (
          <>
            <p className="mb-5 mt-1 text-body text-ink-subtle">Then sign in with it. You are signed out everywhere else.</p>
            <PasswordForm submitLabel="Save new password" onSave={save} />
          </>
        )}
        <Link to="/login" className="tap mt-3 block text-center text-meta text-ink-subtle underline hover:text-ink">
          Back to sign in
        </Link>
      </div>
    </AuthShell>
  );
}
