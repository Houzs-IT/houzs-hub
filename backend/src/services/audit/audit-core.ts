export type AuditActorKind = "staff" | "person" | "system" | "guest" | "anonymous";
// "mcp" is kept for rows written before the AI connector was named ai_connector.
export type AuditVia = "portal" | "command_line" | "ai_connector" | "mcp" | "sys" | "cron";

export type OnBehalfOf = { system: string; id: string; name?: string; email?: string; company?: string; department?: string };

export type AuditActor = {
  kind: AuditActorKind;
  userId: number | null;
  name: string;
  system: string | null;
  onBehalfOf: OnBehalfOf | null;
  via: AuditVia;
};

export type AuditEntry = {
  entity: string;
  entityId: string | number;
  action: string;
  before?: unknown;
  after?: unknown;
  note?: string | null;
  ip?: string | null;
};

export type AuditRow = {
  entity: string;
  entity_id: string;
  action: string;
  actor_kind: AuditActorKind;
  actor_user_id: number | null;
  actor_name: string;
  actor_system: string | null;
  actor_on_behalf_of: OnBehalfOf | null;
  via: AuditVia;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  note: string | null;
  ip: string | null;
};

const MASK = "***";

// Field names whose values are never stored: passwords, PINs, tokens, keys, full card or bank numbers.
const SECRET_PARTS = ["password", "passcode", "passwd", "token", "secret", "apikey", "api_key", "keyhash", "key_hash", "cvv", "cvc", "cardnumber", "card_number", "accountnumber", "account_number", "iban", "verifier", "authorization", "cookie"];
// A run of 12 to 19 digits (spaces or dashes allowed) reads as a card, bank account or IC number.
const LONG_NUMBER = /\b\d(?:[ -]?\d){11,18}\b/g;
const CREDENTIAL_TEXT = /\b(sk-[A-Za-z0-9_-]{8,}|hbmcp_[A-Za-z0-9_-]+|Bearer\s+\S+)/g;

const MAX_TEXT = 2000;
const MAX_DEPTH = 6;

// Yes/no flags about a secret (mustChangePassword, hasToken) say nothing secret.
const FLAG_FIELD = /^(must|has|is|can)[A-Z_]/;

function isSecretField(name: string): boolean {
  if (FLAG_FIELD.test(name)) return false;
  const lower = name.toLowerCase();
  if (SECRET_PARTS.some((part) => lower.includes(part))) return true;
  if (lower.endsWith("hash") || lower === "otp" || lower.endsWith("_otp")) return true;
  return lower === "pin" || lower.endsWith("_pin") || lower.startsWith("pin_") || name.endsWith("Pin");
}

function maskText(value: string): string {
  const masked = value.replace(CREDENTIAL_TEXT, MASK).replace(LONG_NUMBER, MASK);
  return masked.length > MAX_TEXT ? `${masked.slice(0, MAX_TEXT)}...` : masked;
}

export function maskSecrets(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return maskText(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (depth >= MAX_DEPTH) return MASK;
  if (Array.isArray(value)) return value.slice(0, 200).map((entry) => maskSecrets(entry, depth + 1));
  if (typeof value === "object") {
    const masked: Record<string, unknown> = {};
    for (const [key, fieldValue] of Object.entries(value as Record<string, unknown>)) {
      if (fieldValue === undefined) continue;
      masked[key] = isSecretField(key) ? (fieldValue === null || fieldValue === "" ? fieldValue : MASK) : maskSecrets(fieldValue, depth + 1);
    }
    return masked;
  }
  return null;
}

// Bookkeeping columns that change on every touch and say nothing about what the person did.
const NOISE_FIELDS = new Set([
  "updatedAt",
  "updated_at",
  "updatedBy",
  "updated_by",
  "lastSeenAt",
  "viewingPage",
  "reporterSeenAt",
  "lastPublicActivityAt",
  "lastPublicActor",
  "boardRank",
]);

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const comparable = (value: unknown) => JSON.stringify(value ?? null, (_key, fieldValue: unknown) => (typeof fieldValue === "bigint" ? fieldValue.toString() : fieldValue));
const sameValue = (left: unknown, right: unknown) => comparable(left) === comparable(right);

// Only the fields that differ; a field in after but missing from before counts as changed from null.
function changedFields(before: unknown, after: unknown): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const beforeRecord = asRecord(before) ?? {};
  const afterRecord = asRecord(after) ?? {};
  const changedBefore: Record<string, unknown> = {};
  const changedAfter: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(beforeRecord), ...Object.keys(afterRecord)])) {
    if (NOISE_FIELDS.has(key)) continue;
    if (!(key in afterRecord)) continue;
    if (sameValue(beforeRecord[key], afterRecord[key])) continue;
    changedBefore[key] = beforeRecord[key] ?? null;
    changedAfter[key] = afterRecord[key] ?? null;
  }
  return { before: changedBefore, after: changedAfter };
}

