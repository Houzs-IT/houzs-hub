import { Hono } from "hono";
import { listHubNotices, markHubNoticesRead } from "../../services/hub-notices";
import { mcpDbOf } from "../../services/mcp/db";
import type { DevApp } from "../../types";

// Everyone signed in reads and clears their own.
const notices = new Hono<DevApp>();

notices.get("/", async (c) => c.json(await listHubNotices(mcpDbOf(c.get("db")), c.get("user").id)));

notices.post("/read", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { id?: unknown };
  const noticeId = body.id === undefined ? null : Number(body.id);
  if (noticeId !== null && !Number.isInteger(noticeId)) return c.json({ error: "Notification not found" }, 404);
  await markHubNoticesRead(mcpDbOf(c.get("db")), c.get("user").id, noticeId);
  return c.json({ ok: true });
});

export default notices;
