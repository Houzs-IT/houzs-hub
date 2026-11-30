import { useState } from "react";
import { Link } from "react-router-dom";
import { type Report, type Status } from "../../../api/client";
import { Avatar, PriorityIcon, SystemTag, TypeIcon } from "../../../components/Bits";
import { STATUS_LABEL } from "../../../lib/labels";
import { sum, daysOld, percentile, duration, slaRate, pct, pastSla, SLA_NOTE, STATUS_COLUMNS, type Mine, type OpenTicket } from "./report-math";
import { DonePerDay } from "./FlowCharts";
import { SlaLeft, Section, Table, Th, Td, Empty } from "./ReportKit";

export function People({ r, mine }: { r: Report; mine: Mine }) {
  const chases = new Map(r.follow_ups.map((x) => [`${x.sys}|${x.name}`, x.n]));
  const reporters = mine(r.reporters)
    .filter((x) => x.opened > 0)
    .map((x) => ({ ...x, chases: chases.get(`${x.sys}|${x.name}`) ?? 0 }))
    .sort((a, b) => b.opened - a.opened || b.chases - a.chases)
    .slice(0, 10);
  const depts = new Map<string, { department: string; sys: string; opened: number; open: number; people: number }>();
  for (const reporter of mine(r.reporters)) {
    const department = reporter.department ?? "Not given";
    const key = `${reporter.sys}|${department}`;
    const departmentTotals = depts.get(key) ?? { department, sys: reporter.sys, opened: 0, open: 0, people: 0 };
    departmentTotals.opened += reporter.opened;
    departmentTotals.open += reporter.open_now;
    if (reporter.opened) departmentTotals.people += 1;
    depts.set(key, departmentTotals);
  }
  const deptRows = [...depts.values()]
    .filter((departmentTotals) => departmentTotals.opened)
    .sort((a, b) => b.opened - a.opened)
    .slice(0, 10);
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      <Section title="Who raises the most" note="Top 10 reporters this period. Follow-ups = their replies chasing their tickets." flush>
        {reporters.length === 0 ? (
          <Empty>No tickets this period.</Empty>
        ) : (
          <Table>
            <thead>
              <tr className="text-[11px] text-ink-subtle">
                <Th left sticky>
                  Reporter
                </Th>
                <Th>Submitted</Th>
                <Th>Bug</Th>
                <Th>Dev</Th>
                <Th>Follow-ups</Th>
                <Th>Open now</Th>
              </tr>
            </thead>
            <tbody>
              {reporters.map((reporter) => (
                <tr key={`${reporter.sys}|${reporter.name}`} className="border-t border-line-subtle">
                  <Td left sticky>
                    <div className="flex items-center gap-1.5">
                      <SystemTag code={reporter.sys} />
                      <span className="truncate text-ink">{reporter.name}</span>
                    </div>
                    {reporter.department && <div className="text-[11px] text-ink-subtlest">{reporter.department}</div>}
                  </Td>
                  <Td strong>{reporter.opened}</Td>
                  <Td>{reporter.bugs}</Td>
                  {/* Two ticket types only, so whatever is not a bug is development. */}
                  <Td>{reporter.opened - reporter.bugs}</Td>
                  <Td tone={reporter.chases >= 3 ? "warn" : undefined}>{reporter.chases}</Td>
                  <Td>{reporter.open_now}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Section>
      <Section title="Departments" note="Where the tickets come from this period. Imported Sheet tickets have no department." flush>
        {deptRows.length === 0 ? (
          <Empty>No tickets this period.</Empty>
        ) : (
          <Table>
            <thead>
              <tr className="text-[11px] text-ink-subtle">
                <Th left sticky>
                  Department
                </Th>
                <Th>Submitted</Th>
                <Th>People</Th>
                <Th>Open now</Th>
              </tr>
            </thead>
            <tbody>
              {deptRows.map((departmentRow) => (
                <tr key={`${departmentRow.sys}|${departmentRow.department}`} className="border-t border-line-subtle">
                  <Td left sticky>
                    <div className="flex items-center gap-1.5">
                      <SystemTag code={departmentRow.sys} />
                      <span className={departmentRow.department === "Not given" ? "text-ink-subtlest" : "text-ink"}>{departmentRow.department}</span>
                    </div>
                  </Td>
                  <Td strong>{departmentRow.opened}</Td>
                  <Td>{departmentRow.people}</Td>
                  <Td>{departmentRow.open}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Section>
    </div>
  );
}

const STAGE_COLOR: Partial<Record<Status, string>> = {
  open: "rgb(var(--loz-grey-ink))",
  in_progress: "rgb(var(--loz-blue-ink))",
  testing: "rgb(var(--loz-purple-ink))",
  waiting_reporter: "rgb(var(--loz-orange-ink))",
  on_hold: "rgb(var(--loz-yellow-ink))",
};

const since = (iso: string) => duration((Date.now() - Date.parse(iso)) / 3_600_000);

// Speed is credited to whoever holds the ticket now; hand-overs are rare enough not to skew it.
export function Team({ r, mine, prevLabel }: { r: Report; mine: Mine; prevLabel: string }) {
  const open = mine(r.open_tickets);
  const done = mine(r.done);
  const response = mine(r.response);
  const reopened = mine(r.reopened);
  // "No one" only stands for unassigned open tickets: imported done tickets have no assignee either.
  const names = new Set<string | null>([
    ...open.map((t) => t.assignee),
    ...done.filter((x) => x.period === "now" && x.assignee).map((x) => x.assignee),
  ]);
  const people = [...names]
    .map((name) => {
      const openTickets = open.filter((t) => t.assignee === name);
      const assigneeDone = name === null ? [] : done.filter((x) => x.assignee === name);
      const hours = (period: string) => assigneeDone.filter((x) => x.period === period && x.hours !== null).map((x) => x.hours!);
      return {
        name,
        id: openTickets.find((t) => t.assignee_id)?.assignee_id ?? null,
        open: openTickets,
        byStage: STATUS_COLUMNS.map((st) => openTickets.filter((t) => t.status === st).length),
        overdue: openTickets.filter(pastSla).length,
        sla: slaRate(assigneeDone.filter((x) => x.period === "now")),
        done: assigneeDone.filter((x) => x.period === "now").length,
        doneRows: assigneeDone.filter((x) => x.period === "now"),
        donePrev: assigneeDone.filter((x) => x.period === "prev").length,
        median: percentile(hours("now"), 0.5),
        p90: percentile(hours("now"), 0.9),
        prevMedian: percentile(hours("prev"), 0.5),
        response: name === null ? null : percentile(response.filter((x) => x.assignee === name && x.period === "now" && x.hours !== null).map((x) => x.hours!), 0.5),
        reopened: name === null ? 0 : sum(reopened.filter((x) => x.assignee === name && x.period === "now").map((x) => x.n)),
        oldest: openTickets.map((t) => t.created_at).sort()[0] ?? null,
      };
    })
    .sort((a, b) => (a.name === null ? -1 : b.name === null ? 1 : b.open.length - a.open.length || b.done - a.done));
  const [picked, setPicked] = useState<string | null>(null);
  const key = (name: string | null) => name ?? "";
  const selected = people.find((p) => key(p.name) === picked) ?? people.find((p) => p.name !== null && p.open.length) ?? people[0];
  const maxOpen = Math.max(1, ...people.map((p) => p.open.length));

  return (
    <Section
      title="IT team"
      note={`Open tickets per person right now, and what each finished in this period ("Before" = ${prevLabel}). Click a person to see what they finished each day and their open tickets by stage.`}
    >
      {people.length === 0 ? (
        <Empty>No open or finished tickets.</Empty>
      ) : (
        <>
          <StageLegend />
          <Table>
            <thead>
              <tr className="text-[11px] text-ink-subtle">
                <Th left sticky>
                  IT person
                </Th>
                <Th>Open now</Th>
                <Th left>By stage</Th>
                <Th>Past SLA</Th>
                <Th>Done</Th>
                <Th>Before</Th>
                <Th>Met SLA</Th>
                <Th>Typical time to done</Th>
                <Th>9 in 10 done within</Th>
                <Th>Typical first response</Th>
                <Th>Reopened</Th>
                <Th>Oldest open</Th>
              </tr>
            </thead>
            <tbody>
              {people.map((person) => {
                const on = selected && key(selected.name) === key(person.name);
                return (
                  <tr
                    key={key(person.name)}
                    onClick={() => setPicked(key(person.name))}
                    className={`cursor-pointer border-t border-line-subtle ${on ? "bg-primary-soft" : "hover:bg-surface-2"}`}
                  >
                    <Td left sticky highlight={on}>
                      <button type="button" aria-pressed={on} className="flex items-center gap-1.5 text-left" onClick={() => setPicked(key(person.name))}>
                        <Avatar name={person.name} size={20} />
                        <span className={person.name ? "font-medium text-ink" : "text-loz-orange-ink"}>{person.name ?? "No one assigned"}</span>
                      </button>
                    </Td>
                    <Td strong>{person.open.length}</Td>
                    <td className="min-w-[130px] px-2 py-1.5">
                      <StageBar counts={person.byStage} width={(person.open.length / maxOpen) * 100} />
                    </td>
                    <Td tone={person.overdue ? "bad" : undefined}>{person.overdue}</Td>
                    <Td strong={!!person.name}>{person.name ? person.done : "-"}</Td>
                    <Td>
                      {person.name ? <span className={person.done > person.donePrev ? "text-loz-green-ink" : person.done < person.donePrev ? "text-loz-red-ink" : ""}>{person.donePrev}</span> : "-"}
                    </Td>
                    <Td tone={person.sla !== null && person.sla < 80 ? "bad" : undefined}>{person.name ? pct(person.sla) : "-"}</Td>
                    <Td strong={person.median !== null}>
                      <span className={person.median !== null && person.prevMedian !== null ? (person.median <= person.prevMedian ? "text-loz-green-ink" : "text-loz-red-ink") : ""}>
                        {duration(person.median)}
                      </span>
                    </Td>
                    <Td>{duration(person.p90)}</Td>
                    <Td>{duration(person.response)}</Td>
                    <Td tone={person.reopened ? "warn" : undefined}>{person.reopened}</Td>
                    <Td tone={person.oldest && daysOld(person.oldest) >= 30 ? "bad" : person.oldest && daysOld(person.oldest) >= 7 ? "warn" : undefined}>
                      {person.oldest ? `${daysOld(person.oldest)} d` : "-"}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          <p className="mt-2 text-[12px] text-ink-subtlest">
            Time to done is coloured against the person's own typical time before. A finished ticket counts for whoever held it when it was
            done; first response for whoever picked it up. {SLA_NOTE}
          </p>
          {selected && (
            <>
              {selected.name !== null && <DonePerDay key={key(selected.name)} r={r} name={selected.name} rows={selected.doneRows} />}
              <Queue name={selected.name} id={selected.id} tickets={selected.open} />
            </>
          )}
        </>
      )}
    </Section>
  );
}

function StageLegend() {
  return (
    <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-subtle">
      {STATUS_COLUMNS.map((st) => (
        <span key={st} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: STAGE_COLOR[st] }} />
          {STATUS_LABEL[st]}
        </span>
      ))}
    </div>
  );
}

function StageBar({ counts, width }: { counts: number[]; width: number }) {
  const total = sum(counts);
  if (!total) return <span className="text-[12px] text-ink-disabled">-</span>;
  return (
    <div className="flex h-2.5 overflow-hidden rounded-full bg-surface-2">
      <div className="flex h-full" style={{ width: `${width}%` }}>
        {counts.map((stageCount, i) =>
          stageCount ? (
            <div
              key={STATUS_COLUMNS[i]}
              title={`${STATUS_LABEL[STATUS_COLUMNS[i]]}: ${stageCount}`}
              style={{ width: `${(stageCount / total) * 100}%`, background: STAGE_COLOR[STATUS_COLUMNS[i]] }}
            />
          ) : null,
        )}
      </div>
    </div>
  );
}

function Queue({ name, id, tickets }: { name: string | null; id: number | null; tickets: OpenTicket[] }) {
  const listLink = `/tickets?${new URLSearchParams({ assignee: name === null ? "none" : String(id ?? ""), status: "active" })}`;
  return (
    <div className="mt-4 border-t border-line-subtle pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <Avatar name={name} size={24} />
        <h3 className="text-[14px] font-bold text-ink">{name ?? "No one assigned"}</h3>
        <span className="text-[12px] text-ink-subtle">{tickets.length} open</span>
        {(name === null || id !== null) && tickets.length > 0 && (
          <Link to={listLink} className="ml-auto text-[12px] font-semibold text-primary hover:underline">
            Open in list →
          </Link>
        )}
      </div>
      {tickets.length === 0 ? (
        <Empty>Nothing open right now.</Empty>
      ) : (
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {STATUS_COLUMNS.map((st) => {
            const stageTickets = tickets.filter((t) => t.status === st).sort((a, b) => a.stage_since.localeCompare(b.stage_since));
            return (
              <div key={st} className={`min-w-0 rounded-lg bg-surface-2 p-2 ${stageTickets.length ? "" : "max-lg:hidden"}`}>
                <div className="mb-2 flex items-center gap-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-subtle">
                  <span className="h-2 w-2 rounded-full" style={{ background: STAGE_COLOR[st] }} />
                  {STATUS_LABEL[st]}
                  <span className="ml-auto tabular-nums">{stageTickets.length}</span>
                </div>
                <div className="space-y-1.5">
                  {stageTickets.length === 0 && <div className="px-1 pb-1 text-[12px] text-ink-disabled">None</div>}
                  {stageTickets.map((ticket) => (
                    <Link
                      key={ticket.code}
                      to={`/tickets/${encodeURIComponent(ticket.code)}`}
                      className="block rounded-md border border-line-subtle bg-surface px-2.5 py-2 transition-colors hover:border-primary"
                    >
                      <div className="flex items-center gap-1.5">
                        <TypeIcon type={ticket.type} size={14} />
                        <span className="font-docno text-[11.5px] font-semibold text-ink-subtle">{ticket.code}</span>
                        <span className="ml-auto">
                          <PriorityIcon priority={ticket.priority} />
                        </span>
                      </div>
                      <div className="mt-1 line-clamp-2 text-[12.5px] leading-snug text-ink">{ticket.title}</div>
                      <div className="mt-1.5 text-[11px] text-ink-subtlest">
                        <span className={daysOld(ticket.stage_since) >= 7 ? "font-semibold text-loz-orange-ink" : ""}>{since(ticket.stage_since)} in stage</span>
                        {" · "}open {since(ticket.created_at)}
                      </div>
                      {!ticket.legacy && <SlaLeft t={ticket} />}
                    </Link>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
