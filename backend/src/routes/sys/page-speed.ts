import { Hono } from "hono";
import { getDb } from "../../db/client";
import { systemForKey } from "../../middleware/system-auth";
import { MAX_REPORT_BYTES, readPageSpeedPerson, readPageSpeedRows, savePageSpeed } from "../../services/page-speed";
import { readRequestCounts, savePageSpeedTimes } from "../../services/page-speed-times";
import type { Env } from "../../types";

// The system vouches for its own signed-in person in the body, so there is no X-Reporter-Id.
const sysPageSpeed = new Hono<{ Bindings: Env }>();

sysPageSpeed.post("/", async (c) => {
  const db = getDb(c.env);
  const system = await systemForKey(c, db);
  if (system instanceof Response) return system;
  const text = await c.req.text();
  if (text.length > MAX_REPORT_BYTES) return c.json({ error: "Report too large (64 KB at most)" }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return c.json({ error: "Report must be JSON" }, 400);
  }
  const person = readPageSpeedPerson(body);
  const rows = readPageSpeedRows(body);
  if (!person || !rows) return c.json({ error: "Send person with a key, and rows as a list" }, 400);
  await savePageSpeed(db, system.code, person, rows);
  await savePageSpeedTimes(db, system.code, person.key, rows, readRequestCounts(body));
  return c.json({ ok: true }, 201);
});

export default sysPageSpeed;
