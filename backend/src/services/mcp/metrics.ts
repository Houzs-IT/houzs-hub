// What each number in a quick answer means, in one list. Every rule below is the one the code in quick.ts, daily-tools.ts,
// period-tools.ts, billing-summary.ts and report.ts counts by; mcp-number-meaning.test.mjs fails when they part.
import { NO_GUIDE_NOTE, redactQuestion } from "./howto/index.ts";
import type { UnknownRecord } from "./coerce.ts";

export type Metric = {
  id: string;
  label: string;
  meaning: string;
  howCounted: string;
  readFrom: string;
  page: string;
  lookedAfterBy: string;
  tools: string[];
  otherNames: string[];
};

const LIVE = "Live: read from the hub at the moment of asking.";
const REPORTS = { readFrom: "Tickets", page: "/reports", lookedAfterBy: "IT desk" };
const HEALTH = { readFrom: "System health checks", page: "/health", lookedAfterBy: "IT desk" };
const BILLING = { readFrom: "System billing", page: "/billing", lookedAfterBy: "IT, with Finance for the card statements" };

export const METRICS: readonly Metric[] = [
  { id: "it.tickets.open", label: "Open tickets", meaning: "Tickets IT has not finished yet.", howCounted: "Tickets whose status is Open, In Progress, On Hold, Testing or Waiting Reporter. Resolved, closed and rejected ones are left out.", ...REPORTS, tools: ["ticket_summary", "tickets_today", "open_tickets", "tickets_overdue"], otherNames: ["active", "outstanding", "not done", "backlog"] },
  { id: "it.tickets.raised", label: "Tickets raised", meaning: "New tickets that came in during the days asked about.", howCounted: "Tickets by the day they were submitted, Malaysia time, first and last day included.", ...REPORTS, tools: ["ticket_summary", "tickets_today", "ticket_digest"], otherNames: ["new", "opened", "submitted", "came in"] },
  { id: "it.tickets.resolved", label: "Tickets resolved", meaning: "Tickets IT finished during the days asked about.", howCounted: "Tickets now Done or Closed, by the day they were done, Malaysia time. Rejected ones do not count. By person = who held the ticket when it was done.", ...REPORTS, tools: ["ticket_summary", "tickets_today"], otherNames: ["done", "closed", "finished", "solved"] },
  { id: "it.tickets.hours_to_resolve", label: "Median hours to resolve", meaning: "How long a usual ticket takes, from raised to done.", howCounted: "The middle value of the hours from submitted to done, over the tickets done in those days. Half were faster, half slower. Every hour counts, nights and weekends too. Tickets imported from the old sheet are left out.", ...REPORTS, tools: ["ticket_summary"], otherNames: ["how long", "time taken", "speed", "resolution time"] },
  { id: "it.tickets.it_hours_to_resolve", label: "Median IT hours to resolve", meaning: "How long a usual ticket spends with IT, without the time IT waited for the reporter.", howCounted: "As the median hours to resolve, minus the hours each ticket sat in Waiting Reporter.", ...REPORTS, tools: ["ticket_summary"], otherNames: ["it time", "without waiting", "working time"] },
  { id: "it.tickets.overdue", label: "Overdue tickets (past SLA)", meaning: "Open tickets that have taken longer than IT's target.", howCounted: "Hours since submitted, minus hours in Waiting Reporter, over the target: high 24 hours, medium 3 days, low 7 days. Tickets imported from the old sheet never count. Tickets have no due date of their own.", ...REPORTS, tools: ["tickets_overdue", "tickets_today"], otherNames: ["late", "sla", "breach", "past target"] },
  { id: "it.tickets.urgent", label: "Urgent tickets", meaning: "Open tickets marked high priority.", howCounted: "Open tickets with priority High. The tickets_overdue answer counts only those nobody is assigned to.", ...REPORTS, tools: ["ticket_summary", "tickets_today", "tickets_overdue"], otherNames: ["high priority"] },
  { id: "it.tickets.open_too_long", label: "Open longer than N days", meaning: "Open tickets by age only. This is not the same as overdue.", howCounted: "Whole days since the ticket was submitted. Time waiting on the reporter is not taken off. tickets_today lists those over 3 days unless another number is given.", ...REPORTS, tools: ["tickets_today", "open_tickets"], otherNames: ["age", "old", "days open"] },
  { id: "it.tickets.mine", label: "My tickets", meaning: "Open tickets assigned to the person asking.", howCounted: "Open tickets whose assignee is this person's hub account.", ...REPORTS, page: "/queue", tools: ["my_tickets", "daily_brief", "ticket_summary"], otherNames: ["assigned to me"] },
  { id: "it.health.down", label: "Systems down", meaning: "Systems that did not answer the hub's latest check.", howCounted: "Active addresses on the System health page whose newest check failed. Down since = the first failed check of the current run of failures.", ...HEALTH, tools: ["health_summary"], otherNames: ["offline", "not working"] },
  { id: "it.health.slow", label: "Systems slow", meaning: "Systems that answered, but slowly.", howCounted: "The newest check passed and took more than 2 seconds.", ...HEALTH, tools: ["health_summary"], otherNames: ["response time", "loading"] },
  { id: "it.health.database_stuck", label: "Database connection stuck", meaning: "The system's page may open, but its database leaves questions unanswered, so its screens fail now and then.", howCounted: "The hub asks each system's database 10 questions every 5 minutes. Stuck = 2 or more of the last two rounds together got no answer within 5 seconds.", ...HEALTH, tools: ["health_summary"], otherNames: ["database hanging", "connection stuck"] },
  { id: "it.health.uptime_24h", label: "Uptime in the last 24 hours", meaning: "How often the system answered in the last day.", howCounted: "Checks that passed out of all checks of that address in the last 24 hours, as a percentage. A short break between two checks is not seen.", ...HEALTH, tools: ["health_summary"], otherNames: ["availability"] },
  { id: "it.billing.paid", label: "Paid on the cards (RM)", meaning: "What the company cards were really charged for systems in a month.", howCounted: "Card statement lines dated in that month, in ringgit. A charge shared by systems is split by its set shares. With no statement for the month the answer is not known, which is not zero.", ...BILLING, tools: ["billing_summary"], otherNames: ["cost", "spend", "spent"] },
  { id: "it.billing.billed", label: "Billed by vendors", meaning: "What the vendors' invoices say for a month.", howCounted: "Invoices dated in that month, each currency on its own. Never added to what was paid: an invoice and its card payment are the same money.", ...BILLING, tools: ["billing_summary"], otherNames: ["invoice", "invoices", "bill"] },
  { id: "it.billing.fixed_plans", label: "Fixed plans per month", meaning: "What the subscriptions cost in a usual month.", howCounted: "The set price of each monthly plan, plus a twelfth of each yearly plan. Cancelled plans and pay-per-use are left out. Each currency on its own.", ...BILLING, tools: ["billing_summary"], otherNames: ["subscription", "subscriptions", "monthly plan"] },
  { id: "it.billing.not_matched", label: "Card lines matched to nothing", meaning: "Money on the cards that no known charge explains yet.", howCounted: "Card statement lines of the month that are not linked to a charge on the System billing page.", ...BILLING, tools: ["billing_summary"], otherNames: ["unmatched", "unknown charge"] },
  { id: "it.meetings.free_rooms", label: "Free meeting rooms", meaning: "Rooms a person could book on that day or at that time.", howCounted: "Open rooms with time left inside their opening hours, after bookings, the gap a room keeps between bookings, closed days and how far ahead it may be booked.", readFrom: "Meeting rooms and bookings", page: "/meetings", lookedAfterBy: "Whoever manages the meeting rooms", tools: ["free_rooms"], otherNames: ["available rooms"] },
  { id: "it.data.missing", label: "Records missing something", meaning: "Tickets, charges and accounts with a blank that should be filled.", howCounted: "Open tickets with no assignee or module; live charges with no amount, card, system, account or check date, or not confirmed; accounts with no main owner, IT access or bills-to. One record can be counted in more than one list.", readFrom: "Tickets, System billing and Account ownership", page: "/tickets", lookedAfterBy: "IT desk", tools: ["data_gaps"], otherNames: ["gaps", "blank", "incomplete"] },
];

