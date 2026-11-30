import { useState } from "react";
import { api, json, type BillingData as Data } from "../../../api/client";
import { fmtAgo, money } from "../../../lib/format";
import { areaRank, featureArea, moduleLabel } from "../BillingCharge";
import { monthName, pct, TH } from "../BillingStatements";

// Anthropic's cost per workspace is read from its cost report; Meta's is sent by Houzs Connect.
export type UsageVendor = { vendor: string; title: string; label: string; source: string; note: string; readNow: boolean };
export const USAGE_VENDORS: UsageVendor[] = [
  {
    vendor: "Anthropic",
    title: "AI usage by workspace (Anthropic)",
    label: "Workspace",
    source: "read every day at 10:00",
    note: 'Anthropic credit set to "Split by usage" is shared between the systems by these amounts each month. Each system uses its own workspace.',
    readNow: true,
  },
  {
    vendor: "Meta (WhatsApp Business)",
    title: "WhatsApp usage by company (Meta, from Houzs Connect)",
    label: "Connect company",
    source: "sent by Houzs Connect every day",
    note: "The WhatsApp bill is shared between the systems by what Meta charged each company's numbers. Set each company's system once.",
    readNow: false,
  },
];

export function VendorUsage({ v: usageVendor, data, setData, month, canEdit }: { v: UsageVendor; data: Data; setData: (d: Data) => void; month: string; canEdit: boolean }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const ws = data.workspaces.filter((w) => w.vendor === usageVendor.vendor);
  const rows = data.usage.filter((u) => u.vendor === usageVendor.vendor && u.month === month);
  const usdOf = (id: string) => rows.filter((u) => u.workspaceId === id).reduce((a, u) => a + u.usd, 0);
  const cur = rows[0]?.currency ?? "USD";
  const total = ws.reduce((a, w) => a + usdOf(w.workspaceId), 0);
  const used = data.charges.some((c) => c.splitByUsage && c.vendor === usageVendor.vendor);
  if (!used && !ws.length) return null;
  const systemName = (code: string) => data.systems.find((s) => s.code === code)?.name ?? code;
  const syncedAt = ws.reduce<string | null>((a, workspace) => (a && a > workspace.updatedAt ? a : workspace.updatedAt), null);

  const moduleRows = (workspace: (typeof ws)[number]) => {
    const est = data.moduleUsage.filter((estimate) => estimate.vendor === usageVendor.vendor && estimate.sourceSystem === workspace.systemCode && estimate.month === month);
    const estTotal = est.reduce((a, estimate) => a + estimate.usd, 0);
    const cost = usdOf(workspace.workspaceId);
    if (!workspace.systemCode || estTotal <= 0) return [];
    const last = est.reduce((a, estimate) => (a > estimate.receivedAt ? a : estimate.receivedAt), "");
    const groups = new Map<string, typeof est>();
    for (const estimate of est) {
      const groupKey = `${estimate.systemCode}|${featureArea(estimate.module)}`;
      groups.set(groupKey, [...(groups.get(groupKey) ?? []), estimate]);
    }
    const ranked = [...groups].sort(
      ([a, x], [b, y]) => areaRank(a.split("|")[1]!) - areaRank(b.split("|")[1]!) || y.reduce((s, estimate) => s + estimate.usd, 0) - x.reduce((s, estimate) => s + estimate.usd, 0),
    );
    return [
      ...ranked.flatMap(([groupKey, items]) => {
        const [sys, area] = groupKey.split("|") as [string, string];
        const usd = items.reduce((a, estimate) => a + estimate.usd, 0);
        return [
          <tr key={`${workspace.workspaceId}|${groupKey}`} className="border-b border-line-subtle text-[12.5px]">
            <td className="px-3 py-1.5 pl-10 font-semibold text-ink">{area}</td>
            <td className="px-3 py-1.5 text-ink-subtlest">{systemName(sys)}</td>
            <td className="whitespace-nowrap px-3 py-1.5 text-right font-semibold tabular-nums">{money((cost * usd) / estTotal, cur)}</td>
            <td className="px-3 py-1.5 pr-4 text-right tabular-nums text-ink-subtle">{pct(usd, estTotal)}</td>
          </tr>,
          ...[...items]
            .sort((a, b) => b.usd - a.usd)
            .map((estimate) => (
              <tr key={`${workspace.workspaceId}|${estimate.systemCode}|${estimate.module}`} className="border-b border-line-subtle text-[12.5px] last:border-0">
                <td className="px-3 py-1.5 pl-16 text-ink-subtle">{moduleLabel(estimate.module)}</td>
                <td className="px-3 py-1.5 text-ink-subtlest">{estimate.calls} call(s)</td>
                <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-ink-subtle">{money((cost * estimate.usd) / estTotal, cur)}</td>
                <td className="px-3 py-1.5 pr-4 text-right tabular-nums text-ink-subtlest">{pct(estimate.usd, estTotal)}</td>
              </tr>
            )),
        ];
      }),
      <tr key={`${workspace.workspaceId}|note`} className="border-b border-line-subtle last:border-0">
        <td colSpan={4} className="px-3 py-1.5 pl-10 text-[11px] text-ink-subtlest">
          Split by {systemName(workspace.systemCode)}'s own log of its AI calls, last sent {fmtAgo(last)}. The total is {usageVendor.vendor}'s real cost.
        </td>
      </tr>,
    ];
  };

  const refresh = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const refreshResult = await api<{ workspaces: number; days: number }>("/billing/usage/refresh", { method: "POST" });
      setData(await api<Data>("/billing"));
      setMsg({ ok: true, text: `Read ${refreshResult.days} day(s) of cost across ${refreshResult.workspaces} workspace(s).` });
    } catch (error) {
      setMsg({ ok: false, text: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const setSystem = async (workspaceId: string, systemCode: string) => {
    await api("/billing/workspaces", json("PATCH", { vendor: usageVendor.vendor, workspaceId, systemCode }));
    setData(await api<Data>("/billing"));
  };

  return (
    <section className="mt-6" aria-label={usageVendor.title}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="section-title">{usageVendor.title}</h2>
        <span className="text-xs text-ink-subtle">{syncedAt ? `last ${fmtAgo(syncedAt)}` : "nothing yet"} · {usageVendor.source}</span>
        {canEdit && usageVendor.readNow && (
          <button className="btn-default ml-auto h-8 px-3" disabled={busy} onClick={() => void refresh()}>
            {busy ? "Reading..." : "Read now"}
          </button>
        )}
      </div>
      <p className="mt-1 text-[12.5px] text-ink-subtle">{usageVendor.note}</p>
      {msg && (
        <div role="alert" className={`mt-2 rounded px-3 py-2 text-[12.5px] ${msg.ok ? "bg-loz-green text-loz-green-ink" : "bg-loz-red text-loz-red-ink"}`}>
          {msg.text}
        </div>
      )}
      {ws.length > 0 && (
        <div className="card mt-2 overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr>
                {[usageVendor.label, "System", `Cost ${monthName(month)}`, "Share"].map((h, i) => (
                  <th key={h} className={`${TH} whitespace-nowrap ${i >= 2 ? "text-right" : "text-left"}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ws.map((w) => (
                <tr key={w.workspaceId} className="border-b border-line-subtle last:border-0">
                  <td className="px-3 py-2 pl-4">
                    <div className="text-ink">{w.name}</div>
                    <div className="font-mono text-[11px] text-ink-subtlest">{w.workspaceId || "default workspace"}</div>
                  </td>
                  <td className="px-3 py-2">
                    {canEdit ? (
                      <select className="input h-8" aria-label={`System for ${w.name}`} value={w.systemCode} onChange={(event) => void setSystem(w.workspaceId, event.target.value)}>
                        <option value="">Not set</option>
                        {data.systems.map((s) => (
                          <option key={s.code} value={s.code}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      (data.systems.find((s) => s.code === w.systemCode)?.name ?? "Not set")
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{money(usdOf(w.workspaceId), cur)}</td>
                  <td className="px-3 py-2 pr-4 text-right tabular-nums text-ink-subtle">{pct(usdOf(w.workspaceId), total)}</td>
                </tr>
              )).flatMap((row, i) => [row, ...moduleRows(ws[i]!)])}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
