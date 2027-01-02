import { ChevronDown, ChevronRight, Pencil, Plus } from "lucide-react";
import { Fragment, useState } from "react";
import { type BillingData as Data, type ChargeRow } from "../../../api/client";
import { money } from "../../../lib/format";
import { BILLED, NONE, partIn, Pill, sharesOf } from "../BillingCharge";
import { hasStatement, NO_STATEMENT } from "../billing-months";
import { monthName, rm, TH } from "../BillingStatements";
import { type T, detailOf, type Detail } from "../billing-systems-data";
import { Fixed, Tile } from "./SystemsKit";
import { ByModule } from "./ByModule";

export function OneSystem(props: {
  data: Data;
  code: string;
  month: string;
  before: string;
  t: T;
  paid: (c: ChargeRow, m: string) => number;
  canEdit: boolean;
  open: (c: ChargeRow | "new", preset?: Partial<Pick<ChargeRow, "systemCode">>) => void;
}) {
  const { data, code, month, before, t, paid, canEdit, open } = props;
  const [shown, setShown] = useState<Set<number>>(new Set());
  const toggle = (id: number) =>
    setShown((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const known = hasStatement(data.lines, month);
  const knownBefore = hasStatement(data.lines, before);
  const rows = data.charges
    .filter((c) => partIn(c, code, data, month) > 0 || partIn(c, code, data, before) > 0)
    .sort((a, b) => paid(b, month) * partIn(b, code, data, month) - paid(a, month) * partIn(a, code, data, month) || a.vendor.localeCompare(b.vendor));

  return (
    <>
      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label={`Paid in ${monthName(month)}`} value={known ? rm(t.paid) : NO_STATEMENT} note={!knownBefore ? "no statement yet for the month before" : t.before ? `${rm(t.before)} the month before` : "nothing the month before"} />
        <Tile label="Fixed plans" value={<Fixed usd={t.usd} myr={t.myr} />} note="a month, this system's share" />
        <Tile label="Per credit / per use" value={known ? rm(t.use) : NO_STATEMENT} note={`paid in ${monthName(month)}`} />
        <Tile label="Services" value={String(t.services)} note={t.open ? `${t.open} still to confirm` : "all confirmed or closed"} />
      </div>

      {code !== NONE && <ByModule data={data} code={code} month={month} total={t.paid} paid={paid} />}

      <div className="mt-6 flex items-center">
        <h2 className="section-title">{code === NONE ? "Charges with no system yet" : "What it pays for"}</h2>
        {canEdit && code !== NONE && (
          <button className="btn-default ml-auto h-8 px-3" onClick={() => open("new", { systemCode: code })}>
            <Plus className="h-3.5 w-3.5" /> Add charge
          </button>
        )}
      </div>
      {code === NONE && rows.length > 0 && (
        <p className="mt-1 text-meta text-ink-subtle">Open each one and pick its system, or "Shared, split by %" when several systems use it.</p>
      )}
      {code !== NONE && <UnusedProjects data={data} code={code} />}
      {rows.length === 0 && <div className="py-12 text-center text-sm text-ink-subtle">Nothing here.</div>}
      {rows.length > 0 && (
        <div className="card mt-2 overflow-x-auto">
          <table className="w-full border-collapse text-body">
            <thead>
              <tr>
                {["Third-party app", "Project / API ID", "Module", "Billing", monthName(month), monthName(before), "Latest bill", "Status", ""].map((h, i) => (
                  <th key={i} className={`${TH} whitespace-nowrap ${i >= 4 && i <= 6 ? "text-right" : "text-left"}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const part = partIn(c, code, data, month);
                const partBefore = partIn(c, code, data, before);
                const shared = sharesOf(c, data, month).length > 1;
                const detail = code === NONE ? null : detailOf(c, data, code, month);
                const isOpen = !!detail && shown.has(c.id);
                return (
                  <Fragment key={c.id}>
                  <tr
                    className={`align-top ${isOpen ? "" : "border-b border-line-subtle last:border-0"} ${detail ? "cursor-pointer hover:bg-surface-dim" : ""}`}
                    onClick={detail ? () => toggle(c.id) : undefined}
                  >
                    <td className="px-3 py-2.5 pl-4">
                      <div className="flex items-start gap-1 font-medium text-ink">
                        {detail ? (
                          <button
                            className="-ml-1 mt-px rounded text-ink-subtle hover:text-ink"
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? "Hide" : "Show"} usage for ${c.registerId} ${c.vendor}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              toggle(c.id);
                            }}
                          >
                            {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          </button>
                        ) : (
                          <span className="w-4 shrink-0" />
                        )}
                        <span>
                          {c.vendor} <span className="text-xs font-normal text-ink-subtlest">{c.registerId}</span>
                        </span>
                      </div>
                      {c.usedFor && <div className="max-w-xs pl-5 text-xs text-ink-subtlest">{c.usedFor}</div>}
                    </td>
                    <td className="max-w-[220px] px-3 py-2.5">
                      <div className="break-words text-ink">{c.projectRef || <span className="text-ink-subtlest">Not set</span>}</div>
                      {c.keyName && <div className="break-words text-xs text-ink-subtlest">{c.keyName}</div>}
                    </td>
                    <td className="px-3 py-2.5 text-ink-subtle">{c.module || "Whole system"}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-ink-subtle">
                      {BILLED[c.billed]}
                      {shared && <div className="text-xs text-ink-subtlest">{Math.round(part * 1000) / 10}% share</div>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums">{!known ? NO_STATEMENT : paid(c, month) ? rm(paid(c, month) * part) : "-"}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-ink-subtle">{!knownBefore ? NO_STATEMENT : paid(c, before) ? rm(paid(c, before) * partBefore) : "-"}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                      {c.amount === null ? "-" : money(c.amount, c.currency)}
                      {shared && c.amount !== null && <div className="text-xs text-ink-subtlest">share {money(c.amount * part, c.currency)}</div>}
                    </td>
                    <td className="px-3 py-2.5">
                      <Pill status={c.status} />
                    </td>
                    <td className="w-12 px-3 py-2.5 pr-4 text-right">
                      {canEdit && (
                        <button className="btn-subtle h-8 w-8 px-0" title="Edit" aria-label={`Edit ${c.registerId} ${c.vendor}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            open(c);
                          }}
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                  {isOpen && detail && (
                    <tr className="border-b border-line-subtle last:border-0">
                      <td colSpan={9} className="px-3 pb-3 pl-9 pr-4">
                        <UsageDetail detail={detail} />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function UsageDetail({ detail }: { detail: Detail }) {
  return (
    <div className="max-w-3xl rounded-md border border-line-subtle px-3 py-2">
      <div className="text-label font-semibold uppercase tracking-wide text-ink-subtle">{detail.title}</div>
      <table className="mt-1 w-full border-collapse text-meta">
        <tbody>
          {detail.rows.map((detailRow) => (
            <tr key={detailRow.key} className={`border-b border-line-subtle last:border-0 ${detailRow.dim ? "text-ink-subtlest" : ""}`}>
              <td className="py-1.5 pr-3">
                <div className={detailRow.dim ? "" : "text-ink"}>{detailRow.label}</div>
                {detailRow.sub && <div className="font-mono text-label text-ink-subtlest">{detailRow.sub}</div>}
              </td>
              <td className="whitespace-nowrap py-1.5 pr-3 text-right tabular-nums">{detailRow.amount}</td>
              <td className="w-16 whitespace-nowrap py-1.5 text-right tabular-nums text-ink-subtle">{detailRow.share}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-label text-ink-subtlest">{detail.note}</p>
    </div>
  );
}

function UnusedProjects({ data, code }: { data: Data; code: string }) {
  const costs: string[] = [];
  for (const charge of data.charges.filter((x) => partIn(x, code, data) > 0)) {
    const latest = data.invoices.find((i) => i.chargeId === charge.id);
    if (!latest) continue;
    for (const invoiceLine of data.invoiceLines) {
      if (invoiceLine.invoiceId !== latest.id || !invoiceLine.projectRef || invoiceLine.kind !== "charge") continue;
      const projectRef = data.projectRefs.find((x) => x.ref === invoiceLine.projectRef);
      if (projectRef && !projectRef.inUse) costs.push(money(invoiceLine.amount * partIn(charge, code, data), latest.currency));
    }
  }
  if (!costs.length) return null;
  return (
    <p className="mt-1 text-meta text-loz-orange-ink">
      {costs.length} project line(s) not in use cost {costs.join(" + ")} on their latest invoice. Open the arrow on the charge to see which, and delete them at the vendor to stop paying.
    </p>
  );
}
