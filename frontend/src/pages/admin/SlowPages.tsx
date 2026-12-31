import { Fragment, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import { SystemTag } from "../../components/Bits";
import { SlowParts } from "./SlowParts";
import { TimeSplit } from "./TimeSplit";
import { describePage, formatSeconds, formatShare, pickSpeedInk, sayRequest, type PageDetail, type PageTiming, type SlowPagesSummary } from "./slow-pages";

const PERIODS = [["1", "Today"], ["7", "7 days"], ["30", "30 days"]] as const;
const DEVICES = [["", "All devices"], ["phone", "Phone"], ["desktop", "Desktop"]] as const;
const DEVICE_NAMES = { phone: "Phone", desktop: "Desktop" };
const HEADINGS = ["System", "Page", "Device", "Opened", "Average", "Where the time went", "Slowest", "Over 3 s", "Stuck", "Staff"];
const DEFAULT_DAYS = "7";

const nameRow = (timing: PageTiming) => `${timing.system} ${timing.device} ${timing.page}`;

// Loads one address, and never shows the answer of the address before it.
function useLoaded<T>(address: string) {
  const [loaded, setLoaded] = useState<{ address: string; answer: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let isStale = false;
    setError(null);
    api<T>(address)
      .then((answer) => !isStale && setLoaded({ address, answer }))
      .catch((loadError: Error) => !isStale && setError(loadError.message));
    return () => {
      isStale = true;
    };
  }, [address, attempt]);
  return {
    answer: loaded?.address === address ? loaded.answer : null,
    lastAnswer: loaded?.answer ?? null,
    error,
    handleRetry: () => setAttempt((previousAttempt) => previousAttempt + 1),
  };
}

