import { Link } from "react-router-dom";
import { type Report, type TicketType } from "../../../api/client";
import { SystemTag } from "../../../components/Bits";
import { STATUS_LABEL, TYPES, TYPE_LABEL } from "../../../lib/labels";
import { AGES, shortMonth, sum, daysOld, percentile, duration, slaRate, pct, SLA_NOTE, STATUS_COLUMNS, type Mine, type SystemList } from "./report-math";
import { AgeBars } from "./FlowCharts";
import { SlaTile, Section, Segmented, Tile, Table, Th, Td, Empty } from "./ReportKit";

export function PeriodSection({ r, mine, prevLabel }: { r: Report; mine: Mine; prevLabel: string }) {
  const opened = mine(r.opened);
  const done = mine(r.done);
  const count = (rows: { period: string; n: number }[], period: string) => sum(rows.filter((x) => x.period === period).map((x) => x.n));
  const doneCount = (period: string) => done.filter((x) => x.period === period).length;
  const median = (rows: { period: string; type: TicketType; hours: number | null }[], period: string, type?: TicketType) =>
    percentile(
      rows.filter((x) => x.period === period && (!type || x.type === type) && x.hours !== null).map((x) => x.hours!),
      0.5,
    );
  const response = mine(r.response);
  const reopened = mine(r.reopened);
  return (
    <Section title="This period">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
        <Tile label="Submitted" value={count(opened, "now")} note={vsCount(count(opened, "now"), count(opened, "prev"), prevLabel)} />
        <Tile label="Done" value={doneCount("now")} note={vsCount(doneCount("now"), doneCount("prev"), prevLabel)} goodWhenUp />
        <SlaTile now={slaRate(done.filter((x) => x.period === "now"))} before={slaRate(done.filter((x) => x.period === "prev"))} />
        <Tile label="Bug: typical time to done" value={duration(median(done, "now", "bug"))} note={vsTime(median(done, "now", "bug"), median(done, "prev", "bug"))} />
        <Tile
          label="Development: typical time to done"
          value={duration(median(done, "now", "development"))}
          note={vsTime(median(done, "now", "development"), median(done, "prev", "development"))}
        />
        <Tile label="Typical first response" value={duration(median(response, "now"))} note={vsTime(median(response, "now"), median(response, "prev"))} />
        <Tile
          label="Reopened after done"
          value={count(reopened, "now")}
          note={vsCount(count(reopened, "now"), count(reopened, "prev"), prevLabel)}
          tone={count(reopened, "now") ? "warn" : undefined}
        />
      </div>
      <p className="mt-2 text-[12px] text-ink-subtlest">
        Typical = median: half the tickets took less, half took more. First response = submitted until someone picked it up. {SLA_NOTE}
      </p>
    </Section>
  );
}

export function OpenBySystem({ r, systems, system }: { r: Report; systems: SystemList; system: string | null }) {
  const doneBySys = (code: string) => r.done.filter((x) => x.period === "now" && x.sys === code).length;
  const rows = systems.map((systemRow) => {
    const systemActive = r.active.filter((x) => x.sys === systemRow.code);
    const countActive = (matches: (x: Report["active"][number]) => boolean) => sum(systemActive.filter(matches).map((x) => x.n));
    const oldest = systemActive.map((x) => x.oldest).sort()[0];
    return {
      ...systemRow,
      total: countActive(() => true),
      byStatus: STATUS_COLUMNS.map((st) => countActive((x) => x.status === st)),
      unassigned: countActive((x) => x.unassigned),
      byAge: AGES.map((g) => countActive((x) => x.age === g.key)),
      oldestDays: oldest ? daysOld(oldest) : null,
      done: doneBySys(systemRow.code),
    };
  });
  rows.sort((a, b) => b.total - a.total);
  const totals = {
    total: sum(rows.map((x) => x.total)),
    byStatus: STATUS_COLUMNS.map((_, i) => sum(rows.map((x) => x.byStatus[i]))),
    unassigned: sum(rows.map((x) => x.unassigned)),
    byAge: AGES.map((_, i) => sum(rows.map((x) => x.byAge[i]))),
    done: sum(rows.map((x) => x.done)),
  };
  return (
    <Section title="Open tickets per system" note="Right now, all systems. Click a system to see its open tickets.">
      <Table>
        <thead>
          <tr className="text-[11px] text-ink-subtle">
            <Th left sticky>
              System
            </Th>
            <Th>Total open</Th>
            {STATUS_COLUMNS.map((s) => (
              <Th key={s}>{STATUS_LABEL[s]}</Th>
            ))}
            <Th>No one assigned</Th>
            {AGES.map((g) => (
              <Th key={g.key}>{g.label}</Th>
            ))}
            <Th>Oldest</Th>
            <Th>Done this period</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((systemRow) => (
            <tr key={systemRow.code} className={`border-t border-line-subtle ${systemRow.code === system ? "bg-primary-soft" : ""}`}>
              <Td left sticky highlight={systemRow.code === system}>
                <Link to={`/tickets?system=${encodeURIComponent(systemRow.code)}&status=active&sort=created&dir=asc`} className="text-ink hover:text-primary hover:underline">
                  {systemRow.name}
                </Link>
              </Td>
              <Td strong>{systemRow.total}</Td>
              {systemRow.byStatus.map((ticketCount, i) => (
                <Td key={STATUS_COLUMNS[i]}>{ticketCount}</Td>
              ))}
              <Td tone={systemRow.unassigned ? "warn" : undefined}>{systemRow.unassigned}</Td>
              {systemRow.byAge.map((ticketCount, i) => (
                <Td key={AGES[i].key} tone={ticketCount && i === 3 ? "bad" : ticketCount && i >= 1 ? "warn" : undefined}>
                  {ticketCount}
                </Td>
              ))}
              <Td>{systemRow.oldestDays === null ? "-" : `${systemRow.oldestDays} d`}</Td>
              <Td>{systemRow.done}</Td>
            </tr>
          ))}
          <tr className="border-t border-line font-semibold">
            <Td left sticky>
              All systems
            </Td>
            <Td strong>{totals.total}</Td>
            {totals.byStatus.map((ticketCount, i) => (
              <Td key={STATUS_COLUMNS[i]}>{ticketCount}</Td>
            ))}
            <Td>{totals.unassigned}</Td>
            {totals.byAge.map((ticketCount, i) => (
              <Td key={AGES[i].key}>{ticketCount}</Td>
            ))}
            <Td>-</Td>
            <Td>{totals.done}</Td>
          </tr>
        </tbody>
      </Table>
      <AgeBars rows={rows} />
    </Section>
  );
}

