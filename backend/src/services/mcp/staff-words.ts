// The one place the AI connector turns codes into the words the hub's screens use: action names, field labels, status and
// choice codes, money and dates. Cards, refusals and results take their words from here.
// Imports nothing but card-text.ts, so write-catalog.ts can use it wherever it is loaded.

const ACTION_NAMES: Readonly<Record<string, string>> = {
  tickets_create: "Log a new ticket",
  tickets_pickup: "Pick up ticket",
  tickets_update: "Change ticket",
  tickets_reorder: "Change the order of tickets on the Board",
  tickets_comment_add: "Comment on ticket",
  tickets_comment_edit: "Change my comment on ticket",
  notifications_read: "Mark ticket notifications as read",
  account_update: "Change my display name",
  users_update: "Change the display name of user",
  health_check_now: "Check all systems now",
  health_target_create: "Add a system to check",
  health_target_update: "Change checked system",
  accounts_create: "Add an account to the ownership list",
  accounts_update: "Change account",
  billing_line_create: "Add a card statement line",
  billing_lines_bulk: "Add card statement lines",
  billing_line_update: "Change statement line",
  billing_charge_create: "Add a recurring charge",
  billing_charge_update: "Change charge",
  billing_card_create: "Add a payment card",
  billing_card_update: "Change payment card",
  billing_usage_refresh: "Read the AI cost report again",
  billing_workspace_update: "Change which system a workspace is billed to",
  billing_invoice_create: "Record an invoice",
  billing_invoice_update: "Change invoice",
  billing_ref_update: "Change project ID",
  meetings_create: "Book a meeting",
  meetings_update: "Change meeting",
  meetings_cancel: "Cancel meeting",
  meetings_start_end: "Start or end meeting",
  meetings_meet_link: "Create a Google Meet link",
  meetings_notifications_read: "Mark meeting notifications as read",
  meetings_link_create: "Make a guest booking link",
  meetings_link_update: "Change guest booking link",
  rooms_create: "Add a meeting room",
  rooms_update: "Change meeting room",
};

export const hasActionName = (actionId: string): boolean => actionId in ACTION_NAMES;
export const nameAction = (actionId: string): string => ACTION_NAMES[actionId] ?? "This change";

const RECORD_NAMES: Readonly<Record<string, string>> = {
  ticket: "ticket",
  notification: "notification",
  user: "user",
  health_target: "checked system",
  account: "account",
  statement_line: "statement line",
  charge: "charge",
  card: "payment card",
  usage: "cost report",
  workspace: "workspace",
  invoice: "invoice",
  project_ref: "project ID",
  meeting: "meeting",
  meeting_notification: "meeting notification",
  meeting_link: "guest booking link",
  meeting_room: "meeting room",
};
export const nameRecordType = (entity: string): string => RECORD_NAMES[entity] ?? "record";

const FIELD_LABELS: Readonly<Record<string, string>> = {
  accountId: "Account",
  act: "Start or end",
  active: "Switched on",
  address: "Address",
  advanceDays: "Can book ahead (days)",
  advance_days: "Can book ahead (days)",
  amount: "Amount",
  amountMyr: "Amount charged",
  assigneeId: "Assignee",
  assignee_id: "Assignee",
  attendees: "People",
  audience: "Who can book",
  billTo: "Bill to",
  billed: "Billed",
  billsTo: "Bills to",
  body: "Comment",
  bufferMin: "Gap between meetings (minutes)",
  buffer_min: "Gap between meetings (minutes)",
  card: "Card",
  ch: "Sent by",
  chargeId: "Charge",
  checkUrl: "Address checked",
  checkedByHand: "Checked by hand",
  checkedOn: "Last checked",
  closures: "Closed dates",
  codes: "Ticket order",
  color: "Colour",
  companies: "Companies",
  company: "Company",
  control: "Control",
  createdIn: "Made in",
  currency: "Currency",
  days: "Open days",
  dbCheckUrl: "Database check address",
  description: "Description",
  end: "End",
  equipment: "Equipment",
  floor: "Floor",
  from: "From",
  holder: "Card holder",
  hosts: "Hosts",
  id: "Notification number",
  inUse: "In use",
  invoiceDate: "Invoice date",
  invoiceNo: "Invoice number",
  itAccess: "IT access",
  keyName: "Key or setting name",
  kind: "Type",
  last4: "Last 4 digits",
  length: "Length (minutes)",
  lines: "Lines",
  location: "Location",
  mainOwner: "Main owner",
  maxHours: "Longest booking (hours)",
  max_hours: "Longest booking (hours)",
  min: "Minutes before",
  module: "Module",
  name: "Name",
  nextStep: "Next step",
  nickname: "Nickname",
  notes: "Notes",
  openFrom: "Opens at",
  openTo: "Closes at",
  open_days: "Open days",
  open_from: "Opens at",
  open_to: "Closes at",
  pageUrl: "Its health page",
  percent: "Share",
  periodFrom: "Period from",
  periodTo: "Period to",
  plan: "Plan",
  priority: "Priority",
  projectRef: "Project or API ID",
  reason: "Reason",
  registerId: "Sheet ID",
  registerIds: "Sheet IDs",
  reminders: "Reminders",
  repeat: "Repeats",
  repeatUntil: "Repeats until",
  reporter_name: "Reporter",
  roomId: "Room",
  rooms: "Rooms",
  scope: "Which meetings",
  seats: "Seats",
  serviceType: "Service type",
  sort: "Order",
  splitByUsage: "Split by usage",
  splits: "Split between systems",
  start: "Start",
  statementDay: "Statement day",
  statementLineId: "Statement line",
  status: "Status",
  system: "System name",
  systemCode: "System",
  system_code: "System",
  title: "Title",
  to: "To",
  total: "Total",
  txnDate: "Date on statement",
  type: "Type",
  usedFor: "What it is used for",
  vendor: "Vendor",
  videoType: "Video",
  videoUrl: "Video link",
  visibility: "Who can see it",
  workspaceId: "Workspace",
};

