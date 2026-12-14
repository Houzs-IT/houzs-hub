import { useState } from "react";
import { Button, CARD, Empty, Section, TD, TH, cn, hub, when } from "./connector-kit";
import type { ActionsState, Overview } from "./connector-kit";
import LeakCheck from "./LeakCheck";
import TurnAllSwitches from "./TurnAllSwitches";

// All OFF until an admin turns them on; the person confirms each change in their AI app.
function Toggle({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className={cn("flex items-start gap-3 px-4 py-3 sm:px-5", disabled ? "opacity-60" : "cursor-pointer")}>
      <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-ink">{label}</span>
        {hint && <span className="block text-body text-ink-subtle">{hint}</span>}
      </span>
    </label>
  );
}

function ActionSwitches({ a, busy, onSet, onSetAll }: { a: ActionsState; busy: string | null; onSet: (key: string, enabled: boolean) => void; onSetAll: (enabled: boolean) => void }) {
  return (
    <Section
      title="AI actions"
      sub={`Off by default. Each change is shown to the person first (before and after) and needs their yes; one confirmation does one change, valid ${a.confirmMinutes} minutes. High-risk ones are never done from the chat: the person approves each one on this page (24 hours, then it lapses). At most ${a.perDay} confirmed actions per person a day${a.perDayHigh ? `, ${a.perDayHigh} of them high-risk` : ""}. Every action is in the lookups list below and in the Audit trail as AI Connector.`}
      right={<TurnAllSwitches a={a} busy={busy !== null} onSetAll={onSetAll} />}
    >
      <div className="divide-y divide-line">
        <Toggle
          label="Allow AI actions"
          hint="The main switch. While it is off, none of the actions below can run."
          checked={a.enabled}
          disabled={busy !== null}
          onChange={(v) => onSet("actions_enabled", v)}
        />
        {a.list.map((x) => (
          <Toggle key={x.key} label={x.label} hint={a.enabled ? (x.hint ?? "Needs the person's own permission, like the same button in the hub.") : "Works only while Allow AI actions is on."} checked={x.enabled} disabled={busy !== null} onChange={(v) => onSet(x.key, v)} />
        ))}
      </div>
    </Section>
  );
}

