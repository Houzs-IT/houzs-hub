import type { Context } from "hono";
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
