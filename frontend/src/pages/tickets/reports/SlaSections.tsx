import { type ReactNode } from "react";
import { Link } from "react-router-dom";
import { type Priority, type Report, type TicketType } from "../../../api/client";
import { Avatar, Lozenge, PriorityIcon, TypeIcon } from "../../../components/Bits";
import { PRIORITIES, PRIORITY_LABEL, TYPES, TYPE_LABEL } from "../../../lib/labels";
import { BAR, sum, daysOld, percentile, duration, slaRate, pct, pastSla, slaTarget, SLA_NOTE, type Mine, type SystemList } from "./report-math";
import { SlaPill, Section, Table, Th, Td, Empty } from "./ReportKit";

export function Oldest({ r, mine }: { r: Report; mine: Mine }) {
  const rows = mine(r.open_tickets)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .slice(0, 10);
  return (
    <Section title="Oldest open tickets" note="The ten waiting longest, whatever their status.">
      {rows.length === 0 ? (
        <Empty>No open tickets.</Empty>
      ) : (
        <ul className="divide-y divide-line-subtle">
          {rows.map((ticket) => (
            <li key={ticket.code}>
              <Link to={`/tickets/${encodeURIComponent(ticket.code)}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded px-1 py-2 hover:bg-surface-2">
                <span className="w-12 shrink-0 text-[15px] font-extrabold tabular-nums text-loz-red-ink">{daysOld(ticket.created_at)} d</span>
                <TypeIcon type={ticket.type} size={14} />
                <span className="font-docno text-[12px] font-semibold text-ink-subtle">{ticket.code}</span>
                <span className="min-w-0 flex-1 basis-40 truncate text-[13px] text-ink">{ticket.title}</span>
                <PriorityIcon priority={ticket.priority} />
                {pastSla(ticket) && <SlaPill />}
                <Lozenge status={ticket.status} />
                <span className="flex items-center gap-1.5 text-[12px] text-ink-subtle">
                  <Avatar name={ticket.assignee} size={18} />
                  <span className="max-sm:hidden">{ticket.assignee ?? "No one"}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function Speed({ r, mine, prevLabel }: { r: Report; mine: Mine; prevLabel: string }) {
  const done = mine(r.done);
  const response = mine(r.response);
  const groups: { label: ReactNode; type: TicketType; priority?: Priority }[] = TYPES.flatMap((type) => [
    {
      label: (
        <span className="flex items-center gap-1.5 font-semibold">
          <TypeIcon type={type} size={14} />
          {TYPE_LABEL[type]}
        </span>
      ),
      type,
    },
    ...PRIORITIES.map((priority) => ({
      label: (
        <span className="flex items-center gap-1 pl-5 text-ink-subtle">
          <PriorityIcon priority={priority} />
          {PRIORITY_LABEL[priority]}
          <span className="text-[11px] text-ink-subtlest">· SLA {slaTarget(priority)}</span>
        </span>
      ),
      type,
      priority,
    })),
  ]);
  return (
    <Section title="Speed: bug vs development" note={`Tickets done in this period. "Before" is the typical time to done in ${prevLabel}. ${SLA_NOTE}`}>
      <Table>
        <thead>
          <tr className="text-[11px] text-ink-subtle">
            <Th left sticky>
              Type
            </Th>
            <Th>Done</Th>
            <Th>Typical first response</Th>
            <Th>Typical time to done</Th>
            <Th>Excl. waiting on reporter</Th>
            <Th>9 in 10 done within</Th>
            <Th>Before</Th>
            <Th>Met SLA</Th>
            <Th>Still open</Th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g, i) => {
            const match = (x: { type: TicketType; priority: Priority }) => x.type === g.type && (!g.priority || x.priority === g.priority);
            const hours = (rows: { type: TicketType; priority: Priority; period: string; hours: number | null }[], p: string) =>
              rows.filter((x) => match(x) && x.period === p && x.hours !== null).map((x) => x.hours!);
            const doneNow = done.filter((x) => match(x) && x.period === "now");
            const itMedian = percentile(doneNow.filter((x) => x.it_hours !== null).map((x) => x.it_hours!), 0.5);
            const rate = slaRate(doneNow);
            const now = hours(done, "now");
            const med = percentile(now, 0.5);
            const prev = percentile(hours(done, "prev"), 0.5);
            const open = sum(mine(r.active).filter(match).map((x) => x.n));
            return (
              <tr key={i} className={`border-t ${g.priority ? "border-line-subtle" : "border-line"}`}>
                <Td left sticky>
                  {g.label}
                </Td>
                <Td strong={!g.priority}>{done.filter((x) => match(x) && x.period === "now").length}</Td>
                <Td>{duration(percentile(hours(response, "now"), 0.5))}</Td>
                <Td strong={!g.priority}>{duration(med)}</Td>
                <Td>{duration(itMedian)}</Td>
                <Td>{duration(percentile(now, 0.9))}</Td>
                <Td>
                  <span className={med !== null && prev !== null ? (med <= prev ? "text-loz-green-ink" : "text-loz-red-ink") : ""}>{duration(prev)}</span>
                </Td>
                <Td tone={rate !== null && rate < 80 ? "bad" : undefined}>{pct(rate)}</Td>
                <Td>{open}</Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Section>
  );
}

export function Scorecard({ r, systems, system }: { r: Report; systems: SystemList; system: string | null }) {
  const totalNow = sum(r.opened.filter((x) => x.period === "now").map((x) => x.n));
  const rows = systems.map((systemRow) => {
    const opened = r.opened.filter((x) => x.sys === systemRow.code);
    const now = sum(opened.filter((x) => x.period === "now").map((x) => x.n));
    const prev = sum(opened.filter((x) => x.period === "prev").map((x) => x.n));
    const bugs = sum(opened.filter((x) => x.period === "now" && x.type === "bug").map((x) => x.n));
    const done = r.done.filter((x) => x.sys === systemRow.code && x.period === "now");
    const bugHours = done.filter((x) => x.type === "bug" && x.hours !== null).map((x) => x.hours!);
    const reporters = r.reporters.filter((x) => x.sys === systemRow.code && x.opened > 0).length;
    const chases = sum(r.follow_ups.filter((x) => x.sys === systemRow.code).map((x) => x.n));
    const reopened = sum(r.reopened.filter((x) => x.sys === systemRow.code && x.period === "now").map((x) => x.n));
    const open = sum(r.active.filter((x) => x.sys === systemRow.code).map((x) => x.n));
    return { ...systemRow, now, prev, bugs, done: done.length, bugMedian: percentile(bugHours, 0.5), sla: slaRate(done), reporters, chases, reopened, open };
  });
  rows.sort((a, b) => b.now - a.now || b.open - a.open);
  const maxShare = Math.max(1, ...rows.map((x) => x.now));
  return (
    <Section title="Systems compared" note="Who raises the most this period. All systems, whatever the filter above.">
      <Table>
        <thead>
          <tr className="text-[11px] text-ink-subtle">
            <Th left sticky>
              System
            </Th>
            <Th left>Share of submitted</Th>
            <Th>Submitted</Th>
            <Th>Before</Th>
            <Th>Bug share</Th>
            <Th>Done</Th>
            <Th>Typical bug fix</Th>
            <Th>Met SLA</Th>
            <Th>Reopened</Th>
            <Th>People reporting</Th>
            <Th>Reporter follow-ups</Th>
            <Th>Open now</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((systemRow) => (
            <tr key={systemRow.code} className={`border-t border-line-subtle ${systemRow.code === system ? "bg-primary-soft" : ""}`}>
              <Td left sticky highlight={systemRow.code === system}>
                {systemRow.name}
              </Td>
              <td className="min-w-[120px] px-2 py-1.5">
                <div className="flex items-center gap-2">
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-2">
                    <div className="h-full rounded-full" style={{ width: `${(systemRow.now / maxShare) * 100}%`, background: BAR.submitted }} />
                  </div>
                  <span className="w-9 text-right text-[12px] tabular-nums text-ink-subtle">{totalNow ? Math.round((systemRow.now / totalNow) * 100) : 0}%</span>
                </div>
              </td>
              <Td strong>{systemRow.now}</Td>
              <Td>
                <span className={systemRow.now > systemRow.prev ? "text-loz-red-ink" : systemRow.now < systemRow.prev ? "text-loz-green-ink" : ""}>{systemRow.prev}</span>
              </Td>
              <Td>{systemRow.now ? `${Math.round((systemRow.bugs / systemRow.now) * 100)}%` : "-"}</Td>
              <Td>{systemRow.done}</Td>
              <Td>{duration(systemRow.bugMedian)}</Td>
              <Td tone={systemRow.sla !== null && systemRow.sla < 80 ? "bad" : undefined}>{pct(systemRow.sla)}</Td>
              <Td tone={systemRow.reopened ? "warn" : undefined}>{systemRow.reopened}</Td>
              <Td>{systemRow.reporters}</Td>
              <Td>{systemRow.chases}</Td>
              <Td>{systemRow.open}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Section>
  );
}