const byId = new Map(METRICS.map((metric) => [metric.id, metric]));
export const findMetric = (id: unknown): Metric | null => byId.get(typeof id === "string" ? id.trim() : "") ?? null;

const SMALL_WORDS = new Set("a an the of in on at to for is are was were be by do does did how what which who when why many much number figure count counted mean means our we us you this that it and or with from total worked work out calculated calculate defined definition please show tell me".split(" "));
const wordsOf = (words: string): string[] => [...new Set(words.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word && !SMALL_WORDS.has(word)).map((word) => (word.length > 3 ? word.replace(/s$/, "") : word)))];

// A word few numbers use ("overdue") says more than one many use ("ticket").
export function matchMetrics(question: string): Metric[] {
  const asked = wordsOf(question);
  if (!asked.length) return [];
  const known = METRICS.map((metric) => new Set(wordsOf(`${metric.label} ${metric.otherNames.join(" ")}`)));
  const weigh = (word: string) => 1 / Math.max(1, known.filter((words) => words.has(word)).length);
  return METRICS.map((metric, index) => {
    const hits = asked.filter((word) => known[index].has(word));
    return { metric, share: hits.length / asked.length, score: hits.reduce((sum, word) => sum + weigh(word), 0) };
  })
    .filter((match) => match.share >= 0.5)
    .sort((left, right) => right.score - left.score)
    .map((match) => match.metric);
}

