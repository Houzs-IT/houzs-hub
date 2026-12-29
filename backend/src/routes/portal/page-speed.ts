import { Hono } from "hono";
import { need } from "../../middleware/dev-auth";
import { MAX_REPORT_BYTES, listPageSpeedStaff, readPageSpeedFilter, readPageSpeedRows, savePageSpeed, summarisePageSpeed } from "../../services/page-speed";
import { readPageWaits, readRequestCounts, readSlowParts, savePageSpeedTimes } from "../../services/page-speed-times";
import type { DevApp } from "../../types";

// The hub's own pages are filed under its own row in the systems list.
const HUB_SYSTEM_CODE = "IT";

const pageSpeed = new Hono<DevApp>();

// Any signed-in person: their browser sends how long the hub's own pages took.
pageSpeed.post("/", async (c) => {
  const text = await c.req.text();
  if (text.length > MAX_REPORT_BYTES) return c.json({ error: "Report too large (64 KB at most)" }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return c.json({ error: "Report must be JSON" }, 400);
  }
  const rows = readPageSpeedRows(body);
  if (!rows) return c.json({ error: "Send rows as a list" }, 400);
  const { id, name } = c.get("user");
  await savePageSpeed(c.get("db"), HUB_SYSTEM_CODE, { key: String(id), name: name.slice(0, 80) }, rows);
  await savePageSpeedTimes(c.get("db"), HUB_SYSTEM_CODE, String(id), rows, readRequestCounts(body));
  return c.json({ ok: true }, 201);
});

pageSpeed.get("/", need("health_view", "health_edit"), async (c) => {
  const filter = readPageSpeedFilter((name) => c.req.query(name));
  const [summary, parts] = await Promise.all([summarisePageSpeed(c.get("db"), filter), readSlowParts(c.get("db"), filter)]);
  return c.json({ ...summary, parts });
});

pageSpeed.get("/staff", need("health_view", "health_edit"), async (c) => {
  const filter = readPageSpeedFilter((name) => c.req.query(name));
  const page = c.req.query("page") ?? "";
  if (!filter.system || !page || !filter.device) return c.json({ error: "Give the system, page and device" }, 400);
  const [people, waits] = await Promise.all([listPageSpeedStaff(c.get("db"), filter, page), readPageWaits(c.get("db"), filter, page)]);
  return c.json({ people, ...waits });
});

export default pageSpeed;
