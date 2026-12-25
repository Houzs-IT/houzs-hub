import { useState } from "react";
import { SIGN_OUT_FAILED, signOut } from "../../api/client";
import PasswordForm from "./PasswordForm";

export default function FirstPasswordPage({ name }: { name: string }) {
  const [hasSignOutFailed, setHasSignOutFailed] = useState(false);
  return (
    <div className="grid min-h-full place-items-center bg-canvas px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-lg bg-sidebar text-body font-bold tracking-wider text-accent-bright shadow-[inset_0_0_0_1px_rgba(161,106,46,0.35)]">
            HH
          </span>
          <div>
            <div className="text-title-lg font-bold text-ink">Houzs Hub</div>
            <div className="text-micro font-bold uppercase tracking-brand text-accent">ENTERPRISE PORTAL</div>
          </div>
        </div>

        <div className="rounded-xl border border-line bg-surface p-6 shadow-stone">
          <h1 className="text-heading font-bold text-ink">Welcome, {name}</h1>
          <p className="mb-5 mt-1 text-body text-ink-subtle">
            Choose your own password. The one you were given stops working, and nobody else will know the new one.
          </p>
          <PasswordForm submitLabel="Save and continue" onDone={() => location.reload()} />
        </div>

        <button
          className="tap mt-4 w-full text-center text-meta text-ink-subtle hover:text-ink"
          onClick={() => {
            setHasSignOutFailed(false);
            signOut().then((isSignedOut) => setHasSignOutFailed(!isSignedOut));
          }}
        >
          Sign out
        </button>
        {hasSignOutFailed && <div role="alert" className="mt-2 text-center text-meta text-loz-red-ink">{SIGN_OUT_FAILED}</div>}
      </div>
    </div>
  );
}
