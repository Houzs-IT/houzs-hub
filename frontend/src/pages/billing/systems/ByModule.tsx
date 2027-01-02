import { Fragment } from "react";
import { type BillingData as Data, type ChargeRow } from "../../../api/client";
import { areaRank } from "../BillingCharge";
import { hasStatement, NO_STATEMENT } from "../billing-months";
import { monthName, pct, rm, TH } from "../BillingStatements";
import { modulesOf } from "../billing-systems-data";
import { Fixed } from "./SystemsKit";

export function ByModule({ data, code, month, total, paid }: { data: Data; code: string; month: string; total: number; paid: (c: ChargeRow, m: string) => number }) {
  const rows = modulesOf(data, code, month, paid);
  if (!rows.length) return null;
  const all = rows.reduce(
    (a, areaRow) => ({ paid: a.paid + areaRow.paid, usd: a.usd + areaRow.usd, myr: a.myr + areaRow.myr, useUsd: a.useUsd + areaRow.useUsd, useMyr: a.useMyr + areaRow.useMyr }),
    { paid: 0, usd: 0, myr: 0, useUsd: 0, useMyr: 0 },
  );
  const known = hasStatement(data.lines, month);
  const paidText = (amount: number) => (known ? rm(amount) : NO_STATEMENT);
  return (
    <section className="mt-6" aria-label="By module">
      <h2 className="section-title">By module</h2>
      <p className="mt-1 text-meta text-ink-subtle">
        AI usage goes to the module each feature belongs to. A charge with no module set is for the whole system and counts as Infrastructure.
        Usage is the vendor's real cost this month (Anthropic AI, Meta WhatsApp), shown even when its top-up is not yet matched to a card statement.
      </p>
      <div className="card mt-2 overflow-x-auto">
        <table className="w-full border-collapse text-body">
          <thead>
            <tr>
              {["Module", `Paid ${monthName(month)}`, "Share of paid", "Fixed a month", `Usage ${monthName(month)}`].map((h, i) => (
                <th key={h} className={`${TH} whitespace-nowrap ${i ? "text-right" : "text-left"}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((areaRow) => (
              <Fragment key={areaRow.area}>
                <tr className="border-b border-line-subtle">
                  <td className={`px-3 py-2 pl-4 font-semibold ${areaRank(areaRow.area) ? "text-ink-subtle" : "text-ink"}`}>{areaRow.area}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-semibold tabular-nums">{paidText(areaRow.paid)}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-ink-subtle">{pct(areaRow.paid, all.paid)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                    <Fixed usd={areaRow.usd} myr={areaRow.myr} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 pr-4 text-right font-semibold tabular-nums">
                    <Fixed usd={areaRow.useUsd} myr={areaRow.useMyr} />
                  </td>
                </tr>
                {areaRow.parts.map((modulePart) => (
                  <tr key={modulePart.key} className="border-b border-line-subtle text-meta">
                    <td className="px-3 py-1.5 pl-9">
                      <div className="text-ink-subtle">{modulePart.label}</div>
                      <div className="text-label text-ink-subtlest">{modulePart.sub}</div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-ink-subtle">{!known ? NO_STATEMENT : modulePart.paid ? rm(modulePart.paid) : "-"}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-ink-subtlest">{pct(modulePart.paid, all.paid)}</td>
                    <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-ink-subtle">
                      <Fixed usd={modulePart.usd} myr={modulePart.myr} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-1.5 pr-4 text-right tabular-nums text-ink-subtle">
                      <Fixed usd={modulePart.useUsd} myr={modulePart.useMyr} />
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
            <tr className="bg-surface-dim font-bold">
              <td className="px-3 py-2 pl-4 text-ink">Total</td>
              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{paidText(all.paid)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{pct(all.paid, all.paid)}</td>
              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                <Fixed usd={all.usd} myr={all.myr} />
              </td>
              <td className="whitespace-nowrap px-3 py-2 pr-4 text-right tabular-nums">
                <Fixed usd={all.useUsd} myr={all.useMyr} />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {Math.abs(all.paid - total) > 0.01 && (
        <p className="mt-1 text-meta text-loz-orange-ink">
          Adds up to {rm(all.paid)}, not the {rm(total)} paid in the By system table. A charge has a share this table could not place.
        </p>
      )}
    </section>
  );
}
