import { sayTime } from "./maintenance-times";

const SOON_MS = 5 * 60_000;
const SERVER_CLOSES_AFTER_MS = 90_000;
export type When = "soon" | "now";
export const startOf = (when: When, nowMs: number): number => (when === "now" ? nowMs : nowMs + SOON_MS);

export function WhenChoice({ when, onChange }: { when: When; onChange: (when: When) => void }) {
  const nowMs = Date.now();
  const startMs = startOf(when, nowMs);
  const sayMs = (ms: number) => sayTime(new Date(ms).toISOString(), nowMs);
  return (
    <fieldset>
      <legend className="text-meta font-semibold text-ink-subtle">When</legend>
      <div className="mt-1 grid grid-cols-2 gap-2">
        {([["soon", "In 5 minutes"], ["now", "Now"]] as const).map(([value, label]) => (
          <label key={value} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 font-semibold ${when === value ? "border-primary bg-surface-2" : "border-line"}`}>
            <input type="radio" name="when" checked={when === value} onChange={() => onChange(value)} /> {label}
          </label>
        ))}
      </div>
      <p className="mt-1.5 text-meta text-ink-subtle">
        {when === "now" ? "The notice covers the screen at once." : `Staff are asked to save now, and the notice covers the screen at ${sayMs(startMs)}.`} Nothing more is accepted from {sayMs(startMs + SERVER_CLOSES_AFTER_MS)}.
      </p>
    </fieldset>
  );
}