export function Modules({ r, mine }: { r: Report; mine: Mine }) {
  const rows = mine(r.modules);
  const done = mine(r.done).filter((x) => x.period === "now");
  const named = rows.filter((x) => x.module);
  const moduleRows = rows
    .map((x) => {
      const moduleDone = done.filter((y) => y.sys === x.sys && y.module === x.module);
      return { ...x, done: moduleDone.length, sla: slaRate(moduleDone) };
    })
    .filter((x) => x.opened || x.open_now)
    .sort((a, b) => b.opened - a.opened || b.open_now - a.open_now)
    .slice(0, 15);
  return (
    <Section
      title="By module"
      note="Which part of each system the tickets are about. Systems send the module with each ticket; IT can set or correct it on the ticket page."
    >
      {named.length === 0 ? (
        <Empty>No module set on any ticket yet. Set one on a ticket's page, or have the system send `module` with each ticket.</Empty>
      ) : (
        <Table>
          <thead>
            <tr className="text-[11px] text-ink-subtle">
              <Th left sticky>
                Module
              </Th>
              <Th>Submitted</Th>
              <Th>Bug</Th>
              <Th>Dev</Th>
              <Th>Open now</Th>
              <Th>Done</Th>
              <Th>Met SLA</Th>
            </tr>
          </thead>
          <tbody>
            {moduleRows.map((x) => (
              <tr key={`${x.sys}|${x.module ?? ""}`} className="border-t border-line-subtle">
                <Td left sticky>
                  <div className="flex items-center gap-1.5">
                    <SystemTag code={x.sys} />
                    <span className={x.module ? "text-ink" : "text-ink-subtlest"}>{x.module ?? "Not set"}</span>
                  </div>
                </Td>
                <Td strong>{x.opened}</Td>
                <Td>{x.bugs}</Td>
                <Td>{x.opened - x.bugs}</Td>
                <Td>{x.open_now}</Td>
                <Td>{x.done}</Td>
                <Td tone={x.sla !== null && x.sla < 80 ? "bad" : undefined}>{pct(x.sla)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Section>
  );
}

export function SubmittedTable({
  r,
  systems,
  system,
  tableType,
  onType,
}: {
  r: Report;
  systems: SystemList;
  system: string | null;
  tableType: TicketType;
  onType: (t: TicketType) => void;
}) {
  const count = (k: string, sys?: string) => sum(r.flow_opened.filter((x) => x.k === k && x.type === tableType && (!sys || x.sys === sys)).map((x) => x.n));
  const shown = systems.filter((s) => !system || s.code === system);
  return (
    <Section
      title={`${TYPE_LABEL[tableType]} tickets submitted per system`}
      action={<Segmented options={TYPES.map((t) => ({ value: t, label: TYPE_LABEL[t] }))} value={tableType} onChange={(v) => onType(v as TicketType)} />}
    >
      <Table>
        <thead>
          <tr className="text-[11px] text-ink-subtle">
            <Th left sticky>
              System
            </Th>
            {r.keys.map((k) => (
              <Th key={k} highlight={k === r.today}>
                {r.daily ? Number(k.slice(8)) : `${shortMonth(k)} ${k.slice(2, 4)}`}
              </Th>
            ))}
            <Th>Total</Th>
          </tr>
        </thead>
        <tbody>
          {[...shown.map((shownSystem) => ({ code: shownSystem.code, name: shownSystem.name })), ...(shown.length > 1 ? [{ code: "", name: "All systems" }] : [])].map((systemRow) => {
            const cells = r.keys.map((k) => count(k, systemRow.code || undefined));
            return (
              <tr key={systemRow.code || "all"} className={`border-t border-line-subtle ${systemRow.code ? "" : "font-semibold"}`}>
                <Td left sticky>
                  {systemRow.name}
                </Td>
                {cells.map((cellCount, i) => (
                  <td key={r.keys[i]} className={`px-2 py-1.5 text-right ${cellCount ? "text-ink" : "text-ink-disabled"}`}>
                    {cellCount}
                  </td>
                ))}
                <Td>{sum(cells)}</Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Section>
  );
}

// "good" here means the number went down; Tile flips it for counts where up is good.
function vsCount(now: number, before: number, label: string) {
  if (now === before) return { text: `Same as ${label}` };
  return { text: `${now > before ? "+" : "−"}${Math.abs(now - before)} vs ${label} (${before})`, good: now < before };
}

function vsTime(now: number | null, before: number | null) {
  if (now === null || before === null) return before === null ? undefined : { text: `Before: ${duration(before)}` };
  return { text: `Before: ${duration(before)}`, good: now <= before };
}
