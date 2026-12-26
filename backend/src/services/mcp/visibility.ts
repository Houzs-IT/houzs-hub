// A tool is listed only when the person holds the permission its endpoints check; a hidden tool called directly answers "no access".
import { catalogEntry, holdsNeeds, mayAct, WRITE_CATALOG, type WriteSwitches } from "./write-catalog.ts";

type UnknownRecord = Record<string, unknown>;

// ANY ONE of the groups, a group = ALL of its permissions. null = everyone (the tool's parts say "no access" on their own).
export const TOOL_NEEDS: Record<string, string[][] | null> = {
  ticket_summary: [["it"]],
  tickets_today: [["it"]],
  open_tickets: [["it"]],
  my_tickets: [["it"]],
  // Each list is read through its own page's route, which checks that page's permission.
  export_excel: [["it"], ["billing_view"], ["billing_edit"], ["accounts_view"], ["accounts_edit"]],
  search: [["it"]],
  fetch: [["it"]],
  get_document: [["it"]],
  get_file: [["it"]],
  get_invoice_pdf: [["billing_view"], ["billing_edit"]],
  // The route lets only the people in the meeting open its files.
  get_meeting_file: null,
  tickets_overdue: [["it"]],
  ticket_digest: [["it"]],
  billing_summary: [["billing_view"], ["billing_edit"]],
  health_summary: [["health_view"], ["health_edit"]],
  data_gaps: [["it"], ["billing_view"], ["billing_edit"], ["accounts_view"], ["accounts_edit"]],
  daily_brief: null,
  meetings_today: null,
  my_ai_approvals: null,
  free_rooms: null,
  whoami: null,
  list_modules: null,
  list_endpoints: null,
  erp_get: null,
  // Any record permission lists it; GET /api/v1/dev/audit then checks the record kind's own page permission.
  audit_trail: [["it"], ["users"], ["roles"], ["billing_view"], ["billing_edit"], ["accounts_view"], ["accounts_edit"], ["health_view"], ["health_edit"], ["meeting_rooms"]],
  // Process help holds no hub data, so it is open to everyone; each answer follows the person's own permissions.
  how_to: null,
  module_overview: null,
  glossary: null,
  explain_error: null,
  onboarding: null,
  explain_screen: null,
  where_is: null,
  show_me: null,
  // What a number means holds no hub data, and anyone may say an answer was wrong.
  metric_definition: null,
  report_wrong_answer: null,
  // The answer itself filters by permission and switches.
  list_write_actions: null,
};

const LABEL: Record<string, string> = {
  it: "IT tickets",
  health_view: "See system health",
  health_edit: "Edit system health",
  billing_view: "See system billing",
  billing_edit: "Edit system billing",
  accounts_view: "See account ownership",
  accounts_edit: "Edit account ownership",
};

export function needLabel(name: string): string {
  const toolNeeds = TOOL_NEEDS[name];
  if (!toolNeeds) return "this";
  return toolNeeds.map((permissionGroup) => permissionGroup.map((p) => LABEL[p] ?? p).join(" + ")).join(" or ");
}

export type Switches = WriteSwitches;

const GENERIC_WRITE_TOOLS = new Set(["propose_change", "confirm_action", "cancel_action"]);

// A propose_… wrapper: main switch + its module's switch (+ the high switch) + the route's permission.
// propose_change / confirm_action / cancel_action: listed while any one action passes that test.
export function toolAllowed(name: string, perms: readonly string[], switches: Switches, wrapperEntry: Record<string, string>): boolean {
  if (Object.hasOwn(wrapperEntry, name)) {
    const entry = catalogEntry(wrapperEntry[name]);
    return entry !== undefined && mayAct(entry, perms, switches);
  }
  if (GENERIC_WRITE_TOOLS.has(name)) return WRITE_CATALOG.some((entry) => mayAct(entry, perms, switches));
  return holdsNeeds(perms, TOOL_NEEDS[name]);
}


export const ROLE_PROMPTS = [
  {
    name: "it_morning_triage",
    title: "IT morning triage",
    description: "Start the IT day: what came in and was resolved, what is overdue past SLA, urgent tickets nobody has, and what to pick up first.",
    arguments: [{ name: "system", description: "System code, e.g. HC (default: all systems)", required: false }],
  },
  {
    name: "my_tickets_review",
    title: "My tickets",
    description: "Your open tickets, most urgent first: what is waiting on you, what is waiting on the reporter, and what has sat too long.",
    arguments: [],
  },
  {
    name: "it_manager_weekly",
    title: "IT manager weekly",
    description: "The week at the IT desk: tickets in vs resolved against last week, by system and person, SLA breaches, what the tickets were about, and records missing data.",
    arguments: [],
  },
];

export const PROMPT_TOOLS: Record<string, string[]> = {
  it_morning_triage: ["tickets_today", "tickets_overdue", "daily_brief"],
  my_tickets_review: ["my_tickets", "daily_brief"],
  it_manager_weekly: ["ticket_summary", "tickets_overdue", "ticket_digest", "data_gaps"],
  "daily-brief": ["daily_brief"],
  ticket_desk_today: ["ticket_summary"],
  systems_health_now: ["health_summary"],
  find_ticket: ["search", "fetch"],
  how_do_i: ["how_to"],
  explain_this_error: ["explain_error"],
  my_first_week: ["onboarding"],
};

