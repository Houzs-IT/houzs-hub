import { ArrowLeft, ChevronDown } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Field, Select } from "../../components/EditForm";
import { useHeldWork } from "../../lib/use-new-version";
import { Alert } from "./Alert";
import { BadTimeTick } from "./BadTimeTick";
import { CoverPreview } from "./CoverPreview";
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
const ENDINGS: [string, string][] = [["itself", "Open by itself"], ["wait", "Stay closed until IT opens it"]];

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
  const [opensItself, setOpensItself] = useState(changed?.opensItself ?? true);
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
  const advice = announceMs <= nowMs ? "They see the notice as soon as you save." : `They see the notice from ${sayDay(announceMs)}.`;
  const untriedNames = chosen.filter((system) => !system.isTest && !system.rehearsedAt).map((system) => system.name);
  const preview = (
    <CoverPreview
      systemCode={chosen[0]?.code ?? null}
      systemName={chosen[0]?.name ?? null}
      planned={isPlan && areTimesKnown && endMs > startMs ? saySpan(new Date(startMs).toISOString(), new Date(endMs).toISOString()) : null}
      back={areTimesKnown ? sayTime(new Date(endMs).toISOString(), startMs) : null}
      note={note}
    />
  );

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
      <button type="button" className="btn-subtle -ml-3 min-h-11 !px-3" onClick={onBack}><ArrowLeft aria-hidden="true" className="h-4 w-4" /> Back</button>
      <h1 className="mt-1 text-display font-extrabold tracking-tight text-ink">{!isPlan ? "Start maintenance now" : changed ? "Change the plan" : "Plan a time"}</h1>
      <div className="mt-4 flex flex-wrap items-start gap-6">
        <form onSubmit={handleSubmit} className="card min-w-0 [&_.input]:min-h-11 flex-[999_1_440px] space-y-5 p-4 text-body text-ink sm:p-5">
          <SystemPicks systems={overview.systems} codes={codes} isStartingNow={!isPlan} onChange={setCodes} />
          {chosen.some((system) => system.affects) && <p className="!mt-2 text-meta text-ink-subtle">{chosen.map((system) => system.affects).filter(Boolean).join(" ")}</p>}
          {untriedNames.length > 0 && <p className="!mt-2 text-meta text-ink-subtle">{untriedNames.join(", ")}: not tried yet. Choose a quiet time.</p>}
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
            <WhenChoice when={when} onChange={setWhen} />
          )}
          <BadTimeTick words={badWords} isAccepted={isBadTimeAccepted} onChange={setIsBadTimeAccepted} />
          <div className="grid gap-4 sm:grid-cols-2">
            {isPlan ? (
              <div>
                <Select label="Tell staff" value={noticeDays} onChange={setNoticeDays} options={NOTICES} />
                {areTimesKnown && <p className="mt-1.5 text-meta text-ink-subtle">{advice}</p>}
              </div>
            ) : (
              <div className="space-y-3">
                <Select label="How long it should take" value={length} onChange={setLength} options={LENGTHS} />
                {length === "other" && <Field label="Minutes, 5 to 1440" type="number" required value={ownMinutes} onChange={setOwnMinutes} />}
              </div>
            )}
            <div>
              <Select label="When the time is up" value={opensItself ? "itself" : "wait"} onChange={(ending) => setOpensItself(ending === "itself")} options={ENDINGS} />
              <p className="mt-1.5 text-meta text-ink-subtle">{opensItself ? "It opens at that time if the system is healthy, also when the work is not finished. Done early: press Open again. Need longer: press 30 minutes more before then." : "It stays closed, with no end, until somebody in IT presses Open again."}</p>
            </div>
          </div>
          <div>
            <label className="block text-meta font-semibold text-ink-subtle">
              Note for staff, optional
              <input className="input mt-1 w-full" type="text" name="maintenance-note" autoComplete="off" value={note} onChange={(event) => setNote(event.target.value)} />
            </label>
            <p className="mt-1.5 text-meta text-ink-subtle">Everyone can read this, also without signing in.</p>
          </div>
          <details className="group/seen rounded-md border border-line lg:hidden">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-3 font-semibold [&::-webkit-details-marker]:hidden">
              See what staff will see <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-subtle group-open/seen:rotate-180" />
            </summary>
            <div className="px-3 pb-3">{preview}</div>
          </details>
          <ProveField asksForCode={overview.asksForCode} value={proof} onChange={setProof} />
          <p aria-live="polite" className="font-semibold text-loz-red-ink empty:hidden">{problem}</p>
          {error && <div role="alert" className="rounded bg-loz-red px-3 py-2 text-loz-red-ink">{error}</div>}
          <button className="btn-primary min-h-11 w-full sm:w-auto" disabled={busy || problem !== null}>{busy ? "One moment..." : isPlan ? "Save" : when === "now" ? "Start now" : "Start in 5 minutes"}</button>
        </form>

        <aside className="hidden min-w-0 flex-[0_1_320px] lg:block" aria-label="Staff will see">
          <h2 className="mb-2 text-body-lg font-semibold text-ink">Staff will see</h2>
          {preview}
        </aside>
      </div>
    </>
  );
}
