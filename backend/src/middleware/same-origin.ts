import { createMiddleware } from "hono/factory";
import type { DevApp } from "../types";

export const CROSS_SITE_WRITE = "Changes must come from the hub's own pages.";

export function isSameOriginRequest(request: { url: string; header(name: string): string | undefined }): boolean {
  const fetchSite = request.header("Sec-Fetch-Site");
  if (fetchSite) return fetchSite === "same-origin";
  return request.header("Origin") === new URL(request.url).origin;
}

// SameSite=Lax still lets a sibling subdomain (another houzscentury.com site) send the hub cookie, so a signed-in
// write must come from the hub's own origin. The AI Connector's in-process calls carry their own proof instead.
export const sameOriginWrites = createMiddleware<DevApp>(async (c, next) => {
  const method = c.req.method;
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
  if (c.get("viaMcp") || c.get("aiApproved")) return next();
  if (!isSameOriginRequest({ url: c.req.url, header: (name) => c.req.header(name) })) return c.json({ error: CROSS_SITE_WRITE }, 403);
  await next();
});
