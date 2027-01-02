import { Download } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { type BillingData as Data, type ChargeRow } from "../../../api/client";
import { NONE, partIn, useChargeEditor } from "../BillingCharge";
import { hasStatement, latestStatementMonth, listBillingMonths, NO_STATEMENT, thisMonth } from "../billing-months";
import { monthName, monthOf, pct, rm, TH } from "../BillingStatements";
import { allSystemsOf, fixedPerMonth, live, MIN_SHARE, type T, type Unmatched } from "../billing-systems-data";
import { Change, Fixed, Tile } from "./SystemsKit";
import { OneSystem } from "./OneSystem";
import { USAGE_VENDORS, VendorUsage } from "./VendorUsage";

const UNMATCHED = "unmatched";
const prevMonth = (month: string) => {
  const date = new Date(`${month}-01T00:00:00`);
  date.setMonth(date.getMonth() - 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};
const isUse = (charge: ChargeRow) => charge.billed === "credit" || charge.billed === "usage";

export function SystemsOverview({ data, setData, canEdit }: { data: Data; setData: (d: Data) => void; canEdit: boolean }) {
  const [params, setParams] = useSearchParams();
  const views = [...data.systems.map((s) => [s.code, s.name] as const), [NONE, "No system yet"] as const];
  const view = views.find(([k]) => k === params.get("system"))?.[0] ?? "";
  const pick = (systemCode: string) => setParams(systemCode ? { tab: "overview", system: systemCode } : { tab: "overview" }, { replace: true });

  const months = listBillingMonths(data);
  const latestStatement = latestStatementMonth(data.lines);
  const [month, setMonth] = useState(latestStatement ?? thisMonth());
  const missing = months.filter((monthKey) => !latestStatement || monthKey > latestStatement).reverse();
  const before = prevMonth(month);

  const byRegister = new Map(data.charges.filter((charge) => charge.registerId).map((charge) => [charge.registerId, charge]));
  const paidByCharge = new Map<string, number>();
  let unmatched = 0;
  let unmatchedBefore = 0;
  let unmatchedLines = 0;
  for (const line of data.lines) {
    const lineMonth = monthOf(line.txnDate);
    if (lineMonth !== month && lineMonth !== before) continue;
    const charge = byRegister.get(line.registerId);
    if (!charge) {
      if (lineMonth === month) {
        unmatched += line.amountMyr;
        unmatchedLines += 1;
      } else unmatchedBefore += line.amountMyr;
      continue;
    }
    const paidKey = `${charge.id}|${lineMonth}`;
    paidByCharge.set(paidKey, (paidByCharge.get(paidKey) ?? 0) + line.amountMyr);
  }
  const paid = (charge: ChargeRow, monthKey: string) => paidByCharge.get(`${charge.id}|${monthKey}`) ?? 0;

  const totalsFor = (code: string) => {
    const systemTotals = { services: 0, open: 0, paid: 0, before: 0, use: 0, usd: 0, myr: 0 };
    for (const charge of data.charges) {
      const part = partIn(charge, code, data, month);
      const partBefore = partIn(charge, code, data, before);
      if (!part && !partBefore) continue;
      // A sliver of a usage split (e.g. 0.1% from a workspace with no system) counts as money, not as a service.
      const counts = part >= MIN_SHARE;
      if (counts && live(charge)) systemTotals.services += 1;
      if (counts && (charge.status === "to_confirm" || charge.status === "to_fill_in")) systemTotals.open += 1;
      systemTotals.paid += paid(charge, month) * part;
      systemTotals.before += paid(charge, before) * partBefore;
      if (isUse(charge)) systemTotals.use += paid(charge, month) * part;
      const fixed = fixedPerMonth(charge);
      systemTotals.usd += fixed.usd * part;
      systemTotals.myr += fixed.myr * part;
    }
    return systemTotals;
  };

  const { open, editor } = useChargeEditor(data, setData);

  return (
    <>
      <div role="tablist" aria-label="System" className="mt-4 flex flex-wrap gap-1.5">
        {[["", "All systems"] as const, ...views].map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={view === k}
            onClick={() => pick(k)}
            className={`tap rounded-full border px-3 py-1 text-meta font-semibold ${
              view === k ? "border-primary bg-primary text-surface" : "border-line text-ink-subtle hover:text-ink"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select className="input" value={month} onChange={(event) => setMonth(event.target.value)} aria-label="Month">
          {months.map((m) => (
            <option key={m} value={m}>
              {monthName(m)}
            </option>
          ))}
        </select>
        <details className="text-xs text-ink-subtle"><summary className="tap inline-flex cursor-pointer items-center font-semibold">How this is counted</summary>Paid = card statement lines that month. Fixed = latest bills, yearly ones ÷ 12.</details>
        <button
          className="btn-default ml-auto h-8 px-3"
          title={`Download ${monthName(month)} as an Excel file: summary, by vendor, charges, AI usage, invoices and statement lines`}
          onClick={() =>
            void import("../billing-export").then(({ downloadBillingExport }) =>
              downloadBillingExport({ data, month, before, paid, totalsFor, unmatched: { now: unmatched, before: unmatchedBefore, lines: unmatchedLines } }),
            )
          }
        >
          <Download className="h-3.5 w-3.5" /> Export to Excel
        </button>
      </div>

      {missing.length > 0 && (
        <p className="mt-2 text-meta text-loz-orange-ink">
          {NO_STATEMENT} for {missing.map(monthName).join(", ")}. Add card statements on the Statements tab.
        </p>
      )}

      {view === "" ? (
        <>
          <AllSystems data={data} month={month} totalsFor={totalsFor} unmatched={{ now: unmatched, before: unmatchedBefore, lines: unmatchedLines }} pick={pick} />
          {USAGE_VENDORS.map((v) => (
            <VendorUsage key={v.vendor} v={v} data={data} setData={setData} month={month} canEdit={canEdit} />
          ))}
        </>
      ) : (
        <OneSystem
          data={data}
          code={view}
          month={month}
          t={totalsFor(view)}
          paid={paid}
          before={before}
          canEdit={canEdit}
          open={open}
        />
      )}
      {editor}
    </>
  );
}

function AllSystems(props: {
  data: Data;
  month: string;
  totalsFor: (code: string) => T;
  unmatched: Unmatched;
  pick: (v: string) => void;
}) {
  const { data, month, totalsFor, unmatched, pick } = props;
  const { rows, all, services, noSystem, notChecked, toConfirm } = allSystemsOf(data, month, totalsFor, unmatched);
  const known = hasStatement(data.lines, month);
  const paidText = (amount: number) => (known ? rm(amount) : NO_STATEMENT);
  const beforeText = (amount: number) => (hasStatement(data.lines, prevMonth(month)) ? rm(amount) : NO_STATEMENT);

  return (
    <>
      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label={`Paid in ${monthName(month)}`} value={paidText(all.paid)} note="on the company cards" />
        <Tile label="Fixed plans" value={<Fixed usd={all.usd} myr={all.myr} />} note="a month, from latest bills" />
        <Tile label="Per credit / per use" value={paidText(all.use)} note={known ? `paid in ${monthName(month)}, ${pct(all.use, all.paid)} of the month` : `paid in ${monthName(month)}`} />
        <Tile
          label="Not checked"
          value={known ? String(notChecked) : NO_STATEMENT}
          note={`statement lines in ${monthName(month)} with no invoice${noSystem ? ` · ${noSystem} charge(s) with no system` : ""}`}
        />
      </div>

      <section className="mt-6" aria-label="By system">
        <h2 className="section-title">By system</h2>
        <div className="card mt-2 overflow-x-auto">
          <table className="w-full border-collapse text-body">
            <thead>
              <tr>
                {["System", "Services", `Paid ${monthName(month)}`, "Month before", "Change", "Fixed a month", "Per credit / use", "To confirm"].map((h, i) => (
                  <th key={h} className={`${TH} whitespace-nowrap ${i ? "text-right" : "text-left"}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ code, name, t }) => (
                <tr key={code} className="border-b border-line-subtle last:border-0">
                  <td className={`px-3 py-2 pl-4 font-medium ${code === NONE ? "text-loz-orange-ink" : "text-ink"}`}>
                    <button className="text-left hover:underline" onClick={() => pick(code)}>
                      {name}
                    </button>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{t.services}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums">{paidText(t.paid)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink-subtle">{beforeText(t.before)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    <Change now={t.paid} before={t.before} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                    <Fixed usd={t.usd} myr={t.myr} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{paidText(t.use)}</td>
                  <td className="px-3 py-2 pr-4 text-right tabular-nums">{t.open || "-"}</td>
                </tr>
              ))}
              <tr className="border-b border-line-subtle">
                <td className="px-3 py-2 pl-4 text-loz-orange-ink">Statement lines not matched</td>
                <td className="px-3 py-2 text-right tabular-nums text-ink-subtle">{unmatched.lines || "-"}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums">{paidText(unmatched.now)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-ink-subtle">{beforeText(unmatched.before)}</td>
                <td colSpan={4} className="px-3 py-2 pr-4 text-right text-xs text-ink-subtle">
                  Match them on the Statements tab
                </td>
              </tr>
              <tr className="bg-surface-dim font-bold">
                <td className="px-3 py-2 pl-4 text-ink">Total</td>
                <td className="px-3 py-2 text-right tabular-nums">{services}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{paidText(all.paid)}</td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{beforeText(all.before)}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  <Change now={all.paid} before={all.before} />
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                  <Fixed usd={all.usd} myr={all.myr} />
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{paidText(all.use)}</td>
                <td className="px-3 py-2 pr-4 text-right tabular-nums">{toConfirm}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
