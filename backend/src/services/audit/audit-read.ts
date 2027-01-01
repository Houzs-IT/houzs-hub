import { cleanTicketCode } from "../mcp/ticket-code.ts";
import type { Perm } from "../perms.ts";
import { asRecord } from "./audit-core.ts";

export const AUDIT_PAGE_SIZE = 50;

// Each record's history needs the same permission as the record's own page.
export const AUDIT_ENTITY_PERMS: Record<string, readonly Perm[]> = {
  ticket: ["it"],
  user: ["users"],
  role: ["roles"],
  health_transfer: ["health_view", "health_edit"],
  account: ["accounts_view", "accounts_edit"],
  card: ["billing_view", "billing_edit"],
  charge: ["billing_view", "billing_edit"],
  statement_line: ["billing_view", "billing_edit"],
  invoice: ["billing_view", "billing_edit"],
  project_ref: ["billing_view", "billing_edit"],
  workspace: ["billing_view", "billing_edit"],
  health_target: ["health_view", "health_edit"],
  maintenance: ["health_view", "health_edit"],
  meeting: ["meeting_rooms"],
  request: ["roles"],
};

export const AUDIT_ENTITIES = Object.keys(AUDIT_ENTITY_PERMS);

const TICKET_CODE = /^[A-Z0-9]{1,12}-\d{1,8}$/;

export type AuditTarget = { entity: string; id: string };

// A bare ticket code is enough; anything else names its kind: "user 12", "card:3", or entity + id.
export function auditTarget(rawEntity: unknown, rawId: unknown): AuditTarget | null {
  const id = String(rawId ?? "").trim().slice(0, 200);
  const entity = String(rawEntity ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!entity) {
    const ticket = cleanTicketCode(id);
    if (TICKET_CODE.test(ticket)) return { entity: "ticket", id: ticket };
    const named = /^([a-z_]+)[\s:#]+(.+)$/i.exec(id);
    if (!named) return null;
    return auditTarget(named[1], named[2]);
  }
  if (!AUDIT_ENTITIES.includes(entity) || !id) return null;
  return { entity, id: entity === "ticket" ? cleanTicketCode(id) : id };
}

export function mayReadAudit(perms: readonly string[], entity: string): boolean {
  const needed = AUDIT_ENTITY_PERMS[entity];
  return Boolean(needed && needed.some((perm) => perms.includes(perm)));
}

export type AuditLogRow = {
  id: number | string;
  at: Date | string;
  action: string;
  actor_kind: string;
  actor_user_id: number | null;
  actor_name: string;
  actor_system: string | null;
  actor_on_behalf_of: unknown;
  via: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  note: string | null;
  ip: string | null;
};

const asObject = (value: unknown): Record<string, unknown> | null => {
  if (typeof value === "string") {
    try {
      return asObject(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return asRecord(value);
};

export function auditEntryOut(row: AuditLogRow) {
  const before = asObject(row.before);
  const after = asObject(row.after);
  const fields = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
  return {
    id: Number(row.id),
    at: new Date(row.at).toISOString(),
    action: row.action,
    who: {
      name: row.actor_name,
      kind: row.actor_kind,
      userId: row.actor_user_id,
      system: row.actor_system,
      onBehalfOf: asObject(row.actor_on_behalf_of),
    },
    via: row.via,
    changes: fields.map((field) => ({ field, before: before?.[field] ?? null, after: after?.[field] ?? null })),
    note: row.note,
    ip: row.ip,
  };
}

// What the room calendar shows everyone. The rest of a meeting's history is for the people in it, a room manager included.
const OPEN_MEETING_FIELDS = new Set(["id", "start", "end", "roomId", "organizer", "bookedBy", "status", "startedAt", "endedAt", "seriesId", "createdIn"]);
export const HIDDEN_CHANGE = "(only for people in the meeting)";
type AuditEntry = ReturnType<typeof auditEntryOut>;
// An address is for its owner only, so a meeting's history names who acted without it.
export function hideMeetingAddress(entry: AuditEntry): AuditEntry {
  const { email: _email, ...onBehalfOf } = entry.who.onBehalfOf ?? {};
  return { ...entry, who: { ...entry.who, onBehalfOf: entry.who.onBehalfOf && onBehalfOf } };
}
export const hideMeetingContent = (entry: AuditEntry): AuditEntry => ({
  ...entry,
  ip: null,
  changes: entry.changes.map((change) => (OPEN_MEETING_FIELDS.has(change.field) ? change : { field: change.field, before: HIDDEN_CHANGE, after: HIDDEN_CHANGE })),
});
