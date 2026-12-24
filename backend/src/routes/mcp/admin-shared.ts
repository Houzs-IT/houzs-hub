import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { DevApp } from "../../types";
import { isMcpAdmin } from "./connector";
import { PERMISSIONS } from "../../services/perms";
import { MCP_TOKEN_PREFIX } from "../../services/mcp/store";
import { MAIN_SWITCH } from "../../services/mcp/write-actions";
import { HIGH_SWITCH, MODULE_LABELS, moduleSwitchKey, WRITE_CATALOG } from "../../services/mcp/write-catalog";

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

// The AI must never switch its own actions on, or read who did: a connector token (or a request it set off) is refused
// here as well as at devAuth.
export function denyUnlessSwitchAdmin(c: Context<HonoEnv>): Response | null {
  const bearer = /^Bearer\s+(\S+)/i.exec(c.req.header("Authorization") ?? "")?.[1] ?? "";
  if (c.get("viaMcp") || c.get("aiApproved") || bearer.startsWith(MCP_TOKEN_PREFIX)) return c.json({ error: "AI action switches can only be changed on the AI Connector page, never through the AI." }, 403);
  return denyUnlessAdmin(c);
}

export const MAIN_SWITCH_NAME = "Allow AI actions";
export const HIGH_SWITCH_NAME = "High-risk actions";
export const moduleName = (module: string): string => (MODULE_LABELS[module] ?? module).replace(/\s*\(.*\)$/, "");

// Every module with a label, not only those with a switch today: the switch history still names a module whose
// actions have since been closed, such as the roles switch an admin turned on or off before roles was closed.
const SWITCH_NAMES: Record<string, string> = Object.fromEntries([
  [MAIN_SWITCH, MAIN_SWITCH_NAME],
  [HIGH_SWITCH, HIGH_SWITCH_NAME],
  ...Object.keys(MODULE_LABELS).map((module) => [moduleSwitchKey(module), moduleName(module)]),
]);
export const switchName = (key: string): string => SWITCH_NAMES[key] ?? key;

const PERMISSION_LABELS: Record<string, string> = Object.fromEntries(PERMISSIONS.map((permission) => [permission.key, permission.label]));
const needsText = (needs: readonly (readonly string[])[] | null): string =>
  needs === null ? "signed in only (the record's own rules still apply)" : needs.map((group) => group.map((key) => PERMISSION_LABELS[key] ?? key).join(" + ")).join(" or ");

// The permission most of the module's actions need first, then any extra some actions need.
export function moduleNeedsText(module: string): string {
  const counts = new Map<string, number>();
  for (const entry of WRITE_CATALOG) if (entry.module === module && entry.tier !== "excluded") counts.set(needsText(entry.needs), (counts.get(needsText(entry.needs)) ?? 0) + 1);
  const [main, ...others] = [...counts].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length).map(([text]) => text);
  return others.length ? `${main}; some actions: ${others.join("; ")}` : (main ?? "");
}
