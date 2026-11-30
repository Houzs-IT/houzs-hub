import type { ReactNode } from "react";
import type { BillingData as Data, ChargeRow } from "../../api/client";
import { money } from "../../lib/format";
import { areaRank, featureArea, INFRASTRUCTURE, moduleLabel, moduleShares, NONE, OTHERS, partIn } from "./BillingCharge";
import { monthName, monthOf, pct } from "./BillingStatements";

export const MIN_SHARE = 0.01; // below 1% a charge is not counted as one of a system's services
export const live = (charge: ChargeRow) => charge.status !== "cancelled";

export function fixedPerMonth(charge: ChargeRow) {
  if (!live(charge) || charge.amount === null) return { usd: 0, myr: 0 };
  const monthlyAmount = charge.billed === "monthly" ? charge.amount : charge.billed === "yearly" ? charge.amount / 12 : 0;
  return charge.currency === "MYR" ? { usd: 0, myr: monthlyAmount } : { usd: monthlyAmount, myr: 0 };
}

export type T = { services: number; open: number; paid: number; before: number; use: number; usd: number; myr: number };
export type Unmatched = { now: number; before: number; lines: number };

export function allSystemsOf(data: Data, month: string, totalsFor: (code: string) => T, unmatched: Unmatched) {
  const rows = [...data.systems.map((s) => ({ code: s.code, name: s.name })), { code: NONE, name: "No system yet" }].map((r) => ({
    ...r,
    t: totalsFor(r.code),
  }));
  const all = rows.reduce(
    (a, r) => ({
      services: a.services + r.t.services,
      open: a.open + r.t.open,
      paid: a.paid + r.t.paid,
      before: a.before + r.t.before,
      use: a.use + r.t.use,
      usd: a.usd + r.t.usd,
      myr: a.myr + r.t.myr,
    }),
    { services: 0, open: 0, paid: unmatched.now, before: unmatched.before, use: 0, usd: 0, myr: 0 },
  );
  // A shared charge shows in several rows, so count services once here.
  const services = data.charges.filter(live).length;
  const noSystem = data.charges.filter((c) => partIn(c, NONE, data, month) >= MIN_SHARE).length;
  // Checked = the line has its invoice, or a person checked it by hand.
  const withInvoice = new Set(data.invoices.map((i) => i.statementLineId));
  const notChecked = data.lines.filter((l) => monthOf(l.txnDate) === month && !withInvoice.has(l.id) && !l.checkedByHand).length;
  const toConfirm = data.charges.filter((c) => c.status === "to_confirm" || c.status === "to_fill_in").length;
  return { rows, all, services, noSystem, notChecked, toConfirm };
}


// Usage cost (useUsd USD, useMyr MYR) is never added across currencies; a vendor's split usage is counted once and rows merge.
export type ModPart = { key: string; label: string; sub: string; paid: number; usd: number; myr: number; useUsd: number; useMyr: number };

export function modulesOf(data: Data, code: string, month: string, paid: (c: ChargeRow, m: string) => number) {
  const partsByArea = new Map<string, ModPart[]>();
  const put = (area: string, part: ModPart) => {
    if (!part.paid && !part.usd && !part.myr && !part.useUsd && !part.useMyr) return;
    const parts = partsByArea.get(area) ?? partsByArea.set(area, []).get(area)!;
    const same = parts.find((x) => x.key === part.key);
    if (!same) parts.push(part);
    else {
      same.paid += part.paid;
      same.usd += part.usd;
      same.myr += part.myr;
      same.useUsd += part.useUsd;
      same.useMyr += part.useMyr;
    }
  };
  const usageCounted = new Set<string>();
  for (const charge of data.charges) {
    const part = partIn(charge, code, data, month);
    if (part <= 0) continue;
    const paidAmount = paid(charge, month) * part;
    const fixed = fixedPerMonth(charge);
    const sub = [charge.vendor, charge.registerId].filter(Boolean).join(" · ");
    if (!charge.splitByUsage) {
      put((charge.module ?? "").trim() || INFRASTRUCTURE, { key: String(charge.id), label: charge.usedFor || charge.vendor, sub, paid: paidAmount, usd: fixed.usd * part, myr: fixed.myr * part, useUsd: 0, useMyr: 0 });
      continue;
    }
    // moduleShares parts are of the vendor's whole cost, so cost x part is this module's usage.
    const used = data.usage.filter((usageRow) => usageRow.vendor === charge.vendor && usageRow.month === month);
    const cost = usageCounted.has(charge.vendor) ? 0 : used.reduce((a, usageRow) => a + usageRow.usd, 0); // `usd` holds the amount, in `currency`
    usageCounted.add(charge.vendor);
    const use = (amount: number) => (used[0]?.currency === "MYR" ? { useUsd: 0, useMyr: amount } : { useUsd: amount, useMyr: 0 });
    const mine = moduleShares(data, charge.vendor, month).filter((moduleShare) => moduleShare.code === code && moduleShare.part > 0);
    const whole = mine.reduce((a, moduleShare) => a + moduleShare.part, 0);
    // A system that sends no usage log keeps its AI cost whole, under Others.
    if (!whole) put(OTHERS, { key: `${charge.vendor}|`, label: `${charge.vendor} usage`, sub: charge.vendor, paid: paidAmount, usd: fixed.usd * part, myr: fixed.myr * part, ...use(cost * part) });
    for (const moduleShare of mine) {
      const shareRatio = moduleShare.part / whole;
      put(moduleShare.module ? featureArea(moduleShare.module) : OTHERS, {
        key: `${charge.vendor}|${moduleShare.module}`,
        label: moduleShare.module ? moduleLabel(moduleShare.module) : `${charge.vendor} usage`,
        sub: `${charge.vendor} · split by usage`,
        paid: paidAmount * shareRatio,
        usd: fixed.usd * part * shareRatio,
        myr: fixed.myr * part * shareRatio,
        ...use(cost * moduleShare.part),
      });
    }
  }
  const sum = (parts: ModPart[], k: "paid" | "usd" | "myr" | "useUsd" | "useMyr") => parts.reduce((a, x) => a + x[k], 0);
  return [...partsByArea]
    .map(([area, parts]) => ({
      area,
      parts: parts.sort((a, b) => b.paid - a.paid || b.useUsd - a.useUsd),
      paid: sum(parts, "paid"),
      usd: sum(parts, "usd"),
      myr: sum(parts, "myr"),
      useUsd: sum(parts, "useUsd"),
      useMyr: sum(parts, "useMyr"),
    }))
    .sort((a, b) => areaRank(a.area) - areaRank(b.area) || b.paid - a.paid || b.useUsd - a.useUsd);
}

