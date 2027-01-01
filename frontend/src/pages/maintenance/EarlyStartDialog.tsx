import { useRef, useState } from "react";
import { BadTimeTick } from "./BadTimeTick";
import type { BadTime, MaintenancePlan } from "./maintenance-api";
import { findBadTimes, saySpan, sayTime } from "./maintenance-times";
import { SwitchDialog } from "./SwitchDialog";
import { startOf, WhenChoice, type When } from "./WhenChoice";

type Props = { plan: MaintenancePlan; closingCodes: string[]; badTimes: BadTime[]; asksForCode: boolean; onSend: (body: object) => Promise<void>; onClose: () => void };

export function EarlyStartDialog({ plan, closingCodes, badTimes, asksForCode, onSend, onClose }: Props) {
  const pressId = useRef(crypto.randomUUID()).current;
  const [when, setWhen] = useState<When>("soon");
  const [isBadTimeAccepted, setIsBadTimeAccepted] = useState(false);
  const nowMs = Date.now();
  const startMs = startOf(when, nowMs);
  const endMs = startMs + Date.parse(plan.expectedEndAt) - Date.parse(plan.startsAt);
  const badWords = findBadTimes(badTimes, closingCodes, startMs, endMs);
  return (
    <SwitchDialog
      title={`Start ${plan.names.join(", ")} now`}
      submitLabel={when === "now" ? "Start now" : "Start in 5 minutes"}
      isDanger
      asksForCode={asksForCode}
      onSend={(proof) => onSend({ planId: plan.id, version: plan.version, pressId, when, isBadTimeAccepted: badWords.length > 0 && isBadTimeAccepted, ...proof })}
      onClose={onClose}
    >
      <p>This uses up the plan of {saySpan(plan.startsAt, plan.expectedEndAt)}. It takes as long as planned, so it should be open again at <b>{sayTime(new Date(endMs).toISOString(), nowMs)}</b>.</p>
      <WhenChoice when={when} onChange={setWhen} />
      <BadTimeTick words={badWords} isAccepted={isBadTimeAccepted} onChange={setIsBadTimeAccepted} />
    </SwitchDialog>
  );
}