// A field nobody has named yet is at least written as words.
export const labelField = (field: string): string =>
  FIELD_LABELS[field] ?? field.replace(/_/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (first) => first.toUpperCase()).replace(/(?<= )[A-Z]/g, (letter) => letter.toLowerCase());

export const listFieldLabels = (fields: readonly string[]): string => fields.map(labelField).join(", ");

const TICKET_STATUS = { open: "Open", in_progress: "On Going", on_hold: "On Hold", testing: "Testing", waiting_reporter: "Waiting Reporter", resolved: "Done", closed: "Closed", rejected: "Rejected" };
const LEVEL = { high: "High", medium: "Medium", low: "Low" };
const CHARGE_STATUS = { confirmed: "Confirmed", to_confirm: "To confirm", to_fill_in: "To fill in", not_active: "Not active", cancelled: "Cancelled" };
const ACCOUNT_STATUS = { yes: "Moved", partly: "Partly", not_yet: "Not yet", cant_move: "Can't move" };

// Choice codes by field, with the record type in front where two records use one field name for different lists.
const CODE_WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "ticket.status": TICKET_STATUS,
  "ticket.priority": LEVEL,
  "ticket.type": { bug: "Bug", development: "Development" },
  "charge.status": CHARGE_STATUS,
  "account.status": ACCOUNT_STATUS,
  "meeting.status": { scheduled: "Scheduled", started: "Started", ended: "Ended", cancelled: "Cancelled" },
  visibility: { public: "Public (for the reporter)", internal: "Internal (IT only)" },
  billed: { monthly: "Monthly", yearly: "Yearly", credit: "Per credit", usage: "Per use", "": "Not billed or not known" },
  currency: { USD: "US$", MYR: "RM" },
  kind: { charge: "Charge", tax: "Tax", discount: "Discount", rounding: "Rounding" },
  videoType: { none: "No video", meet: "Google Meet", zoom: "Zoom", link: "Video link" },
  repeat: { none: "Does not repeat", daily: "Every day", weekdays: "Every weekday (Mon to Fri)", weekly: "Every week", monthly: "Every month" },
  ch: { erp: "In the system", email: "Email", wa: "WhatsApp" },
  scope: { one: "This meeting only", following: "This and every later meeting in the series" },
  audience: { anyone: "Anyone with the link", staff: "Staff only" },
  act: { start: "Start", end: "End" },
};

// The screen's word for a stored code, or null when the value is not one of the hub's codes.
export function findCodeWord(entity: string, field: string, value: unknown): string | null {
  const words = CODE_WORDS[`${entity}.${field}`] ?? CODE_WORDS[field];
  return typeof value === "string" && words && Object.hasOwn(words, value) ? words[value] : null;
}

// Every choice a field takes, in screen words, for a refusal.
export const listChoices = (entity: string, field: string, options: readonly string[]): string => options.map((option) => findCodeWord(entity, field, option) ?? (option || "(empty)")).join(", ");

const DAY_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
// "2026-11-01" as "1 Nov 2026"; anything else is left to the caller.
export function formatDay(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(time) ? null : DAY_FORMAT.format(new Date(time));
}

const formatFigure = (amount: number): string => amount.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function formatMoney(amount: unknown, currency: unknown): string | null {
  const figure = typeof amount === "number" || (typeof amount === "string" && amount.trim()) ? Number(amount) : Number.NaN;
  if (!Number.isFinite(figure)) return null;
  const unit = findCodeWord("", "currency", currency);
  return unit ? `${unit} ${formatFigure(figure)}` : formatFigure(figure);
}

export const WEEKDAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function formatHour(hour: unknown): string | null {
  const value = Number(hour);
  if (hour === null || hour === "" || !Number.isInteger(value) || value < 0 || value > 24) return null;
  if (value % 24 === 0) return value === 0 ? "12:00 AM (midnight)" : "midnight";
  return `${value % 12 || 12}:00 ${value < 12 ? "AM" : "PM"}`;
}

export const formatYesNo = (value: unknown): string | null => (value === true || value === 1 ? "Yes" : value === false || value === 0 ? "No" : null);

// One row of the admin's lookups list: the tool's own title, then what it was about. The stored codes stay in the row.
export function describeLookup(toolTitle: string, target: string): string {
  const title = toolTitle.replace(/ \(quick answer\)$/, "");
  const [, actionId, reference] = /^(\w+):([^\s]+)$/.exec(target) ?? [];
  if (actionId && hasActionName(actionId)) return `${title}: ${nameAction(actionId)}${/^[A-Z]+-\d+$/.test(reference) ? ` ${reference}` : ""}`;
  // Addresses, ids and codes say nothing to a reader; a question somebody typed does.
  return target && !/[/_:=]/.test(target) ? `${title}: ${target}` : title;
}

export function describeOutcome(isDone: boolean, note: string, status: number): string {
  if (isDone) return "OK";
  if (note === "no permission") return "Refused: no permission";
  if (status >= 500) return "Failed: the hub had a problem";
  return /^[A-Z].* /.test(note) ? `Refused: ${note}` : "Refused";
}