export type Detail = { title: string; rows: { key: string; label: ReactNode; sub: string; amount: string; share: string; dim: boolean }[]; note: string };

export function detailOf(charge: ChargeRow, data: Data, code: string, month: string): Detail | null {
  if (charge.splitByUsage) {
    const cost = data.usage.filter((u) => u.vendor === charge.vendor && u.month === month).reduce((a, u) => a + u.usd, 0);
    const mine = moduleShares(data, charge.vendor, month).filter((s) => s.code === code && s.part > 0);
    if (!cost || !mine.length || (mine.length === 1 && mine[0]!.module === "")) return null;
    const calls = (module: string) =>
      data.moduleUsage.filter((m) => m.vendor === charge.vendor && m.month === month && m.systemCode === code && m.module === module).reduce((a, m) => a + m.calls, 0);
    const whole = mine.reduce((a, s) => a + s.part, 0);
    return {
      title: `Usage by module, ${monthName(month)}`,
      rows: [...mine]
        .sort((a, b) => b.part - a.part)
        .map((s) => ({ key: s.module, label: moduleLabel(s.module), sub: s.module ? `${calls(s.module)} call(s)` : "", amount: money(cost * s.part), share: pct(s.part, whole), dim: false })),
      note: `${charge.vendor}'s real cost so far this month, split by this system's own log of its calls. Paid money follows the card statements.`,
    };
  }
  const latest = data.invoices.find((i) => i.chargeId === charge.id); // invoices come newest first
  if (!latest) return null;
  const byRef = new Map<string, number>();
  for (const invoiceLine of data.invoiceLines) if (invoiceLine.invoiceId === latest.id && invoiceLine.projectRef && invoiceLine.kind === "charge") byRef.set(invoiceLine.projectRef, (byRef.get(invoiceLine.projectRef) ?? 0) + invoiceLine.amount);
  if (!byRef.size) return null;
  const part = partIn(charge, code, data);
  const whole = [...byRef.values()].reduce((a, v) => a + v, 0);
  return {
    title: `Usage by project ID, invoice ${latest.invoiceNo}`,
    rows: [...byRef]
      .sort((a, b) => b[1] - a[1])
      .map(([ref, amount]) => {
        const projectRef = data.projectRefs.find((x) => x.ref === ref);
        const inUse = projectRef ? !!projectRef.inUse : true;
        return {
          key: ref,
          label: (
            <>
              {projectRef?.name || <span className="text-loz-orange-ink">Not named</span>}
              {!inUse && <span className="pill ml-2 bg-loz-grey text-loz-grey-ink">Not used</span>}
            </>
          ),
          sub: ref,
          amount: money(amount * part, latest.currency),
          share: pct(amount, whole),
          dim: !inUse,
        };
      }),
    note: `From the latest invoice, dated ${latest.invoiceDate}${part < 1 ? `, this system's ${pct(part, 1)} share` : ""}. Charges only; tax and discounts are left out.`,
  };
}
