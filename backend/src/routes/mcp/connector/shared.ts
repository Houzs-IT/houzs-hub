import type { Context } from "hono";
import type { Env, DevUser } from "../../../types";
import { MCP_ADMIN_PERMISSION } from "../../../services/mcp/store";

export type HonoEnv = { Bindings: Env };

export const originOf = (c: Context<HonoEnv>): string => new URL(c.req.url).origin;

export const isMcpAdmin = (user: DevUser): boolean => user.perms.includes(MCP_ADMIN_PERMISSION);

export const plain = (message: string, status: 400 | 403 = 400) =>
  new Response(`${message}\n`, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export type Identity = { tokenId: string; clientId: string; user: DevUser };
// show_me adds an image item after the JSON text (never SVG); every other tool answers text only.
export type ImageItem = { type: "image"; data: string; mimeType: string };
export type ResourceItem = { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };
export type ToolResult = { content: ({ type: "text"; text: string } | ImageItem | ResourceItem)[]; isError?: boolean; structuredContent?: Record<string, unknown> };
export const firstText = (result: ToolResult): string => result.content.find((x): x is { type: "text"; text: string } => x.type === "text")?.text ?? "";
export const text = (textContent: string, isError = false): ToolResult => ({ content: [{ type: "text", text: textContent }], ...(isError ? { isError: true } : {}) });

export type Outcome = { result: ToolResult; status: number; note: string; target: string };

// Stored under mcp-exports/<sha256 of the link token>.xlsx so a bucket listing never reveals a link.
export const EXPORT_TTL_MS = 15 * 60 * 1000;
export const EXPORT_PREFIX = "mcp-exports/";
export const EXPORT_TOKEN = /^[A-Za-z0-9_-]{32}$/;

export const SHOT_PREFIX = "mcp-exports/shot-";
