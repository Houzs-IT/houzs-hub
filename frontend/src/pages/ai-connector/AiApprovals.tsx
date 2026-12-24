import { useCallback, useEffect, useState } from "react";
import { Button, Empty, Section, hub, when } from "./connector-kit";

type ApprovalState = "waiting" | "expired" | "approved" | "failed" | "unknown" | "rejected";
type Approval = {
  id: string;
  action: string;
  what: string;
  target: string;
  summary: string;
  before: unknown;
  after: unknown;
  app: string;
  proposedAt: string | null;
  waitingSince: string | null;
  expiresAt: string | null;
  state: ApprovalState;
  result: string;
};

const STATE_LABEL: Record<ApprovalState, string> = { waiting: "Waiting for you", expired: "Lapsed, not done", approved: "Approved and done", failed: "Approved, but the hub refused it", unknown: "Approved, but not known if it was saved", rejected: "Rejected, not done" };

// Every value whole: the connector refuses a proposal it cannot show in full.
function Values({ label, values }: { label: string; values: unknown }) {
  if (values === null || values === undefined) return null;
  return (
    <div>
      <div className="mb-1 text-xs font-semibold text-ink-subtle">{label}</div>
      <pre className="whitespace-pre-wrap break-words rounded-lg border border-line bg-surface-2 p-2 text-xs text-ink">{typeof values === "string" ? values : JSON.stringify(values, null, 2)}</pre>
    </div>
  );
}

// Same mark as the server's card-text.ts: what follows a line break inside a value. It gets a box of its own, and a long
// line is indented where it wraps, so typed text never starts where one of the card's own lines starts.
const VALUE_LINE = "  | ";

function SummaryLines({ summary }: { summary: string }) {
  const blocks: { line: string; more: string[] }[] = [];
  for (const line of summary.split("\n")) {
    if (line.startsWith(VALUE_LINE) && blocks.length) blocks[blocks.length - 1].more.push(line.slice(VALUE_LINE.length));
    else blocks.push({ line, more: [] });
  }
  return (
    <div className="space-y-1 text-sm text-ink">
      {blocks.map((block, i) => (
        <div key={i}>
          <div className="whitespace-pre-wrap break-words pl-4 -indent-4">{block.line}</div>
          {block.more.length > 0 && <div className="ml-4 mt-1 whitespace-pre-wrap break-words border-l-2 border-line pl-2 text-ink-subtle">{block.more.join("\n")}</div>}
        </div>
      ))}
    </div>
  );
}

// High-risk changes an AI app proposed for you. Nothing ran yet: Approve does it once, as you, through the hub's own screens' rules.
// showEmpty: the admin layout always shows this section, with a line when nothing is waiting.
export default function AiApprovals({ showEmpty = false }: { showEmpty?: boolean }) {
  const [approvals, setApprovals] = useState<Approval[] | null>(null);
  const [hours, setHours] = useState(24);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((currentTick) => currentTick + 1), []);

  useEffect(() => {
    const abortController = new AbortController();
    void hub
      .get<{ hoursToApprove: number; actions: Approval[] }>("/approvals", { signal: abortController.signal })
      .then((reply) => {
        setApprovals(reply.actions);
        setHours(reply.hoursToApprove);
      })
      .catch((error: unknown) => {
        if (!abortController.signal.aborted) setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
      });
    return () => abortController.abort();
  }, [tick]);

  const decide = async (approval: Approval, decision: "approve" | "reject") => {
    if (busyId) return;
    setBusyId(approval.id);
    setMessage(null);
    try {
      const reply = await hub.post<{ message: string }>(`/approvals/${approval.id}/${decision}`);
      setMessage({ ok: true, text: reply.message });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusyId(null);
      reload();
    }
  };

  if (!showEmpty && (!approvals || approvals.length === 0)) return null;
  const shownApprovals = approvals ?? [];
  const waiting = shownApprovals.filter((approval) => approval.state === "waiting").length;
  return (
    <div id="approvals">
      <Section title={`AI actions waiting for your approval${waiting ? ` (${waiting})` : ""}`} sub={`High-risk changes an AI app proposed for you. Nothing has been done yet: Approve carries it out once, as you; Reject or ${hours} hours without an answer changes nothing.`}>
        {message && (
          <div role="status" className={message.ok ? "mx-4 mt-3 rounded-lg bg-synced-bg p-3 text-sm text-ink sm:mx-5" : "mx-4 mt-3 rounded-lg border border-err/40 bg-err-bg p-3 text-sm text-err sm:mx-5"}>
            {message.text}
          </div>
        )}
        {shownApprovals.length === 0 && <Empty>{approvals ? "Nothing is waiting for your approval." : "Loading…"}</Empty>}
        <ul className="divide-y divide-line">
          {shownApprovals.map((approval) => (
            <li key={approval.id} className="space-y-2 px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="font-medium text-ink">
                  {approval.what} <span className="text-ink-subtle">({approval.action}, {approval.target})</span>
                </div>
                <span className="text-xs text-ink-subtle">{STATE_LABEL[approval.state]}</span>
              </div>
              <div className="text-xs text-ink-subtle">
                Proposed by you through {approval.app} {when(approval.proposedAt)} · {approval.state === "waiting" ? `lapses ${when(approval.expiresAt)}` : `lapsed ${when(approval.expiresAt)}`}
              </div>
              <SummaryLines summary={approval.summary} />
              <div className="grid gap-2 sm:grid-cols-2">
                <Values label="Before" values={approval.before} />
                <Values label="After" values={approval.after} />
              </div>
              {approval.result && <p className="text-xs text-ink-subtle">{approval.result}</p>}
              {approval.state === "waiting" && (
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busyId !== null} onClick={() => void decide(approval, "approve")}>
                    Approve
                  </Button>
                  <Button variant="secondary" disabled={busyId !== null} onClick={() => void decide(approval, "reject")}>
                    Reject
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
