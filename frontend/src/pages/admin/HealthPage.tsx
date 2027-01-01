import { Pencil, Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, json, type HealthCheck, type HealthDatabase, type HealthReportRow, type HealthTarget, type SystemSignals } from "../../api/client";
import { HealthDays } from "./HealthDays";
import { HealthDetails } from "./HealthDetails";
import { HealthOptimize } from "./HealthOptimize";
import { HealthReportView } from "./HealthReport";
import { HealthSignals, STALE_MS, SignalChips, SignalNotes } from "./HealthSignals";
import SlowPages from "./SlowPages";
import { SystemTag } from "../../components/Bits";
import { EditDialog, Field, Select } from "../../components/EditForm";
import { useHub } from "../../components/hub-context";
import { toBlocks } from "./blocks";
import { fmtAgo, fmtDateTime } from "../../lib/format";
import { usePoll } from "../../lib/use-poll";

type Data = {
  underMaintenance?: string[];
  targets: HealthTarget[];
  checks: HealthCheck[];
  databases?: HealthDatabase[];
  systems: { code: string; name: string }[];
  reports: { latest: HealthReportRow[]; history: { systemCode: string; receivedAt: string; ok: number }[] };
  signals: SystemSignals[];
};
type State = "up" | "slow" | "stuck" | "down" | "maintenance" | "none";

// Slower than this counts as Slow: still answering, but staff would notice.
const SLOW_MS = 2000;
const STATE: Record<State, { label: string; pill: string; bar: string }> = {
  up: { label: "Up", pill: "bg-loz-green text-loz-green-ink", bar: "bg-loz-green-ink" },
  slow: { label: "Slow", pill: "bg-loz-orange text-loz-orange-ink", bar: "bg-loz-orange-ink" },
  stuck: { label: "Database stuck", pill: "bg-loz-red text-loz-red-ink", bar: "bg-loz-red-ink" },
  down: { label: "Down", pill: "bg-loz-red text-loz-red-ink", bar: "bg-loz-red-ink" },
  maintenance: { label: "Under maintenance", pill: "bg-loz-blue text-loz-blue-ink", bar: "bg-loz-blue-ink" },
  none: { label: "No data yet", pill: "bg-loz-grey text-loz-grey-ink", bar: "bg-line" },
};
const RANKS: Record<State, number> = { none: 0, maintenance: 0, up: 0, slow: 1, stuck: 2, down: 3 };
const stateOf = (c: HealthCheck | undefined, isStuck = false): State => (c && !c.ok ? "down" : isStuck ? "stuck" : !c ? "none" : (c.ms ?? 0) > SLOW_MS ? "slow" : "up");

// The hub's own rule for one run: together with the run before it, 2 questions or more got no answer. Checks come newest first.
function findStuckRuns(checks: HealthCheck[]): Set<HealthCheck> {
  const askedRuns = checks.filter((check) => check.dbAsked != null);
  return new Set(askedRuns.filter((run, i) => run.dbFailed && run.dbFailed + (askedRuns[i + 1]?.dbFailed ?? 0) >= 2));
}

function minutes(fromIso: string) {
  const elapsedMinutes = Math.max(1, Math.round((Date.now() - new Date(fromIso).getTime()) / 60000));
  return elapsedMinutes < 90 ? `${elapsedMinutes} min` : `${Math.round(elapsedMinutes / 60)} h`;
}

function summarise(checks: HealthCheck[]) {
  const latest = checks[0];
  const ok = checks.filter((c) => c.ok);
  const uptime = checks.length ? Math.round((ok.length / checks.length) * 1000) / 10 : null;
  const avgMs = ok.length ? Math.round(ok.reduce((a, c) => a + (c.ms ?? 0), 0) / ok.length) : null;
  let downSince: string | null = null;
  if (latest && !latest.ok) {
    downSince = latest.checkedAt;
    for (const c of checks) {
      if (c.ok) break;
      downSince = c.checkedAt;
    }
  }
  const version = checks.find((c) => c.version)?.version ?? null;
  const changed = version ? checks.find((c) => c.version && c.version !== version) : undefined;
  // The newest check before the version changed marks roughly when the new version arrived.
  const deployedAt = changed ? checks[checks.indexOf(changed) - 1]?.checkedAt ?? null : null;
  return { latest, uptime, avgMs, downSince, version, deployedAt };
}

