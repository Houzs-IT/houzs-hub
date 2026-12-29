import { PAGE_NAMES } from "../components/layout/page-label";
import { watchRequests } from "./load-failures";
import { startPageSpeed, type PageSpeedRow } from "./page-speed";
import type { RequestTimes } from "./request-times";
import { PHONE_QUERY } from "./use-is-desktop";

// Addresses that only redirect count too: the opening goes on under the page they land on.
const REDIRECTS = ["/", "/accounts"];

// Signed-in pages only. Anything else (sign-in, password, guest links) answers null and is not measured.
function findPagePattern(path: string): string | null {
  if (/^\/tickets\/[^/]+$/.test(path)) return "/tickets/:code";
  return Object.hasOwn(PAGE_NAMES, path) || REDIRECTS.includes(path) ? path : null;
}

// A raw fetch: api() would count it, send a signed-out tab to the sign-in page and show an error.
function sendRows(rows: PageSpeedRow[], _isLeaving: boolean, requests: RequestTimes | null): void {
  void fetch("/api/v1/dev/page-speed", {
    method: "POST",
    credentials: "same-origin",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rows, requests }),
  }).catch(() => {});
}

export function startHubPageSpeed(): void {
  const meter = startPageSpeed({ send: sendRows, isPhone: () => window.matchMedia(PHONE_QUERY).matches, pageOf: findPagePattern });
  watchRequests(meter.requestStarted);
}