export default function AdminView({ ov, reload }: { ov: Overview; reload: () => void }) {
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setErr(null);
    try {
      await fn();
      reload();
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {err && (
        <div role="alert" className="rounded-lg border border-err/40 bg-err-bg p-3 text-sm text-err">
          {err}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Waiting for you", ov.stats.waiting],
          ["People connected", ov.stats.connectedPeople],
          ["Lookups (24 h)", ov.stats.callsToday],
          ["Refused (24 h)", ov.stats.refusedToday],
        ].map(([l, v]) => (
          <div key={l} className={cn(CARD, "p-4")}>
            <div className="text-xs text-ink-subtle">{l}</div>
            <div className={cn("text-2xl font-semibold", l === "Waiting for you" && Number(v) > 0 ? "text-err" : "text-ink")}>{v}</div>
          </div>
        ))}
      </div>
      {ov.limits && (
        <p className="text-xs text-ink-subtle">
          Limits per person: {ov.limits.perMinute} lookups a minute and {ov.limits.perDay} a day (the leak check is not counted). Excel exports: up to{" "}
          {ov.limits.exportRows.toLocaleString()} rows, sent as the file itself in the reply (no download link).
        </p>
      )}

      {ov.actions && <ActionSwitches a={ov.actions} busy={busy} onSet={(key, enabled) => act(`sw:${key}`, () => hub.post("/admin/actions", { key, enabled }))} onSetAll={(enabled) => act("sw:all", () => hub.post("/admin/actions/all", { enabled }))} />}

      <Section title="Waiting for your approval" sub="Staff who pressed Request access.">
        {ov.requests.length === 0 ? (
          <Empty>No one is waiting.</Empty>
        ) : (
          <ul className="divide-y divide-line">
            {ov.requests.map((accessRequest) => (
              <li key={accessRequest.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <div>
                  <div className="font-medium text-ink">{accessRequest.name}</div>
                  <div className="text-xs text-ink-subtle">
                    {accessRequest.position} · asked {when(accessRequest.createdAt)}
                    {accessRequest.reason ? ` · ${accessRequest.reason}` : ""}
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button disabled={busy !== null} onClick={() => void act(accessRequest.id, () => hub.post(`/admin/requests/${accessRequest.id}/approve`))}>
                    Approve
                  </Button>
                  <Button variant="secondary" disabled={busy !== null} onClick={() => void act(accessRequest.id, () => hub.post(`/admin/requests/${accessRequest.id}/reject`))}>
                    Reject
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3 sm:px-5">
          <label htmlFor="grant" className="text-sm text-ink-subtle">
            Turn on for someone:
          </label>
          <select id="grant" value={pick} onChange={(event) => setPick(event.target.value)} className="h-9 min-w-[220px] rounded-lg border border-line bg-surface px-2 text-sm text-ink">
            <option value="">Choose a staff member…</option>
            {ov.staff.map((staffMember) => (
              <option key={staffMember.userId} value={staffMember.userId}>
                {staffMember.name} · {staffMember.position}
              </option>
            ))}
          </select>
          <Button
            variant="secondary"
            disabled={!pick || busy !== null}
            onClick={() =>
              void act("grant", async () => {
                await hub.post("/admin/access", { userId: Number(pick) });
                setPick("");
              })
            }
          >
            Turn on
          </Button>
        </div>
      </Section>

      <Section title="Connected people" sub="Every AI app connected right now. Disconnect cuts it immediately.">
        {ov.connected.length === 0 ? (
          <Empty>No one is connected yet.</Empty>
        ) : (
          <ul className="divide-y divide-line">
            {ov.connected.map((connection) => (
              <li key={connection.tokenId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <div>
                  <div className="font-medium text-ink">
                    {connection.name} <span className="text-ink-subtle">· {connection.app}</span>
                  </div>
                  <div className="text-xs text-ink-subtle">
                    {connection.position} · connected {when(connection.connectedAt)} · last used {when(connection.lastUsedAt)}
                  </div>
                </div>
                <Button variant="danger" disabled={busy !== null} onClick={() => void act(connection.tokenId, () => hub.post("/admin/revoke", { tokenId: connection.tokenId }))}>
                  Disconnect
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Allowed to connect" sub="Remove takes away access and cuts their connections.">
        {ov.allowed.length === 0 ? (
          <Empty>Only admins so far.</Empty>
        ) : (
          <div className="flex flex-wrap gap-2 px-4 py-3 sm:px-5">
            {ov.allowed.map((staffMember) => (
              <span key={staffMember.userId} className="inline-flex items-center gap-2 rounded-full border border-line bg-surface-2 py-1 pl-3 pr-1 text-sm text-ink">
                {staffMember.name}
                <button
                  type="button"
                  aria-label={`Remove ${staffMember.name}`}
                  disabled={busy !== null}
                  onClick={() => void act(`rm${staffMember.userId}`, () => hub.del(`/admin/access/${staffMember.userId}`))}
                  className="rounded-full px-2 py-0.5 text-xs text-err hover:bg-err/10"
                >
                  Remove
                </button>
              </span>
            ))}
          </div>
        )}
      </Section>

      <LeakCheck people={ov.allowed} />

      <Section title="Questions with no guide yet" sub="How-to, glossary, screen and error questions the AI found no answer for, most asked first. No names are kept.">
        {(ov.noGuide ?? []).length === 0 ? (
          <Empty>None so far.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse">
              <thead className="bg-surface-2">
                <tr>
                  <th className={TH}>Question</th>
                  <th className={TH}>Tool</th>
                  <th className={TH}>Times</th>
                  <th className={TH}>Last asked</th>
                </tr>
              </thead>
              <tbody>
                {(ov.noGuide ?? []).map((q) => (
                  <tr key={`${q.tool}:${q.question}`} className="border-t border-line">
                    <td className={TD}>{q.question}</td>
                    <td className={cn(TD, "font-mono text-meta")}>{q.tool}</td>
                    <td className={TD}>{q.times}</td>
                    <td className={cn(TD, "whitespace-nowrap text-ink-subtle")}>{when(q.lastAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Recent lookups" sub="The last 100 things an AI read, newest first.">
        {ov.calls.length === 0 ? (
          <Empty>Nothing yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse">
              <thead className="bg-surface-2">
                <tr>
                  <th className={TH}>When</th>
                  <th className={TH}>Who</th>
                  <th className={TH}>What</th>
                  <th className={TH}>Result</th>
                </tr>
              </thead>
              <tbody>
                {ov.calls.map((lookup) => (
                  <tr key={lookup.id} className="border-t border-line">
                    <td className={cn(TD, "whitespace-nowrap text-ink-subtle")}>{when(lookup.at)}</td>
                    <td className={TD}>
                      {lookup.name} <span className="text-ink-subtle">· {lookup.app}</span>
                    </td>
                    <td className={cn(TD, "font-mono text-meta")}>
                      {lookup.tool}
                      {lookup.target ? ` ${lookup.target}` : ""}
                    </td>
                    <td className={cn(TD, lookup.ok ? "text-synced" : "text-err")}>{lookup.ok ? "OK" : lookup.note || `Refused (${lookup.status})`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
