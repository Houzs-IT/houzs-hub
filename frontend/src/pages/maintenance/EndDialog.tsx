import { useState } from "react";
import { BadTimeTick } from "./BadTimeTick";
import type { BadTime, MaintenanceSystem } from "./maintenance-api";
import { findBadTimes, joinTime, sayTime, splitTime } from "./maintenance-times";
import { SwitchDialog } from "./SwitchDialog";

const MORE_MS = 30 * 60_000;
type Props = { system: MaintenanceSystem; closingCodes: string[]; badTimes: BadTime[]; isMore: boolean; asksForCode: boolean; onSend: (body: object) => Promise<void>; onClose: () => void };

// Longer or shorter. Only the added time is looked at, because the rest was already agreed to.
export function EndDialog({ system, closingCodes, badTimes, isMore, asksForCode, onSend, onClose }: Props) {
  const nowMs = Date.now();
  const oldEndMs = Date.parse(system.expectedEndAt!);
  const moreMs = Math.max(nowMs, oldEndMs) + MORE_MS;
  const [end, setEnd] = useState(splitTime(Math.max(nowMs + MORE_MS, oldEndMs)));
  const [isBadTimeAccepted, setIsBadTimeAccepted] = useState(false);
  const endMs = isMore ? moreMs : joinTime(end.date, end.time);
  const addedFromMs = Math.max(nowMs, oldEndMs);
  const badWords = endMs > addedFromMs ? findBadTimes(badTimes, closingCodes, addedFromMs, endMs) : [];
  const send = (proof: object) => onSend({ system: system.code, windowId: system.windowId, isBadTimeAccepted: badWords.length > 0 && isBadTimeAccepted, ...(isMore ? { minutes: MORE_MS / 60_000 } : { expectedEndAt: Number.isFinite(endMs) ? new Date(endMs).toISOString() : "" }), ...proof });
  return (
    <SwitchDialog title={isMore ? `30 minutes more for ${system.name}` : `Change the end for ${system.name}`} submitLabel={isMore ? "30 minutes more" : "Save"} asksForCode={asksForCode} onSend={send} onClose={onClose}>
      {isMore ? (
        <p>The expected end becomes <b>{sayTime(new Date(moreMs).toISOString(), nowMs)}</b>. Staff see the new time within a minute.</p>
      ) : (
        <fieldset className="min-w-0">
          <legend className="text-meta font-semibold text-ink-subtle">Expected to finish, Malaysia time</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            <input className="input min-h-11 min-w-0 flex-[3_1_140px]" type="date" required aria-label="End date" value={end.date} onChange={(event) => setEnd({ ...end, date: event.target.value })} />
            <input className="input min-h-11 min-w-0 flex-[2_1_110px]" type="time" required aria-label="End time" value={end.time} onChange={(event) => setEnd({ ...end, time: event.target.value })} />
          </div>
        </fieldset>
      )}
      {system.opensItself && <p className="text-meta text-ink-subtle">It still opens by itself, at the new time.</p>}
      <BadTimeTick words={badWords} isAccepted={isBadTimeAccepted} onChange={setIsBadTimeAccepted} />
    </SwitchDialog>
  );
}
