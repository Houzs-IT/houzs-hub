// The switch asks who you are again, so a computer left open is not enough to stop a company.
export function ProveField({ asksForCode, value, onChange }: { asksForCode: boolean; value: string; onChange: (value: string) => void }) {
  return (
    <>
      {/* A browser puts the saved sign-in name into the box before a password. This one takes it, so the note for staff stays empty. */}
      {!asksForCode && <input className="sr-only" type="text" name="username" autoComplete="username" tabIndex={-1} aria-hidden="true" />}
      <label className="block text-meta font-semibold text-ink-subtle">
        {asksForCode ? "Code from your authenticator app, or a recovery code" : "Your password"}
        <input className="input mt-1 w-full" type={asksForCode ? "text" : "password"} autoComplete={asksForCode ? "one-time-code" : "current-password"} required value={value} onChange={(event) => onChange(event.target.value)} />
      </label>
    </>
  );
}

export const proofOf = (asksForCode: boolean, value: string) => (asksForCode ? { code: value } : { password: value });
