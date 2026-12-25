import type { Env } from "../types";

// The hub's public address, for links that leave a request: mail and another system's sign-in return.
export function hubOrigin(c: { env: Env; req: { url: string } }): string {
  const configuredOrigin = (c.env.HUB_ORIGIN ?? "").replace(/\/+$/, "");
  return /^https:\/\//.test(configuredOrigin) ? configuredOrigin : new URL(c.req.url).origin;
}