type Draft = { name: string; systemCode: string; checkUrl: string; dbCheckUrl: string; pageUrl: string; sort: string; active: string };
const EMPTY: Draft = { name: "", systemCode: "", checkUrl: "https://", dbCheckUrl: "", pageUrl: "", sort: "0", active: "1" };

export default function HealthPage() {
  const { me } = useHub();
  const canEdit = !!me.perms?.includes("health_edit");
  const [healthData, setHealthData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [editing, setEditing] = useState<HealthTarget | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const dialog = useRef<HTMLDialogElement>(null);
  const [params, setParams] = useSearchParams();
  const tabParam = params.get("tab") ?? "all";
  const showSlowPagesOf = (system: string) => setParams({ tab: "speed", system });
  const showTab = (tab: string) => setParams(tab === "all" ? {} : { tab }, { replace: true });

  const load = useCallback(() => {
    api<Data>("/health")
      .then((healthResponse) => {
        setHealthData(healthResponse);
        setError(null);
      })
      .catch((error: Error) => setError(error.message));
  }, []);
  useEffect(load, [load]);
  usePoll(load, 60_000);

  const checkNow = async () => {
    setChecking(true);
    try {
      await api("/health/check-now", { method: "POST" });
      load();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setChecking(false);
    }
  };

  const open = (target: HealthTarget | "new") => {
    setEditing(target);
    setDraft(target === "new" ? EMPTY : { ...target, systemCode: target.systemCode ?? "", dbCheckUrl: target.dbCheckUrl ?? "", sort: String(target.sort), active: String(target.active) });
    dialog.current?.showModal();
  };
  const save = async () => {
    const body = { ...draft, sort: Number(draft.sort) || 0, active: draft.active === "1" };
    if (editing === "new") await api("/health/targets", json("POST", body));
    else if (editing) await api(`/health/targets/${editing.id}`, json("PATCH", body));
    load();
  };
  const remove = async () => {
    if (!editing || editing === "new") return;
    await api(`/health/targets/${editing.id}`, { method: "DELETE" });
    load();
  };
  const set = (field: keyof Draft) => (value: string) => setDraft({ ...draft, [field]: value });

  const active = healthData?.targets.filter((t) => t.active) ?? [];
  const databaseOf = (targetId: number) => healthData?.databases?.find((database) => database.targetId === targetId);
  const isClosed = (code: string | null) => code !== null && Boolean(healthData?.underMaintenance?.includes(code));
  const targetState = (targetId: number): State => isClosed(healthData?.targets.find((target) => target.id === targetId)?.systemCode ?? null) ? "maintenance" : stateOf(healthData?.checks.find((c) => c.targetId === targetId), databaseOf(targetId)?.state === "stuck");
  const states = active.map((t) => targetState(t.id));
  const down = states.filter((s) => s === "down").length;
  const stuck = active.filter((target) => !isClosed(target.systemCode) && databaseOf(target.id)?.state === "stuck").length;
  const maintained = states.filter((s) => s === "maintenance").length;
  const slow = states.filter((s) => s === "slow").length;
  const running = active.length - maintained;
  const waiting = states.filter((s) => s === "none").length;
  const reportOf = (code: string) => healthData?.reports.latest.find((r) => r.systemCode === code) ?? null;
  const systemTabs = (healthData?.systems ?? []).filter((s) => healthData?.targets.some((t) => t.systemCode === s.code) || reportOf(s.code));
  const current = systemTabs.find((s) => s.code === tabParam) ?? null;
  const tab = current || tabParam === "speed" ? tabParam : "all";
  // The page can reach a new browser tab a moment before the new server answers.
  const signalRows = healthData?.signals ?? [];
  const currentSignals = signalRows.find((entry) => entry.code === tab);
  const isCurrentClosed = Boolean(current && healthData?.underMaintenance?.includes(current.code));
  const tabState = (code: string): State => {
    if (isClosed(code)) return "maintenance";
    const ids = healthData?.targets.filter((t) => t.systemCode === code && t.active).map((t) => t.id) ?? [];
    const states = ids.map(targetState);
    const latest = reportOf(code);
    const report = latest && Date.now() - Date.parse(latest.receivedAt) <= STALE_MS ? latest : null;
    if (states.includes("down") || (report && !report.ok)) return "down";
    if (states.includes("stuck")) return "stuck";
    if (states.includes("slow")) return "slow";
    // The page answers, but the system no longer says how it is.
    if (latest && !report) return "none";
    return states.includes("up") || report ? "up" : "none";
  };
  const currentStates = active.filter((target) => target.systemCode === current?.code).map((target) => targetState(target.id));
  const outsideFault = currentStates.includes("down") ? "down" : currentStates.includes("stuck") ? "stuck" : null;
  const tabs: { key: string; label: string; state: State | null }[] = [{ key: "all", label: "All systems", state: null }, { key: "speed", label: "Slow pages", state: null }, ...systemTabs.map((system) => ({ key: system.code, label: system.name, state: tabState(system.code) }))];

  return (
    <div className="h-full overflow-auto px-4 py-6 md:px-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="eyebrow">Houzs Hub · Admin</div>
          <h1 className="mt-1 text-display font-extrabold tracking-tight text-ink">System health</h1>
          <p className="mt-1 text-body text-ink-subtle">Each system is checked every 5 minutes.</p>
        </div>
        {canEdit && tabParam === "all" && (
          <div className="flex gap-2">
            <button className="btn-default" onClick={checkNow} disabled={checking}>
              <RefreshCw className={`h-4 w-4 ${checking ? "animate-spin" : ""}`} /> {checking ? "Checking..." : "Check now"}
            </button>
            <button className="btn-primary" onClick={() => open("new")}>
              <Plus className="h-4 w-4" /> Add system
            </button>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="mt-4 rounded bg-loz-red px-3 py-2 text-sm text-loz-red-ink">
          {error}
        </div>
      )}
      {!healthData && !error && tab !== "speed" && <div className="py-16 text-center text-sm text-ink-subtle">Loading...</div>}

      {(healthData || tab === "speed") && (
        <select data-kept="" className="input mt-4 w-full font-semibold md:hidden" aria-label="System" value={tab} onChange={(event) => showTab(event.target.value)}>
          {tabs.map((choice) => (
            <option key={choice.key} value={choice.key}>{choice.state ? `${choice.label} (${STATE[choice.state].label})` : choice.label}</option>
          ))}
        </select>
      )}
      {(healthData || tab === "speed") && (
        <div role="tablist" className="mt-4 flex gap-1 overflow-x-auto overflow-y-hidden whitespace-nowrap border-b border-line max-md:hidden">
          {tabs.map((x) => (
            <button
              key={x.key}
              role="tab"
              aria-selected={tab === x.key}
              onClick={() => showTab(x.key)}
              className={`tap -mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-body font-semibold ${
                tab === x.key ? "border-primary text-ink" : "border-transparent text-ink-subtle hover:text-ink"
              }`}
            >
              {x.state && <span className={`h-2 w-2 rounded-full ${STATE[x.state].bar}`} aria-hidden />}
              {x.label}
            </button>
          ))}
        </div>
      )}

      {currentSignals && !isCurrentClosed && (
        <div className="mt-4" aria-label="Four golden signals">
          <SignalChips entry={currentSignals} />
          <SignalNotes entry={currentSignals} />
        </div>
      )}
      {tab === "speed" && <SlowPages />}

      {healthData && current && (
        <HealthReportView
          name={current.name}
          report={reportOf(current.code)}
          history={healthData.reports.history.filter((h) => h.systemCode === current.code)}
          pageUrl={healthData.targets.find((t) => t.systemCode === current.code && t.pageUrl)?.pageUrl ?? ""}
          isClosed={isCurrentClosed}
          outsideFault={outsideFault}
        >
          <HealthDetails key={current.code} system={current} reportRow={reportOf(current.code)} canEdit={canEdit} isClosed={isCurrentClosed} outsideFault={outsideFault} onShowSlowPages={() => showSlowPagesOf(current.code)} />
        </HealthReportView>
      )}
      {healthData && current && <HealthDays system={current.code} />}

      {healthData && tab === "all" && active.length > 0 && (
        <div
          role="status"
          className={`mt-4 rounded-[10px] px-4 py-3 text-body-lg font-semibold ${
            down || stuck ? "bg-loz-red text-loz-red-ink" : slow ? "bg-loz-orange text-loz-orange-ink" : waiting === running ? "bg-loz-grey text-loz-grey-ink" : "bg-loz-green text-loz-green-ink"
          }`}
        >
          {down || stuck
            ? [down ? `${down} of ${active.length} systems down` : "", stuck ? `${stuck} of ${active.length} systems with a stuck database connection` : ""].filter(Boolean).join(", ")
            : slow
              ? `All ${running} systems answering, ${slow} slow`
              : waiting === running
                ? running ? "Waiting for the first check" : "No system to check"
                : `All ${running - waiting} systems up`}
          {maintained > 0 && `, ${maintained} under maintenance`}
        </div>
      )}

      {tab === "all" && signalRows.length > 0 && <HealthSignals systems={signalRows} onPick={showTab} />}

      {tab === "all" && (
      <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
        {healthData?.targets.map((target) => {
          const checks = healthData.checks.filter((check) => check.targetId === target.id);
          const summary = summarise(checks);
          const database = target.active ? databaseOf(target.id) : undefined;
          const state = isClosed(target.systemCode) ? "maintenance" : stateOf(summary.latest, database?.state === "stuck");
          const stuckRuns = findStuckRuns(checks);
          const blocks = toBlocks(checks, (c) => c.checkedAt, (c) => RANKS[stateOf(c, stuckRuns.has(c))]);
          return (
            <section key={target.id} className={`card p-4 ${target.active ? "" : "opacity-60"}`} aria-label={target.name}>
              <div className="flex items-start gap-2.5">
                {target.systemCode && <SystemTag code={target.systemCode} />}
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold text-ink">{target.name}</div>
                  <div className="truncate text-xs text-ink-subtlest" title={target.checkUrl}>
                    {target.checkUrl.replace(/^https:\/\//, "")}
                  </div>
                </div>
                {target.active ? <span className={`pill ${STATE[state].pill}`}>{STATE[state].label}</span> : <span className="pill bg-loz-grey text-loz-grey-ink">Paused</span>}
                {canEdit && (
                  <button className="btn-subtle h-8 w-8 px-0" title="Edit" aria-label={`Edit ${target.name}`} onClick={() => open(target)}>
                    <Pencil className="h-4 w-4" />
                  </button>
                )}
              </div>

              {state === "down" && summary.latest && (
                <div className="mt-3 break-words rounded bg-loz-red px-3 py-2 text-meta text-loz-red-ink">
                  {summary.latest.error ?? "Not answering"}
                  {summary.downSince && ` · down for ${minutes(summary.downSince)}`}
                </div>
              )}

              {database && (
                <div
                  className={`mt-3 text-meta ${database.state === "stuck" && state !== "maintenance" ? "break-words rounded bg-loz-red px-3 py-2 text-loz-red-ink" : database.state === "ok" ? "text-ink-subtle" : "text-ink-subtlest"}`}
                >
                  {database.text}
                </div>
              )}

              <dl className="mt-3 grid grid-cols-3 gap-2 text-meta">
                <Stat label="Speed" value={summary.latest?.ms != null ? `${summary.latest.ms} ms` : "-"} note={summary.avgMs != null ? `avg ${summary.avgMs} ms` : ""} />
                <Stat label="Up, last 24h" value={summary.uptime != null ? `${summary.uptime}%` : "-"} note={`${checks.length} checks`} />
                <Stat label="Version" value={summary.version ?? "-"} note={summary.deployedAt ? `new ${fmtAgo(summary.deployedAt)}` : ""} />
              </dl>

              <div className="mt-3" aria-label="Last 24 hours">
                <div className="flex h-6 items-end gap-px overflow-hidden" title="Each bar is 15 minutes, oldest on the left; it shows the worst check in it">
                  {blocks.map((block) => {
                    const worstCheck = block.worst;
                    const blockState = stateOf(worstCheck ?? undefined, !!worstCheck && stuckRuns.has(worstCheck));
                    return (
                      <div
                        key={block.from}
                        className={`min-w-0 flex-1 rounded-[1px] ${STATE[blockState].bar}`}
                        style={{ height: !worstCheck ? "30%" : worstCheck.ok && blockState !== "stuck" ? "100%" : "45%" }}
                        title={`${fmtDateTime(new Date(block.from).toISOString())}: ${!worstCheck ? "no check" : !worstCheck.ok ? worstCheck.error ?? "down" : blockState === "stuck" ? `database stuck, ${worstCheck.dbFailed} of ${worstCheck.dbAsked} questions got no answer` : blockState === "slow" ? `slow, ${worstCheck.ms} ms` : `up (${block.count} checks)`}`}
                      />
                    );
                  })}
                </div>
                <div className="mt-1 flex justify-between text-micro text-ink-subtlest">
                  <span>24h ago</span>
                  <span>{summary.latest ? `checked ${fmtAgo(summary.latest.checkedAt)}` : "not checked yet"}</span>
                </div>
              </div>

              {target.systemCode && (
                <button className="btn-default mt-3 h-8 w-full px-3" onClick={() => showTab(target.systemCode!)}>
                  Show its full health
                </button>
              )}
            </section>
          );
        })}
      </div>
      )}

      {healthData && tab === "all" && <HealthOptimize />}
      {healthData && tab === "all" && <HealthDays system={null} />}

      <EditDialog
        dialogRef={dialog}
        title={editing === "new" ? "Add system" : "Edit system"}
        isNew={editing === "new"}
        stamp={editing && editing !== "new" ? editing : null}
        onSave={save}
        onRemove={remove}
        onClose={() => setEditing(null)}
      >
        {editing && healthData && (
          <>
            <Field label="Name" value={draft.name} onChange={set("name")} required />
            <Select label="Hub system" value={draft.systemCode} onChange={set("systemCode")} options={[["", "None"], ...healthData.systems.map((system) => [system.code, system.name] as [string, string])]} />
            <Field
              label="Check address"
              value={draft.checkUrl}
              onChange={set("checkUrl")}
              required
              area
              hint="A public https:// address the hub opens every 5 minutes: the system's health address, or its sign-in page if it has none"
            />
            <Field
              label="Database check address (optional)"
              value={draft.dbCheckUrl}
              onChange={set("dbCheckUrl")}
              area
              hint="A public https:// address where the system asks its own database one question. The hub asks it 10 times every 5 minutes"
            />
            <Field label="Its health page" value={draft.pageUrl} onChange={set("pageUrl")} area hint="Optional: the system's own health page, for the button on the card" />
            <Field label="Order" value={draft.sort} onChange={set("sort")} type="number" />
            <Select label="Checking" value={draft.active} onChange={set("active")} options={[["1", "On"], ["0", "Paused"]]} />
          </>
        )}
      </EditDialog>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div>
      <dt className="text-micro font-bold uppercase tracking-brand text-ink-subtlest">{label}</dt>
      <dd className="truncate font-semibold tabular-nums text-ink" title={value}>
        {value}
      </dd>
      {note && <dd className="text-label text-ink-subtle">{note}</dd>}
    </div>
  );
}
