import { Hono } from "hono";
import type { Context } from "hono";
import { mcpDbOf } from "../../services/mcp/db";
import { appLabel } from "../../services/mcp/store";
import { aiConnectorActor, APPROVAL_TTL_MS, approveAction, isUnknownOutcome, mcpActionStore, rejectAction, type ActionDeps, type ApprovalRow } from "../../services/mcp/write-actions";
import { showJson, showName } from "../../services/mcp/card-text";
import { catalogEntry } from "../../services/mcp/write-catalog";
import { auditAs } from "../../services/audit";
import { innerAsPerson } from "./connector/tools";
import { executionCtxOf } from "./connector/shared";
import type { HonoEnv } from "./admin-shared";

// "AI actions waiting for your approval": high-risk proposals an AI app made for this person. Mounted under admin.ts,
// which refuses the connector's own token, so only the person's normal hub session reaches these routes.
const app = new Hono<HonoEnv>();

function personDeps(c: Context<HonoEnv>): ActionDeps {
  const user = c.get("user");
  const db = c.get("db");
  const asPerson = (route: { method: string; path: string; body?: unknown }) => innerAsPerson(c.req.raw, c.env, executionCtxOf(c), db, route);
  return {
    store: mcpActionStore(mcpDbOf(db)),
    tokenId: "",
    userId: user.id,
    userName: user.name,
    perms: user.perms,
    origin: new URL(c.req.url).origin,
    read: (path) => asPerson({ method: "GET", path }),
    write: (_actionId, route) => asPerson(route),
    audit: (entry) => auditAs(db, aiConnectorActor(user.id, user.name), entry),
  };
}

const APPROVAL_HISTORY_DAYS = 7;

type ApprovalState = "waiting" | "expired" | "approved" | "failed" | "unknown" | "rejected";

function approvalState(row: ApprovalRow, nowMs: number): ApprovalState {
  if (row.cancelledAt) return "rejected";
  if (row.usedAt) {
    if (row.resultStatus === null || isUnknownOutcome(row.resultStatus)) return "unknown";
    return row.resultStatus < 300 ? "approved" : "failed";
  }
  return row.expiresAt && Date.parse(row.expiresAt) <= nowMs ? "expired" : "waiting";
}

app.get("/", async (c) => {
  const nowMs = Date.now();
  const rows = await mcpActionStore(mcpDbOf(c.get("db"))).awaiting(c.get("user").id, new Date(nowMs - APPROVAL_HISTORY_DAYS * 86_400_000).toISOString());
  return c.json({
    hoursToApprove: APPROVAL_TTL_MS / 3_600_000,
    actions: rows.map((row) => {
      const entry = catalogEntry(row.kind);
      const state = approvalState(row, nowMs);
      return {
        id: row.id,
        action: row.kind,
        what: entry?.summary ?? row.kind,
        target: showName(String(row.payload.label ?? "")),
        // Shown whole: proposals with a value too long to show were refused when proposed.
        summary: row.summary,
        before: state === "waiting" || state === "expired" ? showJson(row.payload.before) : null,
        after: state === "waiting" || state === "expired" ? showJson(row.payload.after) : null,
        app: showName(appLabel(row.clientName, row.redirectUris)),
        proposedAt: row.proposedAt,
        waitingSince: row.waitingSince,
        expiresAt: row.expiresAt,
        state,
        result: ["failed", "approved", "unknown"].includes(state) ? row.resultNote : "",
      };
    }),
  });
});

const answer = (c: Context<HonoEnv>, outcome: { ok: boolean; text: string; status: number }) =>
  outcome.ok ? c.json({ ok: true, message: outcome.text }) : c.json({ error: outcome.text }, outcome.status as 400);

app.post("/:id/approve", async (c) => answer(c, await approveAction(personDeps(c), c.req.param("id"))));
app.post("/:id/reject", async (c) => answer(c, await rejectAction(personDeps(c), c.req.param("id"))));

export default app;