export function rolePromptText(name: string, args: UnknownRecord): string | null {
  const systemCode = String(args.system ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  switch (name) {
    case "it_morning_triage":
      return `Morning triage for the IT desk${systemCode ? ` (system ${systemCode})` : ""}. Use tickets_today${systemCode ? ` {system: "${systemCode}"}` : ""}, then tickets_overdue${systemCode ? ` {system: "${systemCode}"}` : ""}. Tell me in short: what came in and was resolved since yesterday by system; every ticket past its SLA (code, how late, who has it); every urgent ticket nobody is assigned to; then suggest who should pick up what first. Give ticket codes with their links. Do not change anything unless I ask; if I ask you to assign or close a ticket, use propose_ticket_update and show me the summary first.`;
    case "my_tickets_review":
      return "Review my tickets. Use my_tickets. Start with high priority and anything open more than 7 days, then what is waiting on the reporter. One line per ticket: code (with link), title, status, how long open. End with the one thing I should do first. If I ask you to comment, reassign or close one, use propose_ticket_comment / propose_ticket_update and show me the summary first.";
    case "it_manager_weekly":
      return 'IT manager weekly review. Use ticket_summary {period: "week"}, tickets_overdue, ticket_digest {period: "week"} and data_gaps. Report: tickets in vs resolved this week against last week, by system and by person; median time to resolve; every SLA breach still open; the main themes of what was reported (from the digest), by system; and records missing an assignee or module. Keep it to one screen, with ticket codes as links.';
    default:
      return null;
  }
}


export const STRUCTURED_TOOLS = new Set([
  "ticket_summary",
  "tickets_today",
  "daily_brief",
  "open_tickets",
  "my_tickets",
  "meetings_today",
  "my_ai_approvals",
  "free_rooms",
  "health_summary",
  "billing_summary",
  "tickets_overdue",
  "ticket_digest",
  "data_gaps",
]);
export const QUICK_OUTPUT_SCHEMA = { type: "object", additionalProperties: true } as const;


export const TOOL_PAGE: Record<string, string> = {
  ticket_summary: "/reports",
  tickets_today: "/tickets",
  daily_brief: "/queue",
  open_tickets: "/tickets",
  my_tickets: "/queue",
  meetings_today: "/meetings",
  my_ai_approvals: "/ai-connector",
  free_rooms: "/meetings",
  health_summary: "/health",
  billing_summary: "/billing",
  tickets_overdue: "/reports",
  ticket_digest: "/tickets",
  data_gaps: "/tickets",
};

const CODE_RE = /^[A-Za-z0-9]{1,12}-[A-Za-z0-9-]{1,20}$/;

export function withHubLinks(name: string, value: unknown, origin: string): UnknownRecord {
  const walk = (node: unknown, depth: number): unknown => {
    if (depth > 12) return node;
    if (Array.isArray(node)) return node.map((y) => walk(y, depth + 1));
    if (node && typeof node === "object") {
      const copy: UnknownRecord = {};
      for (const [key, fieldValue] of Object.entries(node as UnknownRecord)) copy[key] = walk(fieldValue, depth + 1);
      if (typeof copy.code === "string" && CODE_RE.test(copy.code) && copy.url === undefined && copy.link === undefined) copy.url = `${origin}/tickets/${encodeURIComponent(copy.code)}`;
      return copy;
    }
    return node;
  };
  const base = value && typeof value === "object" && !Array.isArray(value) ? (walk(value, 0) as UnknownRecord) : { value: walk(value, 0) };
  return TOOL_PAGE[name] ? { ...base, hubLink: `${origin}${TOOL_PAGE[name]}` } : base;
}


export const CACHE_TTL_MS = 60_000;
export const CACHEABLE_TOOLS = new Set(["ticket_summary", "tickets_today", "tickets_overdue", "ticket_digest", "data_gaps", "daily_brief"]);

const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value as UnknownRecord).sort().map((k) => `${JSON.stringify(k)}:${stable((value as UnknownRecord)[k])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
};

export class AnswerCache<T> {
  private entries = new Map<string, { value: T; exp: number }>();
  private ttl: number;
  private max: number;
  // No parameter properties: node's type stripping (the tests) does not support them.
  constructor(ttl = CACHE_TTL_MS, max = 300) {
    this.ttl = ttl;
    this.max = max;
  }
  static key(userId: number, perms: readonly string[], tool: string, args: unknown): string {
    return `${userId}|${[...perms].sort().join(",")}|${tool}|${stable(args)}`;
  }
  get(cacheKey: string, now = Date.now()): T | null {
    const entry = this.entries.get(cacheKey);
    if (!entry) return null;
    if (entry.exp <= now) {
      this.entries.delete(cacheKey);
      return null;
    }
    return entry.value;
  }
  set(cacheKey: string, value: T, now = Date.now()): void {
    if (this.entries.size >= this.max) {
      for (const [key, entry] of this.entries) if (entry.exp <= now) this.entries.delete(key);
      if (this.entries.size >= this.max) this.entries.delete(this.entries.keys().next().value as string);
    }
    this.entries.set(cacheKey, { value, exp: now + this.ttl });
  }
  dropUser(userId: number): void {
    for (const k of this.entries.keys()) if (k.startsWith(`${userId}|`)) this.entries.delete(k);
  }
}
