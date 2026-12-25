// What became of the high-risk actions a person sent for approval. The hub's page and the AI's read-only answer share this;
// Approve and Reject exist only on the page.
import { readCardRows } from "./card-frame.ts";
import { APPROVALS_PAGE, isUnknownOutcome, type ActionStore, type ApprovalRow } from "./write-actions.ts";
import { nameAction } from "./staff-words.ts";

export const APPROVAL_HISTORY_DAYS = 7;
export type ApprovalState = "waiting" | "expired" | "approved" | "failed" | "unknown" | "rejected";

export function approvalState(row: ApprovalRow, nowMs: number): ApprovalState {
  if (row.cancelledAt) return "rejected";
  if (row.usedAt) {
    if (row.resultStatus === null || isUnknownOutcome(row.resultStatus)) return "unknown";
    return row.resultStatus < 300 ? "approved" : "failed";
  }
  return row.expiresAt && Date.parse(row.expiresAt) <= nowMs ? "expired" : "waiting";
}

export const readApprovals = (store: Pick<ActionStore, "awaiting">, userId: number, nowMs: number): Promise<ApprovalRow[]> =>
  store.awaiting(userId, new Date(nowMs - APPROVAL_HISTORY_DAYS * 86_400_000).toISOString());

// The card's own first line: the action and the record by name.
export const nameApproval = (row: Pick<ApprovalRow, "summary" | "kind">): string => row.summary.split("\n")[0] || nameAction(row.kind);

const MEANINGS: Record<ApprovalState, string> = {
  waiting: "Not done yet: it waits for this person to click Approve in the hub.",
  expired: "Not done: nobody approved it in time, so it lapsed. Propose it again if it is still wanted.",
  approved: "Approved and saved.",
  failed: "Approved, but the hub did not save it.",
  unknown: "Approved, but it is not known whether it was saved. Check the record before trying again.",
  rejected: "Not done: rejected in the hub, or cancelled in the chat.",
};

export function describeApprovals(rows: readonly ApprovalRow[], origin: string, nowMs: number) {
  const requests = rows.map((row) => {
    const state = approvalState(row, nowMs);
    return {
      state,
      meaning: MEANINGS[state],
      what: nameApproval(row),
      // The stored details are emptied once a request ends; the rows the person saw stay.
      summary: readCardRows(row.summary),
      sentAt: row.waitingSince,
      ...(state === "waiting" ? { approveBefore: row.expiresAt } : {}),
      ...(["failed", "unknown"].includes(state) ? { result: row.resultNote } : {}),
    };
  });
  const waiting = requests.filter((request) => request.state === "waiting").length;
  return {
    waiting,
    requests,
    page: `${origin}${APPROVALS_PAGE}`,
    note: `This person's own high-risk AI actions of the last ${APPROVAL_HISTORY_DAYS} days, newest first. ${waiting ? "Do not propose a waiting one again: the person approves or rejects it on the page. " : ""}Other changes are done, or not, at the moment of the yes, so they are not listed.`,
  };
}

export const OWN_APPROVALS_TOOL = {
  name: "my_ai_approvals",
  title: "What became of my AI requests (quick answer)",
  description: "The high-risk actions this person sent for approval through an AI app: still waiting, approved and saved, rejected, lapsed or failed, and why. Read-only: approving happens in the hub.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: false },
};
