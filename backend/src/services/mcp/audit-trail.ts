// audit_trail: a record's change history, read as the person through GET /api/v1/dev/audit (the same permission as the record's page).
import { auditTarget, AUDIT_ENTITIES, AUDIT_PAGE_SIZE } from "../audit/audit-read.ts";
import { YMD } from "./coerce.ts";

export const AUDIT_TRAIL_TOOL = {
  name: "audit_trail",
  title: "Audit trail of a record",
  description:
    "Who changed a record, when, and what: each entry has who (the staff member, or the ERP and the real person it acted for), the action (create, update, status, assign, comment_add, confirm, delete, sign_in...) and the changed fields with before and after. Give a ticket code (HC-0042), or entity + id (user 12, role developer, card 3, charge 7, invoice 5, meeting 40). Read-only; passwords, tokens and card numbers are always masked.",
  inputSchema: {
    type: "object",
    properties: {
      number: { type: "string", description: "Ticket code like HC-0042, or \"<entity> <id>\" like \"user 12\"." },
      entity: { type: "string", enum: AUDIT_ENTITIES, description: "Kind of record, when number is not a ticket code." },
      id: { type: "string", description: "The record's id or key, with entity." },
      from: { type: "string", description: "YYYY-MM-DD, only changes on or after this day." },
      to: { type: "string", description: "YYYY-MM-DD, only changes before the day after this one." },
      page: { type: "number", description: `Page of ${AUDIT_PAGE_SIZE}, newest first. Default 1.` },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

const DAY_MS = 86_400_000;

export type AuditTrailQuery = { ok: true; target: string; query: Record<string, string | number> } | { ok: false; message: string; target: string };

export function auditTrailQuery(args: Record<string, unknown>): AuditTrailQuery {
  const ref = auditTarget(args.entity, args.id ?? args.number);
  const target = `audit:${ref ? `${ref.entity}:${ref.id}` : String(args.number ?? args.id ?? "")}`.slice(0, 120);
  if (!ref) return { ok: false, message: "Give a ticket code (HC-0042), or entity and id (user 12, card 3, meeting 40).", target };
  const query: Record<string, string | number> = { entity: ref.entity, id: ref.id, page_size: AUDIT_PAGE_SIZE, page: Math.max(1, Number(args.page) || 1) };
  const from = String(args.from ?? "");
  const to = String(args.to ?? "");
  if (from && !YMD.test(from)) return { ok: false, message: "from is YYYY-MM-DD.", target };
  if (to && !YMD.test(to)) return { ok: false, message: "to is YYYY-MM-DD.", target };
  if (from) query.from = `${from}T00:00:00+08:00`;
  if (to) query.to = new Date(Date.parse(`${to}T00:00:00+08:00`) + DAY_MS).toISOString();
  return { ok: true, target, query };
}
