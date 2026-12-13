import type { Context } from "hono";
import type { Env, DevUser } from "../../../types";
import { MCP_ADMIN_PERMISSION } from "../../../services/mcp/store";
import type { ImageItem, ResourceItem } from "../../../services/mcp/file-parts";

export type HonoEnv = { Bindings: Env };

export const originOf = (c: Context<HonoEnv>): string => new URL(c.req.url).origin;

export const isMcpAdmin = (user: DevUser): boolean => user.perms.includes(MCP_ADMIN_PERMISSION);

export const plain = (message: string, status: 400 | 403 = 400) =>
  new Response(`${message}\n`, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export type Identity = { tokenId: string; clientId: string; user: DevUser };
// A file tool adds the file itself after the JSON text: an image item (never SVG) or a resource with a blob.
export type ToolResult = { content: ({ type: "text"; text: string } | ImageItem | ResourceItem)[]; isError?: boolean; structuredContent?: Record<string, unknown> };
export const firstText = (result: ToolResult): string => result.content.find((x): x is { type: "text"; text: string } => x.type === "text")?.text ?? "";
export const text = (textContent: string, isError = false): ToolResult => ({ content: [{ type: "text", text: textContent }], ...(isError ? { isError: true } : {}) });

export type Outcome = { result: ToolResult; status: number; note: string; target: string };

