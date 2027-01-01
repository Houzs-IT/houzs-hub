// No value imports from other backend modules: node --test loads this file as is.

// "open" = every signed-in hub user. `any`: one is enough (need(...) is an any-of check); `all`: every one is needed.
export type HowtoGate = { kind: "open" } | { kind: "perm"; any?: string[]; all?: string[] };

export type HowtoField = { label: string; required: boolean; format: string; validation: string; example: string };

// `do` quotes UI labels in double quotes; every quoted string in do / check / then must exist in frontend/src.
export type HowtoStep = { do: string; page?: string; highlight?: string; check?: string; then?: string; role?: string };

export type HowtoGuide = {
  id: string;
  kind: "task" | "flow";
  title: string;
  module: string;
  keywords: string[];
  purpose: string;
  prerequisites: string[];
  who: string;
  permission: string;
  need?: HowtoGate;
  page: string;
  sidebar: string;
  fields: HowtoField[];
  steps: HowtoStep[];
  checkBefore: string[];
  result: string[];
  warnings: string[];
  undo: string;
  approvals: string[];
  deadlines: string[];
  commonMistakes: { mistake: string; fix: string }[];
  workedExample: string;
  related: string[];
  nextStep: string | null;
  contact: string;
};

export type HowtoUser = { perms: readonly string[] };

export const gatePasses = (gate: HowtoGate, user: HowtoUser): boolean => {
  if (gate.kind === "open") return true;
  const anyOk = !gate.any || gate.any.some((p) => user.perms.includes(p));
  const allOk = !gate.all || gate.all.every((p) => user.perms.includes(p));
  return anyOk && allOk;
};

const IT: HowtoGate = { kind: "perm", any: ["it"] };

// Mirrors the portal: Layout.tsx IT_PATH and can(...) plus each route's need(...). /meetings, /ai-connector and /account are open to every signed-in user.
export const PAGE_GATES: Record<string, HowtoGate> = {
  "/tickets": IT,
  "/tickets/:code": IT,
  "/board": IT,
  "/queue": IT,
  "/reports": IT,
  "/notifications": { kind: "perm", all: ["it", "notifications"] },
  "/users": { kind: "perm", any: ["users", "roles"] },
  "/roles": { kind: "perm", any: ["roles"] },
  "/integrations": { kind: "perm", any: ["integrations"] },
  "/health": { kind: "perm", any: ["health_view", "health_edit"] },
  "/maintenance": { kind: "perm", any: ["health_view", "health_edit"] },
  "/maintenance/emergency": { kind: "open" },
  // BillingPage.tsx: the Account ownership tab needs accounts_*, every other tab billing_*.
  "/billing": { kind: "perm", any: ["billing_view", "billing_edit", "accounts_view", "accounts_edit"] },
  "/group-report": { kind: "perm", any: ["roles"] },
  // Open page; GET /api/v1/dev/audit checks each record's own permission.
  "/audit": { kind: "open" },
  "/meetings": { kind: "open" },
  "/ai-connector": { kind: "open" },
  "/account": { kind: "open" },
  "/login": { kind: "open" },
};

const segMatch = (route: string, path: string): boolean => {
  const routeSegments = route.split("/");
  const pathSegments = path.split("/");
  return routeSegments.length === pathSegments.length && routeSegments.every((s, i) => s.startsWith(":") || s === pathSegments[i]);
};

// A billing tab gets its own rule; an unknown page is closed.
export function gateForPage(page: string): HowtoGate {
  const [path, query = ""] = page.split("?");
  if (path === "/billing") {
    const tab = new URLSearchParams(query).get("tab");
    if (tab === "accounts") return { kind: "perm", any: ["accounts_view", "accounts_edit"] };
    if (tab) return { kind: "perm", any: ["billing_view", "billing_edit"] };
  }
  if (Object.prototype.hasOwnProperty.call(PAGE_GATES, path)) return PAGE_GATES[path];
  const hit = Object.keys(PAGE_GATES).find((r) => segMatch(r, path));
  return hit ? PAGE_GATES[hit] : { kind: "perm", all: ["__none__"] };
}

export const canOpenPage = (page: string, user: HowtoUser): boolean => gatePasses(gateForPage(page), user);

export const NO_PERMISSION_NOTE = "You don't have permission for this in the hub - ask your IT admin (someone with Manage roles).";

export function hubLink(origin: string, page: string, highlight: string | null | undefined): string | null {
  if (page.includes(":")) return null;
  if (!highlight) return `${origin}${page}`;
  const sep = page.includes("?") ? "&" : "?";
  return `${origin}${page}${sep}highlight=${encodeURIComponent(highlight)}`;
}

export type ModuleOverview = {
  id: string;
  name: string;
  sidebar: string;
  keywords: string[];
  purpose: string;
  keyPages: { path: string; label: string; what: string }[];
  users: string;
  connects: string[];
};

export type GlossaryTerm = { term: string; aliases: string[]; keywords: string[]; definition: string; seeAlso: string[]; page: string | null };

export type OnboardingPath = {
  role: string;
  title: string;
  keywords: string[];
  days: { day: string; goals: string[]; guides: string[]; pages: string[] }[];
  contact: string;
};

// Each `match` is a substring of the backend's own message.
export type ErrorEntry = { id: string; match: string[]; module: string; meaning: string; cause: string; fix: string; source: string };
