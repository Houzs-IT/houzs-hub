import { and, eq } from "drizzle-orm";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { getDb, schema, type DB } from "../db/client";
import { sha256Hex } from "../services/crypto";
import { mcpDbOf } from "../services/mcp/db";
import { takeSlots } from "../services/mcp/store";
import { secondsToNextMinute, sysSlots } from "../services/sys-rate-limit";
import type { Env, SysApp } from "../types";

// At most one write a minute per system for the Integrations page, since every reporter's unread badge polls through here.
export async function systemForKey<E extends { Bindings: Env }>(c: Context<E>, db: DB = getDb(c.env)): Promise<{ code: string } | Response> {
  const header = c.req.header("Authorization") ?? "";
  const key = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!key) return c.json({ error: "Missing API key" }, 401);

  const [system] = await db
    .select({ code: schema.systems.code, lastCallAt: schema.systems.lastCallAt })
    .from(schema.systems)
    .where(and(eq(schema.systems.apiKeyHash, await sha256Hex(key)), eq(schema.systems.active, 1)))
    .limit(1);
  if (!system) return c.json({ error: "Invalid API key" }, 401);

  const now = new Date();
  if (!system.lastCallAt || now.getTime() - Date.parse(system.lastCallAt) > 60_000) {
    await db.update(schema.systems).set({ lastCallAt: now.toISOString() }).where(eq(schema.systems.code, system.code));
  }
  return { code: system.code };
}

// Server-to-server only: browsers never see the key; the system vouches for the reporter via X-Reporter-Id.
export const systemAuth = createMiddleware<SysApp>(async (c, next) => {
  const db = getDb(c.env);
  const system = await systemForKey(c, db);
  if (system instanceof Response) return system;

  const reporterId = (c.req.header("X-Reporter-Id") ?? "").trim();
  let fullSlot: number;
  try {
    fullSlot = await takeSlots(mcpDbOf(db), sysSlots(system.code, c.req.method, reporterId));
  } catch (error) {
    // Fail closed, as the AI Connector's limiter does: an unchecked caller could flood the ticket queue.
    console.error("[sys] limiter failed:", error);
    return c.json({ error: "Could not check the rate limit. Try again in a minute." }, 503);
  }
  if (fullSlot >= 0) return c.json({ error: "Too many requests from this system. Try again in a minute." }, 429, { "Retry-After": String(secondsToNextMinute()) });

  if (!reporterId) return c.json({ error: "Missing X-Reporter-Id" }, 400);

  c.set("systemCode", system.code);
  c.set("reporterId", reporterId);
  await next();
});
