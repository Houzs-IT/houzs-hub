import { useState } from "react";
import type { BillingData as Data } from "../../api/client";
import { hasStatement, NO_STATEMENT, thisMonth } from "./billing-months";
import { monthName, monthOf, NOT_MATCHED, lookup, pct, rm, sum, TH } from "./BillingStatements";

export function Monthly({ data }: { data: Data }) {
  const { companyOf, companies } = lookup(data);
  const months = [...new Set([thisMonth(), ...data.lines.map((l) => monthOf(l.txnDate))])].sort().reverse();
  const latest = [...new Set(data.lines.map((l) => monthOf(l.txnDate)))].sort().reverse()[0] ?? thisMonth();
  const [month, setMonth] = useState(latest);
  const lines = data.lines.filter((l) => monthOf(l.txnDate) === month);
  const total = sum(lines);
  const groups = [...companies, NOT_MATCHED];
  const cards = [...new Set(lines.map((l) => l.card || "Card not known"))].sort();

  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <select className="input" value={month} onChange={(event) => setMonth(event.target.value)} aria-label="Month">
          {months.map((m) => (
            <option key={m} value={m}>
              {monthName(m)}
            </option>
          ))}
        </select>
        <div className="card px-4 py-2">
          <span className="section-title">Total for the month</span>
          <div className="text-display-sm font-extrabold tabular-nums text-ink">{rm(total)}</div>
        </div>
        <span className="text-xs text-ink-subtle">{lines.length} statement line(s), as charged to the cards</span>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <section className="card overflow-x-auto" aria-label="By company">
          <table className="w-full border-collapse text-body">
            <thead>
              <tr>
                {["By company", "Amount", "% of month"].map((h, i) => (
                  <th key={h} className={`${TH} ${i ? "text-right" : "text-left"}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const amt = sum(lines.filter((l) => companyOf(l) === g));
                return (
                  <tr key={g} className="border-b border-line-subtle last:border-0">
                    <td className={`px-3 py-2 pl-4 ${g === NOT_MATCHED ? "text-loz-orange-ink" : "text-ink"}`}>{g}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{rm(amt)}</td>
                    <td className="px-3 py-2 pr-4 text-right tabular-nums text-ink-subtle">{pct(amt, total)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
        <section className="card overflow-x-auto" aria-label="By card">
          <table className="w-full border-collapse text-body">
            <thead>
              <tr>
                {["By card", "Lines", "Amount"].map((h, i) => (
                  <th key={h} className={`${TH} ${i ? "text-right" : "text-left"}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cards.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-4 py-3 text-ink-subtle">
                    Nothing on the cards this month yet.
                  </td>
                </tr>
              )}
              {cards.map((cn) => {
                const ls = lines.filter((l) => (l.card || "Card not known") === cn);
                return (
                  <tr key={cn} className="border-b border-line-subtle last:border-0">
                    <td className="px-3 py-2 pl-4 text-ink">{cn}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{ls.length}</td>
                    <td className="px-3 py-2 pr-4 text-right tabular-nums">{rm(sum(ls))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      </div>
    </>
  );
}

export function Trend({ data }: { data: Data }) {
  const { companyOf, isAi, companies } = lookup(data);
  const first = data.lines.map((l) => monthOf(l.txnDate)).sort()[0];
  const start = new Date(`${first ?? thisMonth()}-01T00:00:00`);
  if (!first) start.setMonth(start.getMonth() - 5);
  const months: string[] = [];
  for (const cursor = new Date(start); months.length < 24; cursor.setMonth(cursor.getMonth() + 1)) {
    const monthKey = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`;
    months.push(monthKey);
    if (monthKey >= thisMonth()) break;
  }
  const rows = months.map((m) => {
    const ls = data.lines.filter((l) => monthOf(l.txnDate) === m);
    return { m, total: sum(ls), ai: sum(ls.filter(isAi)), by: companies.map((co) => sum(ls.filter((l) => companyOf(l) === co))) };
  });
  const peak = Math.max(1, ...rows.map((r) => r.total));

  return (
    <>
      <p className="mt-4 text-body text-ink-subtle">
        Card charges by month, in ringgit, from the Statements tab. AI is every charge matched to a service of type AI.
      </p>
      <div className="card mt-3 overflow-x-auto">
        <table className="w-full border-collapse text-body">
          <thead>
            <tr>
              {["Month", "Total", ...companies, "AI", "AI share", "vs last month", ""].map((h, i) => (
                <th key={`${h}${i}`} className={`${TH} ${i === 0 || i === companies.length + 5 ? "text-left" : "text-right"}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              if (!hasStatement(data.lines, r.m))
                return (
                  <tr key={r.m} className="border-b border-line-subtle last:border-0">
                    <td className="whitespace-nowrap px-3 py-2 pl-4 text-ink">{monthName(r.m)}</td>
                    <td colSpan={companies.length + 5} className="px-3 py-2 pr-4 text-right text-ink-subtle">
                      {NO_STATEMENT}
                    </td>
                  </tr>
                );
              const prev = rows[i - 1]?.total ?? 0;
              const change = prev && r.total ? Math.round((r.total / prev - 1) * 1000) / 10 : null;
              return (
                <tr key={r.m} className="border-b border-line-subtle last:border-0">
                  <td className="whitespace-nowrap px-3 py-2 pl-4 text-ink">{monthName(r.m)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums">{rm(r.total)}</td>
                  {r.by.map((v, k) => (
                    <td key={k} className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink-subtle">
                      {rm(v)}
                    </td>
                  ))}
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink-subtle">{rm(r.ai)}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-ink-subtle">{pct(r.ai, r.total)}</td>
                  <td className={`px-3 py-2 text-right tabular-nums ${change === null ? "text-ink-subtlest" : change > 0 ? "text-loz-red-ink" : "text-loz-green-ink"}`}>
                    {change === null ? "-" : `${change > 0 ? "+" : ""}${change}%`}
                  </td>
                  <td className="w-40 px-3 py-2 pr-4">
                    <div className="h-2 rounded bg-surface-dim">
                      <div className="h-2 rounded bg-primary" style={{ width: `${(r.total / peak) * 100}%` }} />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
