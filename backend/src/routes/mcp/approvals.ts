import { Hono } from "hono";
import type { Context } from "hono";
import { mcpDbOf } from "../../services/mcp/db";
import { appLabel } from "../../services/mcp/store";
import { aiConnectorActor, APPROVAL_TTL_MS, CARD_FORMAT, approveAction, mcpActionStore, rejectAction, type ActionDeps } from "../../services/mcp/write-actions";
import { readCardRows } from "../../services/mcp/card-frame";
import { approvalState, nameApproval, readApprovals } from "../../services/mcp/own-approvals";
import { showName } from "../../services/mcp/card-text";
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

app.get("/", async (c) => {
  const nowMs = Date.now();
  const rows = await readApprovals(mcpActionStore(mcpDbOf(c.get("db"))), c.get("user").id, nowMs);
  return c.json({
    hoursToApprove: APPROVAL_TTL_MS / 3_600_000,
    actions: rows.map((row) => {
      const state = approvalState(row, nowMs);
      return {
        id: row.id,
        action: row.kind,
        what: nameApproval(row),
        summary: readCardRows(row.summary),
        // Every value whole: a proposal with one too long to show was refused when it was proposed. The first line is the heading.
        card: Array.isArray(row.payload.card) ? row.payload.card.slice(row.payload.cardFormat === CARD_FORMAT ? 1 : 0) : null,
        // A card in today's format already ends with its warnings.
        warnings: row.payload.cardFormat !== CARD_FORMAT && Array.isArray(row.payload.warnings) ? row.payload.warnings : [],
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
