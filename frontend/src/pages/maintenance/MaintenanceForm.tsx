import { useRef, useState, type FormEvent } from "react";
import { Field, Select } from "../../components/EditForm";
import { useHeldWork } from "../../lib/use-new-version";
import { Alert } from "./Alert";
import { BadTimeTick } from "./BadTimeTick";
import type { MaintenanceOverview, MaintenancePlan } from "./maintenance-api";
import { findBadTimes, joinTime, sayDay, saySpan, sayTime, splitTime } from "./maintenance-times";
import { ProveField, proofOf } from "./ProveField";
import { SystemPicks } from "./SystemPicks";
import { startOf, WhenChoice, type When } from "./WhenChoice";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const LENGTHS: [string, string][] = [["15", "15 minutes"], ["30", "30 minutes"], ["60", "1 hour"], ["120", "2 hours"], ["180", "3 hours"], ["other", "Another length"]];
const NOTICES: [string, string][] = [["1", "1 day before"], ["3", "3 days before"], ["7", "7 days before"]];
const ENDINGS = [
  { opensItself: false, name: "Wait for me", words: "It stays closed until you press Open again." },
  { opensItself: true, name: "Open by itself", words: "It opens at the finish time if the system is healthy, even if the work is not finished. Choose this only for work that ends by itself." },
];

type Props = {
  overview: MaintenanceOverview;
  // null: start now. A plan: change it. "new": plan a time.
  plan: MaintenancePlan | "new" | null;
  startCode: string | null;
  onSend: (path: "plan" | "close", body: object) => Promise<void>;
  onBack: () => void;
};

// Ten at night tomorrow for an hour: outside working hours and clear of the daily stock close.
function readFirstTimes(plan: Props["plan"]) {
  if (plan && plan !== "new") return { start: splitTime(Date.parse(plan.startsAt)), end: splitTime(Date.parse(plan.expectedEndAt)) };
  const { date } = splitTime(Date.now() + DAY_MS);
  return { start: { date, time: "22:00" }, end: { date, time: "23:00" } };
}

