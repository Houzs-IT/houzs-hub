// Every tool call re-enters the app as a GET with the person's own identity, so each route's permission check decides.

export const MCP_BLOCKED_PREFIXES = [
  "/api/v1/auth",
  "/api/v1/sys",
  "/api/v1/public",
  "/api/v1/ai-connector",
  "/api/v1/dev/live",
  "/api/v1/dev/maintenance",
  "/api/v1/dev/attachments",
  "/api/mcp",
];

export type PathDecision = { ok: true; path: string } | { ok: false; reason: string };

// The path the router will see: new Request / new URL drop "." segments and fold "..", so "/api/v1/./sys" lands on "/api/v1/sys".
// A path that changes under that normalisation is refused outright, so the blocklist always judges the route that answers.
export function normalisesTo(endpointPath: string): string | null {
  try {
    return new URL(endpointPath, "http://x").pathname;
  } catch {
    return null;
  }
}

export const isBlockedPath = (endpointPath: string): boolean => {
  const lower = endpointPath.toLowerCase();
  return MCP_BLOCKED_PREFIXES.some((blockedPrefix) => lower === blockedPrefix || lower.startsWith(blockedPrefix + "/"));
};

// Refused anywhere in a path: "..", "//", "%", "\\", ";" (matrix params), whitespace and control characters.
const BAD_PATH = /\.\.|\/\/|%|\\|;|[\s\x00-\x1f\x7f]/;
// A "." or ".." segment: "/./", "/../", or one at the end ("/.").
const DOT_SEGMENT = /(^|\/)\.{1,2}(\/|$)/;

export function classifyPath(raw: string): PathDecision {
  const endpointPath = raw.trim().split("?")[0].split("#")[0];
  if (!endpointPath.startsWith("/api/v1/")) return { ok: false, reason: "Paths start with /api/v1/ - use list_modules / list_endpoints to find one." };
  // Any "%" is refused, not only %2e / %2f: the route decodes the path, so an encoded byte could name another route.
  if (endpointPath.length > 300 || BAD_PATH.test(endpointPath) || DOT_SEGMENT.test(endpointPath)) return { ok: false, reason: "Invalid path." };
  if (normalisesTo(endpointPath) !== endpointPath) return { ok: false, reason: "Invalid path." };
  if (isBlockedPath(endpointPath)) {
    return { ok: false, reason: "That part of the hub is not available through the AI connector (sign-in, system keys, files, the maintenance switch and live streams are never shared)." };
  }
  return { ok: true, path: endpointPath.replace(/\/+$/, "") || endpointPath };
}

export const SECRET_KEY = /(password|passwd|secret|token|api_?key|pin_hash|pin_code|totp|otp_|session_pass|private_key|signing_key|r2_key|webhook)/i;

export function redactSecrets(input: unknown): { value: unknown; removed: Set<string> } {
  const removed = new Set<string>();
  const walk = (node: unknown, depth: number): unknown => {
    if (depth > 40) return null;
    if (Array.isArray(node)) return node.map((y) => walk(y, depth + 1));
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [fieldName, fieldValue] of Object.entries(node as Record<string, unknown>)) {
        if (SECRET_KEY.test(fieldName)) {
          removed.add(fieldName);
          continue;
        }
        out[fieldName] = walk(fieldValue, depth + 1);
      }
      return out;
    }
    return node;
  };
  return { value: walk(input, 0), removed };
}

// Money / people field names: the leak check reports where these reach a staff account.
export const SENSITIVE_KEY = /(cost|salary|wage|payroll|margin|profit|commission|ic_?no|nric|bank_?acc|basic_pay|allowance|epf|socso)/i;

export type RouteInfo = { method: string; path: string };

export function readablePaths(routes: RouteInfo[], prefix: string | null): string[] {
  const set = new Set<string>();
  for (const route of routes) {
    if (route.method !== "GET") continue;
    if (!route.path.startsWith("/api/v1/") || route.path.includes("*")) continue;
    if (prefix && !(route.path === prefix || route.path.startsWith(prefix + "/"))) continue;
    if (!classifyPath(route.path.replace(/:[^/]+/g, "x")).ok) continue;
    set.add(route.path);
  }
  return [...set].sort();
}

export function moduleCatalog(routes: RouteInfo[]): { prefix: string; endpoints: number }[] {
  const counts = new Map<string, number>();
  for (const endpointPath of readablePaths(routes, null)) {
    const seg = endpointPath.split("/").filter(Boolean); // ["api", "v1", "dev", "tickets", ...]
    const prefix = seg[3] && !seg[3].startsWith(":") ? `/api/v1/${seg[2]}/${seg[3]}` : `/api/v1/${seg[2]}`;
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  return [...counts.entries()].map(([prefix, endpoints]) => ({ prefix, endpoints })).sort((a, b) => a.prefix.localeCompare(b.prefix));
}

export function leakCheckPaths(routes: RouteInfo[]): string[] {
  return readablePaths(routes, null).filter((endpointPath) => !endpointPath.includes(":"));
}

export function jsonKeys(jsonValue: unknown, out: Set<string> = new Set(), depth = 0): Set<string> {
  if (depth > 12 || out.size > 2000) return out;
  if (Array.isArray(jsonValue)) {
    for (const element of jsonValue.slice(0, 20)) jsonKeys(element, out, depth + 1);
  } else if (jsonValue && typeof jsonValue === "object") {
    for (const [key, child] of Object.entries(jsonValue as Record<string, unknown>)) {
      out.add(key);
      jsonKeys(child, out, depth + 1);
    }
  }
  return out;
}
