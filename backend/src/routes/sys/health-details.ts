import { Hono, type Context } from "hono";
import { getDb, schema } from "../../db/client";
import { systemForKey } from "../../middleware/system-auth";
import { listWaitingRequests, readCloseResults, saveCloseResults } from "../../services/health/close-requests";
import { readDetails } from "../../services/health/details";
import { nowIso } from "../../services/tickets";
import type { Env } from "../../types";

// What is behind the health report: the newest copy only. The answer carries what a person asked the system to do.
const healthDetails = new Hono<{ Bindings: Env }>();

const MAX_BYTES = 256 * 1024;

async function readBody(c: Context<{ Bindings: Env }>): Promise<{ body: unknown } | Response> {
  const text = await c.req.text();
  if (text.length > MAX_BYTES) return c.json({ error: "Details too large (256 KB at most)" }, 413);
  try {
    return { body: JSON.parse(text) };
  } catch {
    return c.json({ error: "Details must be JSON" }, 400);
  }
}

healthDetails.post("/", async (c) => {
  const system = await systemForKey(c);
  if (system instanceof Response) return system;
  const sent = await readBody(c);
  if (sent instanceof Response) return sent;
  const details = readDetails(sent.body);
  if (!details) return c.json({ error: "Details must carry sections" }, 400);
  const db = getDb(c.env);
  const received = { receivedAt: nowIso(), details };
  await db.insert(schema.healthDetails).values({ systemCode: system.code, ...received }).onConflictDoUpdate({ target: schema.healthDetails.systemCode, set: received });
  return c.json({ ok: true, requests: await listWaitingRequests(db, system.code) }, 201);
});

healthDetails.post("/results", async (c) => {
  const system = await systemForKey(c);
  if (system instanceof Response) return system;
  const sent = await readBody(c);
  if (sent instanceof Response) return sent;
  const results = readCloseResults(sent.body);
  if (!results) return c.json({ error: "Results must be a list" }, 400);
  await saveCloseResults(getDb(c.env), system.code, results);
  return c.json({ ok: true });
});

export default healthDetails;
