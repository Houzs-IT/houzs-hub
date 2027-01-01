import { Alert } from "./Alert";

// Closing at such a time is allowed, but never by accident.
export function BadTimeTick({ words, isAccepted, onChange }: { words: string[]; isAccepted: boolean; onChange: (isAccepted: boolean) => void }) {
  if (!words.length) return null;
  return (
    <Alert tone="orange">
      {words.map((line) => (
        <p key={line}>{line}</p>
      ))}
      <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-2.5 font-semibold">
        <input type="checkbox" className="h-5 w-5 shrink-0" required checked={isAccepted} onChange={(event) => onChange(event.target.checked)} />
        Go on anyway
      </label>
    </Alert>
  );
}