export default function SlowPages() {
  const [params, setParams] = useSearchParams();
  const days = PERIODS.find(([value]) => value === params.get("days"))?.[0] ?? DEFAULT_DAYS;
  const device = DEVICES.find(([value]) => value === params.get("device"))?.[0] ?? "";
  const system = params.get("system") ?? "";
  const [openRow, setOpenRow] = useState<string | null>(null);
  const { answer: summary, lastAnswer, error, handleRetry } = useLoaded<SlowPagesSummary>(`/page-speed?${new URLSearchParams({ days, device, system })}`);
  const systems = lastAnswer?.systems ?? [];
  const nameOfSystem = (code: string) => systems.find((known) => known.code === code)?.name ?? code;

  const handleFilter = (name: string, value: string) => {
    const nextParams = new URLSearchParams(params);
    if (value) nextParams.set(name, value);
    else nextParams.delete(name);
    setParams(nextParams, { replace: true });
  };
  const handleToggle = (timing: PageTiming) => setOpenRow((previousRow) => (previousRow === nameRow(timing) ? null : nameRow(timing)));
  const peopleOf = (timing: PageTiming) => <SlowPeople timing={timing} days={days} />;

  return (
    <div className="mt-3">
      <p className="text-body text-ink-subtle">How long pages take to open for staff. Over 3 seconds is slow. Server is our side. Network and Code both grow on a slow connection, and Code also just after a release.</p>

      <div className="mt-3 flex flex-wrap gap-2">
        <select data-kept="" className="input max-sm:h-10" aria-label="Period" value={days} onChange={(e) => handleFilter("days", e.target.value === DEFAULT_DAYS ? "" : e.target.value)}>
          {PERIODS.map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
        <select data-kept="" className="input max-sm:h-10" aria-label="Device" value={device} onChange={(e) => handleFilter("device", e.target.value)}>
          {DEVICES.map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
        <select data-kept="" className="input max-w-full max-sm:h-10" aria-label="System" value={system} onChange={(e) => handleFilter("system", e.target.value)}>
          <option value="">All systems</option>
          {system && !systems.some((known) => known.code === system) && <option value={system}>{system}</option>}
          {systems.map((known) => (
            <option key={known.code} value={known.code}>{known.name}</option>
          ))}
        </select>
      </div>

      {error && (
        <div role="alert" className="mt-4 flex flex-wrap items-center gap-3 rounded bg-loz-red px-3 py-2 text-sm text-loz-red-ink">
          <span>{error}</span>
          <button className="btn-default max-sm:h-10" onClick={handleRetry}>Try again</button>
        </div>
      )}

      {!summary && !error && (
        <div aria-label="Loading" className="mt-4 space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-10 animate-pulse rounded-md bg-surface-2" />
          ))}
        </div>
      )}

      {summary && !error && (
        <div
          role="status"
          className={`mt-4 rounded-[10px] px-4 py-3 text-body-lg font-semibold ${
            !summary.total ? "bg-loz-grey text-loz-grey-ink" : summary.slowTotal ? "bg-loz-orange text-loz-orange-ink" : "bg-loz-green text-loz-green-ink"
          }`}
        >
          {!summary.total
            ? "No timings yet for this period"
            : summary.slowTotal
              ? `${summary.slowTotal} of ${summary.total} pages take over 3 seconds on average`
              : "No page takes over 3 seconds on average"}
        </div>
      )}

      {summary && !error && <SlowParts parts={summary.parts ?? []} />}

      {summary && !error && summary.pages.length > 0 && (
        <>
          <div data-all-facts className="card mt-4 overflow-x-auto max-md:hidden">
            <table className="w-full text-left text-body">
              <thead>
                <tr className="text-micro font-bold uppercase tracking-brand text-ink-subtlest">
                  {HEADINGS.map((heading) => (
                    <th key={heading} className="px-3 py-2">{heading}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {summary.pages.map((timing) => (
                  <Fragment key={nameRow(timing)}>
                    <tr className="cursor-pointer border-t border-line align-top tabular-nums text-ink hover:bg-surface-2" onClick={() => handleToggle(timing)}>
                      <td className="px-3 py-2" title={nameOfSystem(timing.system)}><SystemTag code={timing.system} /></td>
                      <td className="px-3 py-2">
                        <button className="text-left font-semibold" aria-expanded={openRow === nameRow(timing)}>{describePage(timing.page)}</button>
                        <div className="break-all text-label text-ink-subtlest">{timing.page}</div>
                      </td>
                      <td className="px-3 py-2">{DEVICE_NAMES[timing.device]}</td>
                      <td className="px-3 py-2">{timing.opened}</td>
                      <td className={`px-3 py-2 font-semibold ${pickSpeedInk(timing.averageMs)}`}>{formatSeconds(timing.averageMs)}</td>
                      <td className="min-w-56 px-3 py-2"><TimeSplit split={timing.split} /></td>
                      <td className="px-3 py-2">{formatSeconds(timing.worstMs)}</td>
                      <td className="px-3 py-2">{formatShare(timing.slow, timing.opened)}</td>
                      <td className="px-3 py-2">{timing.stuck}</td>
                      <td className="px-3 py-2" title="Staff it was slow for / staff who opened it">{timing.slowStaff} / {timing.staff}</td>
                    </tr>
                    {openRow === nameRow(timing) && (
                      <tr className="border-t border-line bg-surface-2">
                        <td colSpan={HEADINGS.length} className="px-3 py-2">{peopleOf(timing)}</td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-4 space-y-3 md:hidden">
            {summary.pages.map((timing) => (
              <section key={nameRow(timing)} className="card" aria-label={describePage(timing.page)}>
                <button className="block w-full p-3 text-left" aria-expanded={openRow === nameRow(timing)} onClick={() => handleToggle(timing)}>
                  <span className="flex items-start gap-2">
                    <SystemTag code={timing.system} />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words font-semibold text-ink">{describePage(timing.page)}</span>
                      <span className="block break-all text-label text-ink-subtlest">{timing.page}</span>
                    </span>
                    <span className="text-meta text-ink-subtle">{DEVICE_NAMES[timing.device]}</span>
                  </span>
                  <span className="mt-2 grid grid-cols-3 gap-2 text-meta">
                    <Fact label="Average" value={formatSeconds(timing.averageMs)} ink={pickSpeedInk(timing.averageMs)} />
                    <Fact label="Slowest" value={formatSeconds(timing.worstMs)} />
                    <Fact label="Opened" value={String(timing.opened)} />
                    <Fact label="Over 3 s" value={formatShare(timing.slow, timing.opened)} />
                    <Fact label="Stuck" value={String(timing.stuck)} />
                    <Fact label="Staff slow / all" value={`${timing.slowStaff} / ${timing.staff}`} />
                  </span>
                  <span className="mt-2 block"><TimeSplit split={timing.split} /></span>
                </button>
                {openRow === nameRow(timing) && <div className="border-t border-line p-3">{peopleOf(timing)}</div>}
              </section>
            ))}
          </div>
          {summary.total > summary.pages.length && (
            <p className="mt-2 text-meta text-ink-subtle">Showing the {summary.pages.length} slowest of {summary.total}.</p>
          )}
        </>
      )}
    </div>
  );
}

function Fact({ label, value, ink = "text-ink" }: { label: string; value: string; ink?: string }) {
  return (
    <span className="block min-w-0">
      <span className="block text-micro font-bold uppercase tracking-brand text-ink-subtlest">{label}</span>
      <span className={`block break-words font-semibold tabular-nums ${ink}`}>{value}</span>
    </span>
  );
}

function SlowPeople({ timing, days }: { timing: PageTiming; days: string }) {
  const { system, page, device } = timing;
  const { answer, error, handleRetry } = useLoaded<PageDetail>(`/page-speed/staff?${new URLSearchParams({ system, page, device, days })}`);
  if (error) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-meta text-loz-red-ink">
        <span>{error}</span>
        <button className="btn-default max-sm:h-10" onClick={handleRetry}>Try again</button>
      </div>
    );
  }
  if (!answer) return <div aria-label="Loading" className="h-8 animate-pulse rounded-md bg-line" />;
  const slowParts = (answer.parts ?? []).filter((part) => part.slow > 0);
  const requests = answer.requests ?? [];
  return (
    <>
    {timing.slowSplit && (
      <div className="py-1 text-meta">
        <span className="font-semibold text-ink">Slow openings ({timing.slowSplit.opened}): </span>
        <span className="mt-1 block max-w-md"><TimeSplit split={timing.slowSplit} /></span>
      </div>
    )}
    {timing.split && timing.split.opened < timing.opened && (
      <p className="py-1 text-meta text-ink-subtle">Known for {timing.split.opened} of {timing.opened} openings. The others came from an older version.</p>
    )}
    {slowParts.length > 0 && (
      <p className="py-1 text-meta text-ink-subtle">
        <span className="font-semibold text-ink">When: </span>
        {slowParts.map((part) => `${part.label} ${part.slow} of ${part.opened}, up to ${formatSeconds(part.worstMs)}`).join(". ")}
      </p>
    )}
    {requests.length > 0 && (
      <div className="break-all py-1 text-meta text-ink-subtle">
        <span className="font-semibold text-ink">Waited for: </span>
        {requests.map(sayRequest).join("; ")}
      </div>
    )}
    <ul className="divide-y divide-line">
      {answer.people.map((person) => (
        <li key={person.key} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-1.5 text-meta tabular-nums text-ink-subtle">
          <span className="min-w-40 break-words font-semibold text-ink">{person.name}</span>
          <span>Opened {person.opened}</span>
          <span className={pickSpeedInk(person.averageMs)}>Average {formatSeconds(person.averageMs)}</span>
          <span>Slowest {formatSeconds(person.worstMs)}</span>
          <span>Over 3 s: {person.slow}</span>
          <span>Stuck {person.stuck}</span>
          {person.split && <span className="w-full max-w-md"><TimeSplit split={person.split} /></span>}
        </li>
      ))}
    </ul>
    </>
  );
}
