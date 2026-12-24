import { useCallback, useEffect, useState } from "react";
import { Button, Empty, Section, hub, when } from "./connector-kit";

type ApprovalState = "waiting" | "expired" | "approved" | "failed" | "unknown" | "rejected";
type Sentence = (string | { typed: string })[];
type CardValue = { blank: string } | { typed: string } | { said: Sentence };
type CardRow = { note: Sentence } | { label: string; before: CardValue; after: CardValue } | { label: string; now: CardValue };
type Approval = {
  id: string;
  action: string;
  what: string;
  target: string;
  summary: string;
  card: CardRow[] | null;
  warnings: Sentence[];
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

// Whatever was typed sits inside its own box, so it can never stand where the hub's own words stand.
function ValueBox({ heading, value }: { heading: string; value: CardValue }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-ink-subtle">{heading}</div>
      {"blank" in value ? <div className="py-1 text-sm italic text-ink-subtle">{value.blank}</div> : <div dir="auto" className="whitespace-pre-wrap rounded-md border [overflow-wrap:anywhere] border-line bg-surface-2 px-2 py-1 text-sm text-ink">{"said" in value ? value.said.map((piece) => (typeof piece === "string" ? piece : piece.typed)).join("") : value.typed}</div>}
    </div>
  );
}

const TypedText = ({ text }: { text: string }) => <bdi className="rounded border border-line bg-surface-2 px-1 [box-decoration-break:clone] [overflow-wrap:anywhere]">{text}</bdi>;
const Words = ({ sentence }: { sentence: Sentence }) => <>{sentence.map((piece, i) => (typeof piece === "string" ? piece : <TypedText key={i} text={piece.typed} />))}</>;

function Card({ rows }: { rows: CardRow[] }) {
  return (
    <div className="space-y-2">
      {rows.map((row, i) =>
        "note" in row ? (
          <p key={i} className="break-words text-sm text-ink">
            <Words sentence={row.note} />
          </p>
        ) : (
          <div key={i} className="border-t border-line pt-2">
            <div className="mb-1 break-words text-sm font-medium text-ink">{row.label}</div>
            <div className="grid gap-2 sm:grid-cols-2">
              {"now" in row ? <ValueBox heading="Now" value={row.now} /> : <><ValueBox heading="Before" value={row.before} /><ValueBox heading="After" value={row.after} /></>}
            </div>
          </div>
        ),
      )}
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
                  {approval.what} <span className="text-ink-subtle">({approval.action}, <TypedText text={approval.target} />)</span>
                </div>
                <span className="text-xs text-ink-subtle">{STATE_LABEL[approval.state]}</span>
              </div>
              <div className="text-xs text-ink-subtle">
                Proposed by you through <TypedText text={approval.app} /> {when(approval.proposedAt)} · {approval.state === "waiting" ? `lapses ${when(approval.expiresAt)}` : `lapsed ${when(approval.expiresAt)}`}
              </div>
              {approval.card ? (
                <Card rows={approval.card} />
              ) : (
                // Prepared before cards had fields: the server refuses to approve it, so it is only shown.
                <Values label="Details" values={approval.summary} />
              )}
              {approval.warnings.map((warning, i) => (
                <p key={i} className="text-sm text-ink-subtle"><Words sentence={warning} /></p>
              ))}
              {approval.result && <p className="text-xs text-ink-subtle">The hub answered: <TypedText text={approval.result} /></p>}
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
