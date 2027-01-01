import { useState } from "react";
import { api, json } from "../../api/client";
import { Field, Select } from "../../components/EditForm";
import type { MaintenanceSystem } from "./maintenance-api";
import { findClockHours, sayTime } from "./maintenance-times";
import { SwitchDialog } from "./SwitchDialog";

const MINUTE_MS = 60_000;
const SOON_MS = 5 * MINUTE_MS;
const SERVER_CLOSES_AFTER_MS = 90_000;
const LENGTHS: [string, string][] = [["15", "15 minutes"], ["30", "30 minutes"], ["60", "1 hour"], ["120", "2 hours"], ["other", "Another length"]];

type Props = { systems: MaintenanceSystem[]; isAll: boolean; asksForCode: boolean; onClosed: (testerCode: string) => void; onClose: () => void };

export function CloseDialog({ systems, isAll, asksForCode, onClosed, onClose }: Props) {
  const [when, setWhen] = useState<"soon" | "now">("soon");
  const [length, setLength] = useState("30");
  const [ownMinutes, setOwnMinutes] = useState("45");
  const [noteEn, setNoteEn] = useState("");
  const [noteZh, setNoteZh] = useState("");
  const names = systems.map((system) => system.name).join(", ");
  const expectedMinutes = Number(length === "other" ? ownMinutes : length);
  const nowMs = Date.now();
  const startMs = when === "now" ? nowMs : nowMs + SOON_MS;
  const endMs = startMs + (Number.isFinite(expectedMinutes) ? expectedMinutes : 0) * MINUTE_MS;
  const clockHours = findClockHours(startMs, endMs);
  const sayMs = (ms: number) => sayTime(new Date(ms).toISOString(), nowMs);
  const uncovered = [...new Set(systems.flatMap((system) => system.uncovered))];

  const send = async (proof: object) => {
    const answer = await api<{ testerCode: string }>("/maintenance/close", json("POST", { systems: isAll ? "all" : systems.map((system) => system.code), when, expectedMinutes, noteEn, noteZh, ...proof }));
    onClosed(answer.testerCode);
  };

  return (
    <SwitchDialog title={isAll ? "Close all systems for maintenance" : `Close ${names} for maintenance`} submitLabel={when === "now" ? "Close now" : "Close in 5 minutes"} isDanger asksForCode={asksForCode} onSend={send} onClose={onClose}>
      <p>Everyone who uses {names} sees &quot;Under maintenance&quot; until you open it again. It does not open by itself.</p>
      {systems.filter((system) => system.affects).map((system) => (
        <p key={system.code} className="text-meta text-ink-subtle">{system.affects}</p>
      ))}
      {uncovered.length > 0 && (
        <p className="rounded bg-loz-red px-3 py-2 text-meta text-loz-red-ink">
          {uncovered.join(", ")} {uncovered.length > 1 ? "do" : "does"} not have the switch yet and will stay open. Staff can still work there, on the same server or database.
        </p>
      )}
      <fieldset>
        <legend className="text-meta font-semibold text-ink-subtle">When</legend>
        <div className="mt-1 grid grid-cols-2 gap-2">
          {([["soon", "In 5 minutes"], ["now", "Now"]] as const).map(([value, label]) => (
            <label key={value} className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 font-semibold ${when === value ? "border-primary bg-surface-2" : "border-line"}`}>
              <input type="radio" name="when" checked={when === value} onChange={() => setWhen(value)} /> {label}
            </label>
          ))}
        </div>
        <p className="mt-1.5 text-meta text-ink-subtle">
          {when === "now" ? "The notice covers the screen at once." : `Staff are asked to save now, and the notice covers the screen at ${sayMs(startMs)}.`} A save that is running may finish; nothing more is accepted from {sayMs(startMs + SERVER_CLOSES_AFTER_MS)}.
        </p>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <Select label="How long it should take" value={length} onChange={setLength} options={LENGTHS} />
        {length === "other" && <Field label="Minutes" type="number" required value={ownMinutes} onChange={setOwnMinutes} hint="5 minutes to 24 hours" />}
      </div>
      {clockHours && (
        <p role="alert" className="rounded bg-loz-orange px-3 py-2 text-meta text-loz-orange-ink">
          This runs into {clockHours}, when staff clock in and out. Another time is better if it can wait.
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Note in English (optional)" value={noteEn} onChange={setNoteEn} />
        <Field label="Note in Chinese (optional)" value={noteZh} onChange={setNoteZh} />
        <p className="text-meta text-ink-subtle sm:col-span-2">Everyone can read this. 所有人都看得到</p>
      </div>
    </SwitchDialog>
  );
}
