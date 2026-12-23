import { useState } from "react";
import { Section, cn, hub } from "./connector-kit";
import type { ActionsState, ActionSwitch } from "./connector-kit";
import TurnAllSwitches from "./TurnAllSwitches";

const MAIN_SWITCH = "actions_enabled";

// role="switch" so screen readers say on / off; the 40px label keeps the tap target big enough on phones.
function Switch({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex h-10 shrink-0 items-center disabled:opacity-50"
    >
      <span className={cn("relative h-6 w-11 rounded-full transition-colors", checked ? "bg-primary" : "bg-line-strong")}>
        <span className={cn("absolute top-0.5 h-5 w-5 rounded-full bg-surface shadow transition-all", checked ? "left-[22px]" : "left-0.5")} />
      </span>
    </button>
  );
}

function ModuleRow({ module, isMainOn, busy, onSet }: { module: ActionSwitch; isMainOn: boolean; busy: boolean; onSet: (key: string, enabled: boolean) => void }) {
  const name = module.name ?? module.label;
  return (
    <li className="flex items-start justify-between gap-3 px-4 py-3 sm:px-5">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
          {name}
          {module.isHighRisk && <span className="rounded-full bg-err-bg px-2 py-0.5 text-xs font-semibold text-err">High risk</span>}
        </div>
        {module.changes && <p className="text-body text-ink-subtle">{module.changes}</p>}
        {module.needs && <p className="text-xs text-ink-subtle">Needs permission: {module.needs}</p>}
        {!isMainOn && <p className="text-xs text-ink-subtle">Works only while Allow AI actions is on.</p>}
      </div>
      <Switch label={name} checked={module.enabled} disabled={busy} onChange={(enabled) => onSet(module.key, enabled)} />
    </li>
  );
}

// Card 1 "Allow AI actions" (main switch, Turn all on / off) and card 2 "AI write actions" (one row per module).
export default function AiActionSwitches({ a, reload }: { a: ActionsState; reload: () => void }) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const setSwitch = async (key: string, enabled: boolean) => {
    setBusyKey(key);
    setErr(null);
    try {
      await hub.post("/admin/actions", { key, enabled });
      reload();
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyKey(null);
    }
  };
  const busy = busyKey !== null;

  return (
    <>
      <Section
        title="Allow AI actions"
        sub={`The main switch. While it is off, the AI can only look things up. Off by default. Each change is shown to the person first (before and after) and needs their yes; one confirmation does one change, valid ${a.confirmMinutes} minutes. At most ${a.perDay} confirmed actions per person a day${a.perDayHigh ? `, ${a.perDayHigh} of them high-risk` : ""}. Every action is in the lookups list and in the Audit trail as AI Connector.`}
        right={
          <div className="flex flex-wrap items-center justify-end gap-3">
            <Switch label="Allow AI actions" checked={a.enabled} disabled={busy} onChange={(enabled) => void setSwitch(MAIN_SWITCH, enabled)} />
            <TurnAllSwitches a={a} busy={busy} reload={reload} />
          </div>
        }
      >
        {err && (
          <div role="alert" className="mx-4 my-3 rounded-lg border border-err/40 bg-err-bg p-3 text-sm text-err sm:mx-5">
            {err}
          </div>
        )}
      </Section>
      <Section title="AI write actions" sub="One switch per module. Each action still needs the person's own permission, like the same button in the hub.">
        <ul className="divide-y divide-line">
          {a.list.map((module) => (
            <ModuleRow key={module.key} module={module} isMainOn={a.enabled} busy={busy} onSet={(key, enabled) => void setSwitch(key, enabled)} />
          ))}
        </ul>
      </Section>
    </>
  );
}
