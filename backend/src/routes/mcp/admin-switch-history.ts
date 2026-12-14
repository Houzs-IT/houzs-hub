import { Hono } from "hono";
import { mcpDbOf } from "../../services/mcp/db";
import { denyUnlessSwitchAdmin, iso, num, readText, switchName, type HonoEnv } from "./admin-shared";

const PAGE_SIZE = 25;
const MAX_PAGE = 400;

const history = new Hono<HonoEnv>();

// The AI action switch changes from the Audit trail, newest first: who, when, which switch, before and after.
history.get("/admin/switch-history", async (c) => {
  const denied = denyUnlessSwitchAdmin(c);
  if (denied) return denied;
  const page = Math.min(MAX_PAGE, Math.max(1, Math.floor(Number(c.req.query("page") ?? 1)) || 1));
  const db = mcpDbOf(c.get("db"));
  const [changes, total] = await Promise.all([
    db
      .prepare(
        `SELECT id, at, actor_name, entity_id, before->>'enabled' AS before_enabled, after->>'enabled' AS after_enabled, note
           FROM audit_log WHERE entity = 'ai_action_switch' ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`,
      )
      .bind(PAGE_SIZE, (page - 1) * PAGE_SIZE)
      .all<Record<string, unknown>>(),
    db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity = 'ai_action_switch'").first<Record<string, unknown>>(),
  ]);
  return c.json({
    page,
    pageSize: PAGE_SIZE,
    total: num(total ?? {}, "n"),
    changes: changes.results.map((row) => ({
      id: readText(row, "id"),
      at: iso(row.at),
      by: readText(row, "actor_name"),
      key: readText(row, "entity_id"),
      name: switchName(readText(row, "entity_id")),
      before: readText(row, "before_enabled") === "true",
      after: readText(row, "after_enabled") === "true",
      note: readText(row, "note"),
    })),
  });
});

export default history;
