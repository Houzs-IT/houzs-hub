import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { DevApp } from "../../types";
import { isMcpAdmin } from "./connector";

export type HonoEnv = DevApp;

export const num = (row: Record<string, unknown>, key: string): number => Number(row[key] ?? 0);
export const readText = (row: Record<string, unknown>, key: string): string => (row[key] === null || row[key] === undefined ? "" : String(row[key]));
export const iso = (value: unknown): string | null => (value === null || value === undefined ? null : value instanceof Date ? value.toISOString() : String(value));

export function denyUnlessAdmin(c: Context<HonoEnv>): Response | null {
  return isMcpAdmin(c.get("user")) ? null : c.json({ error: "Only the AI Connector admin can do that." }, 403);
}

export const connectorUrl = (c: Context<HonoEnv>): string => `${new URL(c.req.url).origin}/api/mcp`;

// Admin changes only from the hub's own pages: Sec-Fetch-Site when the browser sends it (it survives the dev proxy),
// else Origin, which must be this host. A request with neither is refused.
export const sameOriginWrites = createMiddleware<HonoEnv>(async (c, next) => {
  if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS") return next();
  const fetchSite = c.req.header("Sec-Fetch-Site");
  const origin = c.req.header("Origin");
  const isOwnPage = fetchSite ? fetchSite === "same-origin" : origin === new URL(c.req.url).origin;
  if (!isOwnPage) return c.json({ error: "Admin changes must come from the hub's own AI Connector page." }, 403);
  await next();
});