const snapshot = (value: unknown): Record<string, unknown> | null => {
  if (value === undefined || value === null) return null;
  const masked = maskSecrets(value);
  return asRecord(masked) ?? { value: masked };
};

// Masked here, at write time. An update or status change that changed nothing returns null: nothing to record.
export function buildAuditRow(actor: AuditActor, entry: AuditEntry): AuditRow | null {
  let before = snapshot(entry.before);
  let after = snapshot(entry.after);
  if (before && after) {
    const diff = changedFields(entry.before, entry.after);
    if (!Object.keys(diff.after).length && entry.action !== "create" && entry.action !== "delete") return null;
    before = snapshot(diff.before);
    after = snapshot(diff.after);
  }
  return {
    entity: entry.entity.slice(0, 60),
    entity_id: String(entry.entityId).slice(0, 200),
    action: entry.action.slice(0, 60),
    actor_kind: actor.kind,
    actor_user_id: actor.userId,
    actor_name: (actor.name || "Unknown").slice(0, 200),
    actor_system: actor.system,
    actor_on_behalf_of: actor.onBehalfOf,
    via: actor.via,
    before,
    after,
    note: entry.note ? maskText(entry.note).slice(0, 500) : null,
    ip: entry.ip ? entry.ip.slice(0, 64) : null,
  };
}

// Never throws: a failed audit write is reported and the person's action goes on.
export async function recordAudit(
  insert: (rows: AuditRow[]) => Promise<void>,
  actor: AuditActor,
  entries: AuditEntry[],
  report: (message: string) => void,
): Promise<number> {
  try {
    const rows = entries.map((entry) => buildAuditRow(actor, entry)).filter((row): row is AuditRow => row !== null);
    if (rows.length) await insert(rows);
    return rows.length;
  } catch (error) {
    const first = entries[0];
    report(`could not record ${first?.entity} ${first?.entityId} ${first?.action}: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}

const header = (read: (name: string) => string | undefined, name: string) =>
  (read(name) ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 200);

// The ERP's API key is the shared account; X-Reporter-Id and X-Person-* name the real person behind it.
function personFromHeaders(system: string, reporterId: string, read: (name: string) => string | undefined, nameHint?: string | null): OnBehalfOf {
  const person: OnBehalfOf = { system, id: reporterId.slice(0, 200) };
  const name = header(read, "X-Person-Name") || (nameHint ?? "").trim().slice(0, 200);
  const email = header(read, "X-Person-Email");
  const company = header(read, "X-Person-Company");
  const department = header(read, "X-Person-Department");
  if (name) person.name = name;
  if (email) person.email = email;
  if (company) person.company = company;
  if (department) person.department = department;
  return person;
}

const MACHINE_REPORTERS = new Set(["system", "mail"]);

export function systemActor(system: string, reporterId: string, read: (name: string) => string | undefined, nameHint?: string | null): AuditActor {
  if (!reporterId || MACHINE_REPORTERS.has(reporterId)) {
    return { kind: "system", userId: null, name: `${system} system`, system, onBehalfOf: null, via: "sys" };
  }
  if (reporterId === "guest") {
    return { kind: "guest", userId: null, name: "Guest", system, onBehalfOf: null, via: "sys" };
  }
  const person = personFromHeaders(system, reporterId, read, nameHint);
  return { kind: "person", userId: null, name: person.name ?? `${system} user ${person.id}`, system, onBehalfOf: person, via: "sys" };
}

export const staffActor = (userId: number, name: string, via: AuditVia): AuditActor => ({ kind: "staff", userId, name, system: null, onBehalfOf: null, via });

export const CRON_ACTOR: AuditActor = { kind: "system", userId: null, name: "System", system: null, onBehalfOf: null, via: "cron" };