export function MaintenanceForm({ overview, plan, startCode, onSend, onBack }: Props) {
  const changed = plan && plan !== "new" ? plan : null;
  const isPlan = plan !== null;
  const first = useRef(readFirstTimes(plan)).current;
  // The same press sent twice, because an answer got lost, must not close or plan twice.
  const pressId = useRef(changed?.id ?? crypto.randomUUID()).current;
  // The version whose times are in the boxes, not a newer one that came in while somebody was typing.
  const shownVersion = useRef(changed?.version).current;
  const [codes, setCodes] = useState<string[]>(changed?.codes ?? (startCode ? [startCode] : []));
  const [start, setStart] = useState(first.start);
  const [end, setEnd] = useState(first.end);
  const [when, setWhen] = useState<When>("soon");
  const [length, setLength] = useState("30");
  const [ownMinutes, setOwnMinutes] = useState("45");
  const [noticeDays, setNoticeDays] = useState(String(changed?.noticeDays ?? 3));
  const [opensItself, setOpensItself] = useState(changed?.opensItself ?? false);
  const [note, setNote] = useState(changed?.note ?? "");
  const [isBadTimeAccepted, setIsBadTimeAccepted] = useState(false);
  const [proof, setProof] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useHeldWork(true);

  const nowMs = Date.now();
  const expectedMinutes = Number(length === "other" ? ownMinutes : length);
  const startMs = isPlan ? joinTime(start.date, start.time) : startOf(when, nowMs);
  const endMs = isPlan ? joinTime(end.date, end.time) : startMs + expectedMinutes * MINUTE_MS;
  const areTimesKnown = Number.isFinite(startMs) && Number.isFinite(endMs);
  const chosen = overview.systems.filter((system) => codes.includes(system.code));
  const closing = overview.systems.filter((system) => codes.includes(system.code) || chosen.some(({ name }) => name === system.followsName || name === system.sharesWithName));
  const badWords = areTimesKnown ? findBadTimes(overview.badTimes, closing.map((system) => system.code), startMs, endMs) : [];
  const announceMs = startMs - Number(noticeDays) * DAY_MS;

  const problem = !codes.length
    ? "Choose at least one system."
    : !areTimesKnown
      ? "Fill in both dates and times."
      : isPlan && startMs < nowMs + 5 * MINUTE_MS
        ? "The start must be at least 5 minutes from now."
        : endMs <= startMs
          ? "The finish must be after the start."
          : endMs > startMs + DAY_MS
            ? "It can take 24 hours at most."
            : null;
  const advice = !isPlan ? null : announceMs <= nowMs ? "Staff see the notice as soon as you save." : `Staff see the notice from ${sayDay(announceMs)}.`;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (problem) return;
    setBusy(true);
    setError(null);
    const shared = { systems: codes, opensItself, note, isBadTimeAccepted: badWords.length > 0 && isBadTimeAccepted, ...proofOf(overview.asksForCode, proof) };
    const times = { startsAt: new Date(startMs).toISOString(), expectedEndAt: new Date(endMs).toISOString(), noticeDays: Number(noticeDays) };
    try {
      if (isPlan) await onSend("plan", { ...shared, ...times, planId: pressId, ...(changed ? { version: shownVersion } : {}) });
      else await onSend("close", { ...shared, pressId, when, expectedMinutes });
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  };

  const timeBoxes = (label: string, at: { date: string; time: string }, onChange: (at: { date: string; time: string }) => void) => (
    <fieldset className="min-w-0">
      <legend className="text-meta font-semibold text-ink-subtle">{label}</legend>
      <div className="mt-1 flex flex-wrap gap-2">
        <input className="input min-h-11 min-w-0 flex-[3_1_140px]" type="date" required aria-label={`${label}, date`} value={at.date} onChange={(event) => onChange({ ...at, date: event.target.value })} />
        <input className="input min-h-11 min-w-0 flex-[2_1_110px]" type="time" required aria-label={`${label}, time`} value={at.time} onChange={(event) => onChange({ ...at, time: event.target.value })} />
      </div>
    </fieldset>
  );

  return (
    <>
      <button type="button" className="btn-default min-h-11" onClick={onBack}>Back</button>
      <h1 className="mt-4 text-display font-extrabold tracking-tight text-ink">{!isPlan ? "Start maintenance now" : changed ? "Change the plan" : "Plan a time"}</h1>
      <div className="mt-4 flex flex-wrap items-start gap-6">
        <form onSubmit={handleSubmit} className="card min-w-0 flex-[999_1_440px] space-y-5 p-4 text-body text-ink sm:p-5">
          <SystemPicks systems={overview.systems} codes={codes} isStartingNow={!isPlan} onChange={setCodes} />
          {chosen.filter((system) => system.affects).map((system) => <p key={system.code} className="text-meta text-ink-subtle">{system.affects}</p>)}
          {[...new Set(chosen.flatMap((system) => system.closedAlone))].map((name) => <Alert key={name} tone="orange">{name} is under its own maintenance now. It will open together with this one.</Alert>)}

          {[...new Set(chosen.flatMap((system) => system.uncovered))].map((name) => <Alert key={name} tone="red">{name} does not have the switch yet. Staff can go on working there, and Safe to start will not appear.</Alert>)}

          {isPlan ? (
            <div>
              <div className="grid gap-4 sm:grid-cols-2">
                {timeBoxes("Starts by itself", start, (at) => {
                  setStart(at);
                  // A later start takes the finish along, so the length stays what it was.
                  const movedMs = joinTime(at.date, at.time) + (endMs - startMs);
                  if (endMs > startMs && Number.isFinite(movedMs)) setEnd(splitTime(movedMs));
                })}
                {timeBoxes("Expected to finish", end, setEnd)}
              </div>
              <p className="mt-1.5 text-meta text-ink-subtle">Malaysia time. {areTimesKnown && endMs > startMs && `${saySpan(new Date(startMs).toISOString(), new Date(endMs).toISOString())}.`}</p>
            </div>
          ) : (
            <>
              <WhenChoice when={when} onChange={setWhen} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Select label="How long it should take" value={length} onChange={setLength} options={LENGTHS} />
                {length === "other" && <Field label="Minutes" type="number" required value={ownMinutes} onChange={setOwnMinutes} hint="5 minutes to 24 hours" />}
              </div>
            </>
          )}
          <BadTimeTick words={badWords} isAccepted={isBadTimeAccepted} onChange={setIsBadTimeAccepted} />
          {isPlan && <Select label="Tell staff" value={noticeDays} onChange={setNoticeDays} options={NOTICES} />}

          <fieldset>
            <legend className="text-meta font-semibold text-ink-subtle">When the time is up</legend>
            <div className="mt-1 grid gap-2 sm:grid-cols-2">
              {ENDINGS.map((ending) => (
                <label key={ending.name} className={`flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5 ${opensItself === ending.opensItself ? "border-primary bg-surface-2" : "border-line"}`}>
                  <input type="radio" name="ending" className="mt-1 shrink-0" checked={opensItself === ending.opensItself} onChange={() => setOpensItself(ending.opensItself)} />
                  <span><b>{ending.name}</b><span className="block text-meta text-ink-subtle">{ending.words}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Note for staff, optional" value={note} onChange={setNote} hint="Everyone can read this, also people who are not signed in." />
          <ProveField asksForCode={overview.asksForCode} value={proof} onChange={setProof} />
          <p aria-live="polite" className={problem ? "font-semibold text-loz-red-ink" : "text-ink-subtle"}>{problem ?? advice}</p>
          {error && <div role="alert" className="rounded bg-loz-red px-3 py-2 text-loz-red-ink">{error}</div>}
          <button className="btn-primary min-h-11 w-full sm:w-auto" disabled={busy || problem !== null}>{busy ? "One moment..." : isPlan ? "Save" : when === "now" ? "Start now" : "Start in 5 minutes"}</button>
        </form>

        <aside className="min-w-0 flex-[1_1_280px]" aria-label="Staff will see">
          <h2 className="text-body-lg font-semibold text-ink">Staff will see</h2>
          {isPlan && areTimesKnown && endMs > startMs && (
            <div className="card mt-2 p-4 text-body text-ink">
              <p className="font-semibold">Maintenance on {saySpan(new Date(startMs).toISOString(), new Date(endMs).toISOString())}.</p>
              <p className="mt-1 text-ink-subtle">The system cannot be used then. Please finish your work before it starts.</p>
            </div>
          )}
          <div className="card mt-2 space-y-2 px-4 py-6 text-center text-body text-ink">
            <p className="text-heading font-bold">Under maintenance</p>
            {areTimesKnown && <p>Back around {sayTime(new Date(endMs).toISOString(), startMs)}</p>}
            {note && <p className="break-words text-ink-subtle">{note}</p>}
          </div>
        </aside>
      </div>
    </>
  );
}
