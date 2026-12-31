import { useState } from "react";
import { useHeldWork } from "../../lib/use-new-version";
import { Button, Section, TD, TH, cn, hub } from "./connector-kit";
import type { LeakRow, Person } from "./connector-kit";

export default function LeakCheck({ people }: { people: Person[] }) {
  const [who, setWho] = useState("");
  const [rows, setRows] = useState<LeakRow[]>([]);
  const [prog, setProg] = useState<{ done: number; total: number } | null>(null);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useHeldWork(running || rows.length > 0);

  const run = async () => {
    setRunning(true);
    setErr(null);
    setRows([]);
    setProg(null);
    try {
      let offset = 0;
      const all: LeakRow[] = [];
      for (let guard = 0; guard < 300; guard++) {
        // eslint-disable-next-line no-await-in-loop -- one server page at a time, so progress shows and the Worker never runs the whole sweep at once
        const leakPage = await hub.post<{ total: number; next: number; done: boolean; rows: LeakRow[] }>("/admin/leak-check", { userId: Number(who), offset });
        all.push(...leakPage.rows);
        setRows([...all]);
        setProg({ done: leakPage.next, total: leakPage.total });
        if (leakPage.done) break;
        offset = leakPage.next;
      }
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setRunning(false);
    }
  };

  const opened = rows.filter((r) => r.outcome === "opened");
  const refused = rows.filter((r) => r.outcome === "refused").length;
  const errors = rows.filter((r) => r.outcome === "error").length;
  const withSensitive = opened.filter((r) => r.sensitive.length > 0);

  return (
    <Section
      title="Leak check"
      sub="Reads every module as one approved staff account, exactly as their AI would. Shows field names only, never values."
      right={
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="leakwho" className="sr-only">
            Account
          </label>
          <select id="leakwho" value={who} onChange={(event) => setWho(event.target.value)} className="h-9 rounded-lg border border-line bg-surface px-2 text-sm text-ink">
            <option value="">Choose an approved staff account…</option>
            {people.map((staffMember) => (
              <option key={staffMember.userId} value={staffMember.userId}>
                {staffMember.name} · {staffMember.position}
              </option>
            ))}
          </select>
          <Button disabled={!who || running} onClick={() => void run()}>
            {running ? "Checking…" : "Run check"}
          </Button>
        </div>
      }
    >
      {err && <p className="px-4 py-3 text-sm text-err sm:px-5">{err}</p>}
      {prog && (
        <div className="grid grid-cols-2 gap-3 px-4 py-4 sm:grid-cols-4 sm:px-5">
          {[
            ["Checked", `${prog.done} / ${prog.total}`, ""],
            ["Opened", String(opened.length), "this person may read"],
            ["Refused", String(refused), "no permission (correct)"],
            ["Money / people fields", String(withSensitive.length), "endpoints showing cost, salary, margin…"],
          ].map(([l, v, sub]) => (
            <div key={l} className="rounded-lg border border-line bg-surface-2 p-3">
              <div className="text-xs text-ink-subtle">{l}</div>
              <div className="text-xl font-semibold text-ink">{v}</div>
              {sub && <div className="text-label text-ink-subtle">{sub}</div>}
            </div>
          ))}
          {errors > 0 && <div className="col-span-full text-xs text-ink-subtle">{errors} of the lists could not be read, usually because a filter is needed. This is not a leak.</div>}
        </div>
      )}
      {opened.length > 0 && (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full min-w-[720px] border-collapse">
            <thead className="bg-surface-2">
              <tr>
                <th className={TH}>Endpoint this person can open</th>
                <th className={TH}>Money / people fields in the reply</th>
              </tr>
            </thead>
            <tbody>
              {opened.map((leakRow) => (
                <tr key={leakRow.path} className="border-t border-line">
                  <td className={cn(TD, "font-mono text-meta")}>{leakRow.path}</td>
                  <td className={cn(TD, leakRow.sensitive.length ? "font-semibold text-err" : "text-ink-subtle")}>{leakRow.sensitive.join(", ") || "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