export const METRIC_DEFINITION_TOOL = {
  name: "metric_definition",
  title: "What a number means",
  description:
    "What a number in the quick answers means: the meaning in plain words, how it is counted, where it is read from, how fresh it is and who looks after it. Use when the person asks how a number is worked out, or when two numbers seem to disagree. No arguments = the list; id = one number; question = which number answers it. A number not in the list is not defined: say so and do not work one out.",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "A number's id from the list, e.g. it.tickets.overdue" },
      question: { type: "string", description: "The person's question, to find the number that answers it" },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

const NOT_DEFINED = "is not defined in the IT Hub. Say so to the person; do not work it out from other numbers.";

export function describeMetric(args: UnknownRecord): { body: UnknownRecord; note: string; target: string } {
  const view = (metric: Metric) => ({ ...metric, freshness: LIVE });
  const known = METRICS.map(({ id, label }) => ({ id, label }));
  const id = typeof args.id === "string" ? args.id.trim().slice(0, 60) : "";
  const question = typeof args.question === "string" ? args.question.trim().slice(0, 300) : "";
  if (id) {
    const metric = findMetric(id);
    if (metric) return { body: { matched: true, metric: view(metric) }, note: "", target: `metric:${id}` };
    return { body: { matched: false, answer: `"${id}" ${NOT_DEFINED}`, known }, note: NO_GUIDE_NOTE, target: `metric:${redactQuestion(id)}` };
  }
  if (!question) return { body: { count: METRICS.length, numbers: known, how: "Pass id for one number's meaning, how it is counted, where it is read from and who looks after it." }, note: "", target: "metric:list" };
  const matches = matchMetrics(question);
  if (matches.length) return { body: { matched: true, metrics: matches.slice(0, 4).map(view) }, note: "", target: `metric?${redactQuestion(question)}` };
  return { body: { matched: false, answer: `That number ${NOT_DEFINED}`, known }, note: NO_GUIDE_NOTE, target: redactQuestion(question) };
}
