// Write actions: propose_change reads the record as the person and stores a proposal; confirm_action makes ONE in-process call
// to the hub's own route AS the person, so the route's need(...) and record checks run again. The catalog (write-catalog.ts) says
// which routes exist and how risky they are. The fence (arm / take) lives here, next to the code it guards.
import type { McpDb } from "./db";
import type { AuditActor } from "../audit/audit-core.ts";

import { asRecord, asRecordList, asText, type UnknownRecord } from "./coerce.ts";
import { cleanTicketCode } from "./ticket-code.ts";
import {
  catalogEntry,
  checkChanges,
  fillPath,
  fillReadPath,
  HIGH_SWITCH,
  MAIN_SWITCH_OFF,
  holdsNeeds,
  mayAct,
  MODULE_LABELS,
  moduleName,
  moduleSwitchKey,
  NO_WRITE_SWITCHES,
  paramNames,
  switchRefusal,
  isDeleteEntry,
  keepChildren,
  missingWholeRecordFields,
  readFieldAt,
  describeField,
  describeReach,
  CHILD_LISTS,
  neverDeleteRefusal,
  neverRolesRefusal,
  NEVER_DELETE_REASON,
  WRITE_CATALOG,
  WRITE_MODULES,
  writableEntryFor,
  type CatalogEntry,
  type Tier,
  type WriteSwitches,
} from "./write-catalog.ts";
import { describeClash, findValueProblem } from "./write-values.ts";
import { describeInvoiceEffects } from "./invoice-effects.ts";
import { describeTakeover, loadCardWords, readMoment } from "./card-words.ts";
import { canReporterSeeTicket } from "../walk-in-reporter.ts";
import { own, readCardValue, renderCardText, renderSentence, say, showValue, type CardRow, type CardValue, type Sentence } from "./card-text.ts";

export const ACTION_TTL_MS = 10 * 60 * 1000;
// A high-risk proposal waits this long for the person's Approve in the hub, then lapses and never runs.
export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
// Every value is shown whole; one this long (or binary) is refused instead of being cut.
export const MAX_SHOWN_VALUE = 4000;
export const APPROVALS_PAGE = "/ai-connector#approvals";
export const MAIN_SWITCH = "actions_enabled";
export const SWITCH_KEYS: readonly string[] = [MAIN_SWITCH, HIGH_SWITCH, ...WRITE_MODULES.map(moduleSwitchKey)];

export const MCP_ACTION_HEADER = "x-hub-mcp-action";

export function isAllowlisted(method: string, path: string): boolean {
  return writableEntryFor(method, path) !== null;
}

const ARM_TTL_MS = 30_000;
const armed = new Map<string, { tokenId: string; method: string; path: string; exp: number }>();

export function armConfirmedAction(actionId: string, tokenId: string, method: string, path: string, now = Date.now()): void {
  if (!actionId || !isAllowlisted(method, path)) return;
  for (const [armedId, entry] of armed) if (entry.exp <= now) armed.delete(armedId);
  armed.set(actionId, { tokenId, method: method.toUpperCase(), path, exp: now + ARM_TTL_MS });
}

export function takeConfirmedAction(actionId: string | undefined | null, tokenId: string, method: string, path: string, now = Date.now()): boolean {
  if (!actionId || path.includes("%")) return false;
  const armedEntry = armed.get(actionId);
  if (!armedEntry) return false;
  armed.delete(actionId);
  return armedEntry.exp > now && armedEntry.tokenId === tokenId && armedEntry.method === method.toUpperCase() && armedEntry.path === path && isAllowlisted(method, path);
}

type PendingRow = { kind: string; tier: Tier; payload: UnknownRecord; summary: string; firstConfirmedAt: string | null };

// Who may claim a proposal: the connector (normal tier, same token, never one waiting for approval) or the person in
// the hub's own screen (high tier, only once it waits for approval).
type ClaimMode = { by: "connector"; tokenId: string } | { by: "app" };
export type ClaimResult = { ok: true; row: PendingRow } | { ok: false; reason: "gone" };

// A high-risk proposal as the approval screen shows it.
export type ApprovalRow = {
  id: string;
  kind: string;
  summary: string;
  payload: UnknownRecord;
  proposedAt: string | null;
  waitingSince: string | null;
  expiresAt: string | null;
  usedAt: string | null;
  cancelledAt: string | null;
  resultStatus: number | null;
  resultNote: string;
  clientName: string;
  redirectUris: string;
};

// How a proposal ended, for the person and connection that made it.
export type ProposalEnd = { kind: string; tier: Tier; isUsed: boolean; isCancelled: boolean; isExpired: boolean; wasWaiting: boolean; resultStatus: number | null; resultText: string };

export interface ActionStore {
  switches(): Promise<WriteSwitches>;
  create(action: { id: string; tokenId: string; userId: number; kind: string; tier: Tier; payload: UnknownRecord; summary: string; expiresAt: string }): Promise<void>;
  peek(id: string, tokenId: string, userId: number, nowIso: string): Promise<PendingRow | null>;
  readEnd(id: string, tokenId: string, userId: number, nowIso: string): Promise<ProposalEnd | null>;
  // A high-risk proposal the connector confirmed: now it waits (until untilIso) for the person's click in the hub.
  markAwaiting(id: string, tokenId: string, userId: number, nowIso: string, untilIso: string): Promise<boolean>;
  peekAwaiting(id: string, userId: number, nowIso: string): Promise<PendingRow | null>;
  // Single use: a proposal is claimed once.
  claim(id: string, userId: number, mode: ClaimMode, nowIso: string): Promise<ClaimResult>;
  awaiting(userId: number, sinceIso: string): Promise<ApprovalRow[]>;
  reject(id: string, userId: number, nowIso: string): Promise<PendingRow | null>;
  finish(id: string, status: number, resultText: string): Promise<void>;
  cancel(id: string, tokenId: string, userId: number, nowIso: string): Promise<boolean>;
}

const CLAIM_COLUMNS = ["kind", "tier", "payload_json", "summary", "first_confirmed_at"];

const MAX_RESULT_TEXT = 1000;

const LIVE = "used_at IS NULL AND cancelled_at IS NULL AND expires_at > ?";

// One UPDATE is the whole claim: two confirms at once wait on the row, and the second finds it used.
export function claimSql(mode: ClaimMode): string {
  const claimerFilter = mode.by === "connector" ? "token_id = ? AND tier = 'normal' AND first_confirmed_at IS NULL" : "tier = 'high' AND first_confirmed_at IS NOT NULL";
  return `UPDATE mcp_pending_actions SET used_at = ? WHERE id = ? AND user_id = ? AND ${claimerFilter} AND ${LIVE} RETURNING ${CLAIM_COLUMNS.join(", ")}`;
}

const parsePayload = (raw: unknown): UnknownRecord => {
  try {
    return asRecord(JSON.parse(String(raw ?? "{}")));
  } catch {
    return {};
  }
};
const readTier = (value: unknown): Tier => (value === "high" ? "high" : "normal");
const isoOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : value instanceof Date ? value.toISOString() : String(value));
const readPendingRow = (row: UnknownRecord): PendingRow => ({ kind: asText(row.kind), tier: readTier(row.tier), payload: parsePayload(row.payload_json), summary: asText(row.summary), firstConfirmedAt: isoOrNull(row.first_confirmed_at) });

// A missing table reads as "switched off".
export function mcpActionStore(db: McpDb): ActionStore {
  return {
    async switches() {
      try {
        const settingRows = await db.prepare("SELECT key, enabled FROM mcp_settings").all<UnknownRecord>();
        const on = new Set(settingRows.results.filter((setting) => Number(setting.enabled) === 1).map((setting) => String(setting.key)));
        return { main: on.has(MAIN_SWITCH), high: on.has(HIGH_SWITCH), modules: Object.fromEntries(WRITE_MODULES.map((module) => [module, on.has(moduleSwitchKey(module))])) };
      } catch (error) {
        console.warn("[mcp] switches unreadable (treated as off):", error instanceof Error ? error.message : String(error));
        return NO_WRITE_SWITCHES;
      }
    },
    async create(action) {
      await db
        .prepare(
          `INSERT INTO mcp_pending_actions (id, token_id, user_id, kind, tier, payload_json, summary, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(action.id, action.tokenId, action.userId, action.kind, action.tier, JSON.stringify(action.payload), action.summary, new Date().toISOString(), action.expiresAt)
        .run();
    },
    async peek(id, tokenId, userId, nowIso) {
      const pendingRow = await db
        .prepare(`SELECT kind, tier, payload_json, summary, first_confirmed_at FROM mcp_pending_actions WHERE id = ? AND token_id = ? AND user_id = ? AND ${LIVE}`)
        .bind(id, tokenId, userId, nowIso)
        .first<UnknownRecord>();
      return pendingRow ? readPendingRow(pendingRow) : null;
    },
    async readEnd(id, tokenId, userId, nowIso) {
      const endedRow = await db
        .prepare("SELECT kind, tier, used_at, cancelled_at, first_confirmed_at, expires_at <= ? AS is_expired, result_status, result_note FROM mcp_pending_actions WHERE id = ? AND token_id = ? AND user_id = ?")
        .bind(nowIso, id, tokenId, userId)
        .first<UnknownRecord>();
      if (!endedRow) return null;
      return {
        kind: asText(endedRow.kind),
        tier: readTier(endedRow.tier),
        isUsed: endedRow.used_at !== null,
        isCancelled: endedRow.cancelled_at !== null,
        isExpired: endedRow.is_expired === true,
        wasWaiting: endedRow.first_confirmed_at !== null,
        resultStatus: endedRow.result_status === null ? null : Number(endedRow.result_status),
        resultText: asText(endedRow.result_note),
      };
    },
    async markAwaiting(id, tokenId, userId, nowIso, untilIso) {
      const updateResult = await db
        .prepare(`UPDATE mcp_pending_actions SET first_confirmed_at = ?, expires_at = ? WHERE id = ? AND token_id = ? AND user_id = ? AND tier = 'high' AND first_confirmed_at IS NULL AND ${LIVE}`)
        .bind(nowIso, untilIso, id, tokenId, userId, nowIso)
        .run();
      return updateResult.count > 0;
    },
    async peekAwaiting(id, userId, nowIso) {
      const pendingRow = await db
        .prepare(`SELECT kind, tier, payload_json, summary, first_confirmed_at FROM mcp_pending_actions WHERE id = ? AND user_id = ? AND tier = 'high' AND first_confirmed_at IS NOT NULL AND ${LIVE}`)
        .bind(id, userId, nowIso)
        .first<UnknownRecord>();
      return pendingRow ? readPendingRow(pendingRow) : null;
    },
    async claim(id, userId, mode, nowIso) {
      const claimRow = await db.prepare(claimSql(mode)).bind(nowIso, id, userId, ...(mode.by === "connector" ? [mode.tokenId] : []), nowIso).first<UnknownRecord>();
      return claimRow ? { ok: true, row: readPendingRow(claimRow) } : { ok: false, reason: "gone" };
    },
    async awaiting(userId, sinceIso) {
      const approvalRows = await db
        .prepare(
          `SELECT p.id, p.kind, p.summary, p.payload_json, p.created_at, p.first_confirmed_at, p.expires_at, p.used_at, p.cancelled_at, p.result_status, p.result_note, cl.client_name, cl.redirect_uris
             FROM mcp_pending_actions p
             LEFT JOIN mcp_tokens t ON t.id = p.token_id
             LEFT JOIN mcp_oauth_clients cl ON cl.client_id = t.client_id
            WHERE p.user_id = ? AND p.tier = 'high' AND p.first_confirmed_at IS NOT NULL AND p.first_confirmed_at > ?
            ORDER BY p.first_confirmed_at DESC LIMIT 50`,
        )
        .bind(userId, sinceIso)
        .all<UnknownRecord>();
      return approvalRows.results.map((row) => ({
        id: asText(row.id),
        kind: asText(row.kind),
        summary: asText(row.summary),
        payload: parsePayload(row.payload_json),
        proposedAt: isoOrNull(row.created_at),
        waitingSince: isoOrNull(row.first_confirmed_at),
        expiresAt: isoOrNull(row.expires_at),
        usedAt: isoOrNull(row.used_at),
        cancelledAt: isoOrNull(row.cancelled_at),
        resultStatus: row.result_status === null || row.result_status === undefined ? null : Number(row.result_status),
        resultNote: asText(row.result_note),
        clientName: asText(row.client_name),
        redirectUris: asText(row.redirect_uris) || "[]",
      }));
    },
    async reject(id, userId, nowIso) {
      const rejectedRow = await db
        .prepare(
          `UPDATE mcp_pending_actions SET cancelled_at = ?, result_note = 'rejected in the hub', payload_json = '{}'
            WHERE id = ? AND user_id = ? AND tier = 'high' AND first_confirmed_at IS NOT NULL AND ${LIVE}
            RETURNING ${CLAIM_COLUMNS.join(", ")}`,
        )
        .bind(nowIso, id, userId, nowIso)
        .first<UnknownRecord>();
      return rejectedRow ? readPendingRow(rejectedRow) : null;
    },
    async finish(id, status, resultText) {
      // Keep what the person was told, for when they say yes again; drop the payload (comment / description text) once it ran.
      try {
        await db.prepare("UPDATE mcp_pending_actions SET used_at = COALESCE(used_at, now()), result_status = ?, result_note = ?, payload_json = '{}' WHERE id = ?").bind(status, resultText.slice(0, MAX_RESULT_TEXT), id).run();
      } catch (error) {
        console.warn("[mcp] finish action failed:", error instanceof Error ? error.message : String(error));
      }
    },
    async cancel(id, tokenId, userId, nowIso) {
      const updateResult = await db
        .prepare("UPDATE mcp_pending_actions SET cancelled_at = ?, payload_json = '{}' WHERE id = ? AND token_id = ? AND user_id = ? AND used_at IS NULL AND cancelled_at IS NULL")
        .bind(nowIso, id, tokenId, userId)
        .run();
      return updateResult.count > 0;
    },
  };
}

export type SwitchChange = { key: string; before: boolean; after: boolean };
export type SwitchRequest = { keys: readonly string[]; enabled: boolean; expected: readonly string[] | null; actor: AuditActor; note: string | null; ip: string | null };
export type SwitchResult = { matches: boolean; wouldChange: string[]; changes: SwitchChange[] };

// Missing rows read as off, so seeding them off changes nothing; it gives the next statement a row to lock, so two
// admins at once cannot both see "off" and both write an off to on row.
export const SEED_SWITCHES_SQL = "INSERT INTO mcp_settings (key, enabled) SELECT jsonb_array_elements_text(?::text::jsonb), 0 ON CONFLICT (key) DO NOTHING";

// ONE statement: the switches and their audit rows commit together or not at all. Rows are locked first; only the
// switches that differ are written, and only if they are exactly the ones the admin was shown (expected), else none.
export const SET_SWITCHES_SQL = `WITH wanted AS (SELECT DISTINCT jsonb_array_elements_text(?::text::jsonb) AS key),
    locked AS (SELECT key, enabled FROM mcp_settings WHERE key IN (SELECT key FROM wanted) FOR UPDATE),
    prior AS (SELECT wanted.key, COALESCE(locked.enabled, 0) AS enabled FROM wanted LEFT JOIN locked ON locked.key = wanted.key),
    diff AS (SELECT key, enabled FROM prior WHERE enabled <> ?::int),
    expected AS (SELECT jsonb_array_elements_text(?::text::jsonb) AS key),
    gate AS (SELECT (NOT ?::boolean) OR (NOT EXISTS (SELECT key FROM diff EXCEPT SELECT key FROM expected) AND NOT EXISTS (SELECT key FROM expected EXCEPT SELECT key FROM diff)) AS ok),
    changed AS (
      INSERT INTO mcp_settings (key, enabled, updated_by, updated_at)
      SELECT key, ?::int, ?::int, ?::timestamptz FROM diff WHERE (SELECT ok FROM gate)
      ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at
      RETURNING key),
    audited AS (
      INSERT INTO audit_log (entity, entity_id, action, actor_kind, actor_user_id, actor_name, actor_system, actor_on_behalf_of, via, before, after, note, ip)
      SELECT 'ai_action_switch', diff.key, ?::text, ?::text, ?::int, ?::text, ?::text, ?::text::jsonb, ?::text, jsonb_build_object('enabled', diff.enabled = 1), jsonb_build_object('enabled', ?::int = 1), ?::text, ?::text
        FROM diff JOIN changed ON changed.key = diff.key
      RETURNING entity_id)
    SELECT (SELECT ok FROM gate) AS ok,
      (SELECT COALESCE(json_agg(key ORDER BY key), '[]') FROM diff)::text AS would_change,
      (SELECT COALESCE(json_agg(json_build_object('key', diff.key, 'before', diff.enabled) ORDER BY diff.key), '[]') FROM diff JOIN audited ON audited.entity_id = diff.key)::text AS changed`;

const parseJsonList = <T,>(raw: unknown): T[] => {
  const parsed: unknown = JSON.parse(String(raw ?? "[]"));
  return Array.isArray(parsed) ? (parsed as T[]) : [];
};

export async function setActionSwitches(db: McpDb, request: SwitchRequest, nowIso = new Date().toISOString()): Promise<SwitchResult> {
  const unknownKey = request.keys.find((key) => !SWITCH_KEYS.includes(key));
  if (unknownKey !== undefined) throw new Error(`Unknown AI action switch: ${unknownKey}`);
  if (!request.keys.length) return { matches: true, wouldChange: [], changes: [] };
  const target = request.enabled ? 1 : 0;
  const { actor } = request;
  await db.prepare(SEED_SWITCHES_SQL).bind(JSON.stringify(request.keys)).run();
  const outcome = await db
    .prepare(SET_SWITCHES_SQL)
    .bind(
      JSON.stringify(request.keys),
      target,
      JSON.stringify(request.expected ?? []),
      request.expected !== null,
      target,
      actor.userId,
      nowIso,
      request.enabled ? "switch_on" : "switch_off",
      actor.kind,
      actor.userId,
      (actor.name || "Unknown").slice(0, 200),
      actor.system,
      actor.onBehalfOf ? JSON.stringify(actor.onBehalfOf) : null,
      actor.via,
      target,
      request.note,
      request.ip ? request.ip.slice(0, 64) : null,
    )
    .first<UnknownRecord>();
  const changes = parseJsonList<{ key: string; before: number }>(outcome?.changed).map((row) => ({ key: String(row.key), before: Number(row.before) === 1, after: request.enabled }));
  return { matches: outcome?.ok === true, wouldChange: parseJsonList<string>(outcome?.would_change).map(String), changes };
}

export const clip = (text: string, maxLength: number) => (text.length > maxLength ? text.slice(0, maxLength - 1) + "…" : text);

function newActionId(): string {
  const randomBytes = new Uint8Array(12);
  crypto.getRandomValues(randomBytes);
  return "mcpa_" + Array.from(randomBytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
const ACTION_ID = /^mcpa_[a-f0-9]{24}$/;

// The person, never the token: the same staff actor the route's own audit row names, marked as the AI connector.
export const aiConnectorActor = (userId: number, name: string): AuditActor => ({ kind: "staff", userId, name, system: null, onBehalfOf: null, via: "ai_connector" });

export type Reply = { status: number; body: unknown };
type ActionAudit = { entity: string; entityId: string; action: string; before: unknown; after: unknown; note: string };
export type ActionDeps = {
  store: ActionStore;
  tokenId: string;
  userId: number;
  userName: string;
  perms: readonly string[];
  origin: string;
  read: (path: string, query?: Record<string, unknown>) => Promise<Reply>;
  write: (actionId: string, req: { method: string; path: string; body: UnknownRecord }) => Promise<Reply>;
  audit: (entry: ActionAudit) => Promise<void>;
  now?: () => number;
};

export type Outcome = { ok: boolean; text: string; status: number; target: string; details?: UnknownRecord };

const readErrorText = (body: unknown, status: number): string => {
  const message = asRecord(body).error;
  return typeof message === "string" && message ? message : `HTTP ${status}`;
};

export function readRefusal(reply: Reply, what: string): string {
  if (reply.status >= 500) return `The hub could not read the ${what} just now.`;
  if (reply.status === 401 || reply.status === 403) return `Not available to your role: you do not have permission for ${what} in the hub.`;
  if (reply.status === 404) return `No ${what} found. Check the code or id with search.`;
  return `The hub answered: ${readErrorText(reply.body, reply.status)}`;
}

// Columns that change on every touch (a view, the Board order) and say nothing about the record itself.
const NOISE = new Set(["updatedAt", "updated_at", "updatedBy", "updated_by", "lastSeenAt", "viewingPage", "reporterSeenAt", "lastPublicActivityAt", "lastPublicActor", "boardRank", "attachments", "emails"]);

const BINARY = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

// Why a value cannot be shown whole, or null. Nothing in a summary or on the approval screen is ever cut short.
function unshowable(key: string, fieldValue: unknown): string | null {
  if (fieldValue === undefined || fieldValue === null) return null;
  const shown = typeof fieldValue === "string" ? fieldValue : JSON.stringify(fieldValue);
  if (BINARY.test(shown)) return `${key} holds binary data, which cannot be shown for confirmation. Make this change in the hub instead.`;
  if (shown.length > MAX_SHOWN_VALUE) return `${key} is ${shown.length} characters, more than the ${MAX_SHOWN_VALUE} that can be shown whole for confirmation. Make this change in the hub instead.`;
  return null;
}
// A record keeps a switch as 0 / 1 while the body sends true / false, and those mean the same thing.
const asComparable = (fieldValue: unknown): unknown => (fieldValue === true ? 1 : fieldValue === false ? 0 : (fieldValue ?? null));
const isSameValue = (left: unknown, right: unknown) => (readMoment(left) !== null && readMoment(left) === readMoment(right)) || JSON.stringify(asComparable(left)) === JSON.stringify(asComparable(right));


type Target = { params: Record<string, string>; label: string };

function parseTarget(entry: CatalogEntry, raw: unknown): Target | { error: string } {
  const names = paramNames(entry.path);
  if (names.length === 0) return { params: {}, label: entry.kind === "create" ? "new" : entry.module };
  const params: Record<string, string> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const name of names) params[name] = asText((raw as UnknownRecord)[name]).trim();
  } else {
    const parts = asText(raw).trim().split("/");
    names.forEach((name, index) => (params[name] = (parts[index] ?? "").trim()));
  }
  if (entry.entity === "ticket" && params.code) params.code = cleanTicketCode(params.code);
  const missing = names.filter((name) => !params[name]);
  if (missing.length) return { error: `${entry.id} needs a target: ${names.join(" + ")} (give "target" as ${names.length === 1 ? `"${names[0]}"` : `{${names.map((name) => `"${name}": ...`).join(", ")}}`}).` };
  return { params, label: names.map((name) => params[name]).join("/") };
}

const entityLabel = (entry: CatalogEntry): string => entry.entity.replace(/_/g, " ");

// The ids that find the record, as the card says them: a path with none has nothing to name, and a path part
// that picks what to do (start or end) is no part of the record's name.
const recordIds = (entry: CatalogEntry, params: Readonly<Record<string, string>>): string =>
  paramNames(entry.path)
    .filter((name) => !entry.params || !(name in entry.params))
    .map((name) => params[name])
    .filter(Boolean)
    .join("/");

// An id of plain characters reads as the hub's own word; any other is shown as typed.
const showIds = (ids: string) => (/^[\w./-]+$/.test(ids) ? own(ids) : ids);
const nameTarget = (entry: CatalogEntry, ids: string, record: UnknownRecord | null): Sentence => (ids ? say`${own(entityLabel(entry))} ${showIds(ids)}${recordName(record, ids)}` : say`${own(entityLabel(entry))}`);
const nowMsOf = (deps: ActionDeps): number => deps.now?.() ?? Date.now();
const storableTier = (entry: CatalogEntry): "high" | "normal" => (entry.tier === "high" ? "high" : "normal");

type BeforeRead = { ok: true; record: UnknownRecord | null } | { ok: false; text: string; status: number };

async function readRecord(deps: ActionDeps, entry: CatalogEntry, target: Target): Promise<BeforeRead> {
  if (!entry.read) return { ok: true, record: null };
  const readPath = fillReadPath(entry.read, target.params);
  const what = `${entityLabel(entry)} ${target.label}`;
  if (!readPath) return { ok: false, text: `That target is not a valid ${paramNames(entry.path).join(" / ")} for ${entry.id}.`, status: 400 };
  const reply = await deps.read(readPath);
  if (reply.status !== 200) return { ok: false, text: readRefusal(reply, what), status: reply.status };
  const held = asRecord(reply.body)[entry.read.key];
  if (!entry.read.listBy) return { ok: true, record: asRecord(held) };
  const { field, param } = entry.read.listBy;
  const found = asRecordList(held).find((row) => asText(row[field]) === target.params[param]);
  return found ? { ok: true, record: found } : { ok: false, text: `No ${what} found that you can see in the hub.`, status: 404 };
}

const readBodyFieldName = (entry: CatalogEntry, key: string): string => entry.body?.[key]?.field ?? key;

// What the stale check compares: the fields being changed plus the entry's watch list; a delete with no watch list compares the record.
// A create only ever compares the record's own fields its body touches (a comment's status), never the whole row.
function seenFields(entry: CatalogEntry, record: UnknownRecord, body: UnknownRecord): UnknownRecord {
  const fields = new Set<string>([...Object.keys(body).map((key) => readBodyFieldName(entry, key)), ...(entry.kind === "create" ? [] : (entry.read?.watch ?? []))]);
  if (entry.kind !== "create" && (fields.size === 0 || (entry.kind === "delete" && !entry.read?.watch))) for (const key of Object.keys(record)) if (!NOISE.has(key)) fields.add(key);
  return Object.fromEntries([...fields].filter((key) => readFieldAt(record, key) !== undefined).map((key) => [key, readFieldAt(record, key)]));
}

const LIST_FORMAT = new Intl.ListFormat("en-GB");
// Only the reporter's own app shows them a ticket, and a ticket logged in the hub or imported belongs to no reporter there.
function warnAboutReporter(entry: CatalogEntry, body: UnknownRecord, record: UnknownRecord | null): Sentence[] {
  if (entry.id === "tickets_create") return [say`The reporter cannot see this ticket or its replies in their own system. Tell them yourself.`];
  const isPublicReply = entry.id === "tickets_comment_add" && body.visibility === "public";
  const isTicketMove = ["tickets_comment_add", "tickets_update"].includes(entry.id);
  const moves = (field: string, recordField = field) => isTicketMove && body[field] !== undefined && body[field] !== record?.[recordField];
  const movesStatus = moves("status");
  // Picking up an Open ticket also makes it In progress.
  const startsWork = entry.id === "tickets_pickup" && record?.status === "open";
  if (canReporterSeeTicket(record?.reporterExternalId)) {
    // An internal comment stays hidden, but these show on the reporter's own page of the ticket.
    const seen = [isPublicReply && "this reply", (movesStatus || startsWork) && "the new status", (entry.id === "tickets_pickup" || moves("assignee_id", "assigneeId")) && "who has the ticket", moves("priority") && "the new priority", moves("type") && "the new type"].filter((part) => typeof part === "string");
    return seen.length ? [say`Public: the reporter sees ${own(LIST_FORMAT.format(seen))} in their system.`] : [];
  }
  if (!isPublicReply && !movesStatus) return [];
  const what = [isPublicReply ? "this reply" : "", movesStatus ? "the new status" : ""].filter(Boolean).join(" or ");
  const waiting = movesStatus && body.status === "waiting_reporter" ? " Waiting Reporter will wait for an answer they do not know about." : "";
  return [say`The reporter cannot see ${own(what)} in their own system: this ticket is not linked to their account there. Contact them directly.${own(waiting)}`];
}

const RECORD_NAME_FIELDS = ["code", "title", "name", "nickname", "vendor", "username", "invoiceNo", "body"];
// What to call the record beside its id, skipping a name that only repeats the id the card already shows.
const recordName = (record: UnknownRecord | null, label: string): Sentence => {
  if (!record) return say``;
  const key = RECORD_NAME_FIELDS.find((name) => typeof record[name] === "string" && record[name] && asText(record[name]) !== label);
  // A long name is left out rather than cut; the values below are always whole.
  return key && asText(record[key]).length <= 200 ? say` ${asText(record[key])}` : say``;
};

// The child rows on file for an entry in CHILD_LISTS (invoice lines are a separate list in the billing read).
async function childrenOnFile(deps: ActionDeps, entry: CatalogEntry, params: Record<string, string>, record: UnknownRecord | null): Promise<unknown[] | null> {
  const spec = CHILD_LISTS[entry.id];
  if (!spec) return null;
  if (entry.id !== "billing_invoice_update") return Array.isArray(record?.[spec.field]) ? (record?.[spec.field] as unknown[]) : [];
  const reply = await deps.read("/api/v1/dev/billing");
  if (reply.status !== 200) return null;
  return asRecordList(asRecord(reply.body).invoiceLines).filter((line) => asText(line.invoiceId) === params.id);
}

// The invoice's lines come back in the billing reply's own invoiceLines list, so they are hung on the record
// the card reads from: without this a line change would show as "lines: (none)".
function hangChildren(entry: CatalogEntry, record: UnknownRecord | null, onFile: readonly unknown[] | null): UnknownRecord | null {
  const spec = CHILD_LISTS[entry.id];
  if (!record || !spec || !onFile || Array.isArray(record[spec.field])) return record;
  return { ...record, [spec.field]: [...onFile] };
}

export type ProposeOutcome =
  | { ok: true; confirmationId: string; action: string; tier: Tier; target: string; summary: string; before: UnknownRecord | null; after: UnknownRecord | "deleted"; warnings: string[]; expiresInMinutes: number; approval: "chat" | "in_app" }
  | { ok: false; text: string; status: number; target: string };

type ProposeExtras = { lines?: Sentence[] };

// Generic, catalog-driven; writes NO business data (only the proposal row, which lapses after ACTION_TTL_MS).
export async function proposeChange(deps: ActionDeps, actionId: unknown, rawTarget: unknown, changes: unknown, extras: ProposeExtras = {}): Promise<ProposeOutcome> {
  const id = asText(actionId).trim();
  const refuse = (text: string, status: number, target = `${id.slice(0, 60)}:propose`): ProposeOutcome => ({ ok: false, text, status, target });
  const entry = catalogEntry(id);
  if (!entry) return refuse(`Unknown action "${clip(id, 60)}". Call list_write_actions for the ones you can use.`, 400);
  const switchOff = switchRefusal(entry, await deps.store.switches());
  if (switchOff) return refuse(switchOff, 403);
  if (!holdsNeeds(deps.perms, entry.needs)) return refuse(`Not available to your role: ${entry.id} needs the ${(entry.needs ?? []).map((group) => group.join(" + ")).join(" or ")} permission in the hub.`, 403);
  const target = parseTarget(entry, rawTarget);
  if ("error" in target) return refuse(target.error, 400);
  const targetName = `${entry.id}:${target.label}`;
  const checked = checkChanges(entry, changes);
  if (!checked.ok) return refuse(checked.message, 400, targetName);
  const path = fillPath(entry, target.params);
  if (!path) return refuse(`That target is not a valid ${paramNames(entry.path).join(" / ")} for ${entry.id}.`, 400, targetName);
  const neverDelete = neverDeleteRefusal(entry.method, path, checked.body);
  if (neverDelete) return refuse(neverDelete, 403, targetName);
  const neverRoles = neverRolesRefusal(path, checked.body);
  if (neverRoles) return refuse(neverRoles, 403, targetName);

  const beforeRead = await readRecord(deps, entry, target);
  if (!beforeRead.ok) return refuse(beforeRead.text, beforeRead.status, targetName);
  let record = beforeRead.record;
  const onFile = await childrenOnFile(deps, entry, target.params, record);
  const kept = keepChildren(entry.id, checked.body, onFile);
  if (!kept.ok) return refuse(kept.refusal, 403, targetName);
  record = hangChildren(entry, record, onFile);
  const body = kept.body;
  const missingFields = missingWholeRecordFields(entry, body, record);
  if (missingFields) return refuse(missingFields, 400, targetName);
  const valueProblem = await findValueProblem(entry, target.params, body, record, deps.read, deps.userId);
  if (valueProblem) return refuse(`Not proposed: ${valueProblem}`, 400, targetName);
  const reach = describeReach(entry, target.params, body, record);
  const effects = await describeInvoiceEffects(entry, target.params, body, deps.read);
  if (!effects.ok) return refuse("Not proposed: the hub could not read the linked charge just now, so the card could not say what else would change. Try again in a minute.", effects.status, targetName);
  const words = await loadCardWords(entry, body, record, deps.read);
  const valueOf = (key: string, fieldValue: unknown): CardValue => (fieldValue === undefined ? undefined : words.show(key, fieldValue)) ?? readCardValue(fieldValue);
  const targetWords = nameTarget(entry, recordIds(entry, target.params), record);
  const rows: CardRow[] = reach.lines.map((note) => ({ note }));
  let before: UnknownRecord | null = null;
  let after: UnknownRecord | "deleted";
  if (entry.kind === "delete") {
    // What is deleted is the whole record; a field too long to show is named with its length (it is not a value being set).
    before = record ? Object.fromEntries(Object.entries(seenFields(entry, record, {})).map(([key, previousValue]) => [key, unshowable(key, previousValue) ? `(${showValue(previousValue).length} characters, deleted with the record)` : previousValue])) : null;
    after = "deleted";
    rows.push({ note: say`Delete ${targetWords}: it will be gone for good.` });
  } else if (entry.kind === "create") {
    after = body;
    // A new row can still move a field of the record it hangs on (a comment that resolves its ticket): that field's real before is shown.
    for (const [key, fieldValue] of Object.entries(body)) {
      const previousValue = readFieldAt(record, readBodyFieldName(entry, key));
      if (previousValue === undefined) {
        rows.push({ label: words.labelOf(key), before: readCardValue(undefined), after: valueOf(key, fieldValue) });
        continue;
      }
      if (isSameValue(previousValue, fieldValue)) continue;
      before = { ...(before ?? {}), [key]: previousValue };
      rows.push({ label: words.labelOf(key), before: valueOf(key, previousValue), after: valueOf(key, fieldValue) });
    }
  } else {
    before = {};
    after = {};
    const shownFields = new Set<string>();
    for (const [key, fieldValue] of Object.entries(body)) {
      const field = readBodyFieldName(entry, key);
      const previousValue = record ? readFieldAt(record, field) : undefined;
      if (record && isSameValue(previousValue, fieldValue)) continue;
      shownFields.add(field);
      before[key] = previousValue ?? null;
      after[key] = fieldValue;
      rows.push({ label: words.labelOf(key), before: record ? valueOf(key, previousValue) : { blank: "not readable before" }, after: valueOf(key, fieldValue) });
    }
    if (entry.kind === "update" && Object.keys(body).length && !shownFields.size) return refuse(`Nothing to change: ${entityLabel(entry)} ${target.label} already has those values.`, 400, targetName);
    // An action's new values come from the route's own rule, so the card names the record as it stands for the person to judge it against.
    if (entry.kind === "action" && record) {
      for (const watched of entry.read?.watch ?? []) {
        const nowValue = readFieldAt(record, watched);
        if (nowValue !== undefined && !shownFields.has(watched)) rows.push({ label: words.labelOf(watched), now: valueOf(watched, nowValue) });
      }
    }
    if (entry.kind === "action") rows.unshift({ note: say`${own(reach.verb.replace(/^./, (first) => first.toUpperCase()))} ${targetWords}.` });
  }
  // A value the change leaves as it is has no line on the card, so its length does not matter.
  const shownValues: [string, unknown][] = [...Object.entries(after === "deleted" ? body : after), ...Object.entries(before ?? {}).map(([key, previousValue]): [string, unknown] => [`${key} (now)`, previousValue])];
  for (const [key, fieldValue] of shownValues) {
    const tooBig = unshowable(key, fieldValue);
    if (tooBig) return refuse(`Not proposed: ${tooBig}`, 400, targetName);
  }
  const warnings: Sentence[] = [...reach.warnings, ...warnAboutReporter(entry, body, record)];
  if (entry.openWorld) warnings.push(say`This reaches a service outside the hub.`);
  if (entry.tier === "high") {
    warnings.push(say`High risk: confirming in the chat does not carry it out. The person approves it in the hub (AI Connector > Waiting for your approval) within ${own(String(APPROVAL_TTL_MS / 3_600_000))} hours.`);
  }
  const card: CardRow[] = [
    { note: say`${own(entry.summary)} As ${deps.userName}.` },
    { note: say`Action: ${own(entry.id)} (${own(entry.tier)} risk). Target: ${targetWords}.` },
    ...(extras.lines ?? []).map((note) => ({ note })),
    ...rows,
    ...[...effects.lines, ...describeTakeover(body, record, words)].map((note) => ({ note })),
  ];
  const summary = renderCardText(card);

  const confirmationId = newActionId();
  const now = nowMsOf(deps);
  // What the record looked like, to refuse the write if someone else moved any of it before the person said yes.
  const seenNow = record ? seenFields(entry, record, body) : null;
  const seen = seenNow && Object.keys(seenNow).length ? seenNow : null;
  await deps.store.create({
    id: confirmationId,
    tokenId: deps.tokenId,
    userId: deps.userId,
    kind: entry.id,
    tier: storableTier(entry),
    // before / after ride along whole, for the approval screen.
    payload: { cardFormat: CARD_FORMAT, card, warnings, path, params: target.params, label: target.label, body, before, after, ...(effects.lines.length ? { effects: effects.lines } : {}), ...(seen ? { seen } : {}) },
    summary,
    expiresAt: new Date(now + ACTION_TTL_MS).toISOString(),
  });
  return { ok: true, confirmationId, action: entry.id, tier: entry.tier, target: targetName, summary, before, after, warnings: warnings.map(renderSentence), expiresInMinutes: ACTION_TTL_MS / 60_000, approval: entry.tier === "high" ? "in_app" : "chat" };
}

const SECRET_FIELD = /password|secret|token|api_?key/i;

// Every level, arrays included: a password nested in { user: { password } } or [{ token }] is hidden too.
export function redactDeep(node: unknown, depth = 0): unknown {
  if (depth > 40) return null;
  if (Array.isArray(node)) return node.map((element) => redactDeep(element, depth + 1));
  if (node && typeof node === "object") {
    return Object.fromEntries(Object.entries(node as UnknownRecord).map(([key, child]) => [key, SECRET_FIELD.test(key) ? "(not shown: see the hub)" : redactDeep(child, depth + 1)]));
  }
  return node;
}

export const redactedReply = (body: unknown): UnknownRecord => asRecord(redactDeep(asRecord(body)));

const UNKNOWN_OUTCOME = "It is not known whether this was saved.";
// Sent to the hub, then an error or no answer: some of it may be there. 501 means the hub never started.
export const isUnknownOutcome = (status: number): boolean => status >= 500 && status !== 501;
// A failed Meet link leaves nothing in the hub to open and check.
const mayBeSaved = (entry: CatalogEntry, status: number): boolean => entry.id !== "meetings_meet_link" && isUnknownOutcome(status);
const describeUnknown = (targetName: string): string => `${UNKNOWN_OUTCOME} Open the ${targetName} in the hub and check before trying again.`;

function describeWrite(entry: CatalogEntry, entryParams: Readonly<Record<string, string>>, reply: Reply): { ok: boolean; text: string } {
  const ids = recordIds(entry, entryParams);
  if (reply.status >= 200 && reply.status < 300) {
    const created = asRecord(reply.body);
    const createdName = asText(created.code ?? created.id ?? asRecord(created[entry.entity]).id);
    // The link is kept in the answer, so a second yes still gives it.
    const link = entry.id === "meetings_meet_link" ? ` Link: ${asText(created.url)}` : "";
    return { ok: true, text: `Done: ${entry.id} on ${renderSentence(nameTarget(entry, entry.kind === "create" && createdName ? createdName : ids, null))}.${link}` };
  }
  if (reply.status === 401 || reply.status === 403) return { ok: false, text: `Not done - the hub refused: ${readErrorText(reply.body, reply.status)}` };
  if (reply.status === 404) return { ok: false, text: `Not done - ${renderSentence(nameTarget(entry, ids, null))} was not found.` };
  if (reply.status === 501) return { ok: false, text: "Not done - this is not set up in the hub yet." };
  if (mayBeSaved(entry, reply.status)) return { ok: false, text: describeUnknown(renderSentence(nameTarget(entry, ids, null))) };
  if (reply.status >= 500) return { ok: false, text: "Not done - Google Meet did not give a link. Try again, or paste a link of your own." };
  const clash = describeClash(reply.body);
  if (clash) return { ok: false, text: `Not done - ${clash}` };
  return { ok: false, text: `Not done - the hub answered: ${readErrorText(reply.body, reply.status)}` };
}

// What a yes, or a cancel, on a proposal that is no longer open is told. Nothing runs a second time. A proposal that
// belongs to someone else gets the same answer as one that does not exist.
async function describeEnd(deps: ActionDeps, confirmationId: string, target: string, nowIso: string): Promise<Outcome> {
  const answer = (text: string, status: number, details?: UnknownRecord): Outcome => ({ ok: status < 300, text, status, target, ...(details ? { details } : {}) });
  const end = await deps.store.readEnd(confirmationId, deps.tokenId, deps.userId, nowIso);
  if (!end) return answer("The IT Hub has no such confirmation from you in this AI app. Nothing was done.", 404);
  const action = `This action (${end.kind})`;
  if (end.isCancelled) return answer(end.wasWaiting ? `${action} was cancelled or rejected before it was approved. Nothing was changed.` : `${action} was cancelled. Nothing was changed.`, 409);
  if (end.isUsed) {
    if (end.resultStatus === null) return answer(`${action} was already started and its result is not in yet. Check the record in the hub before trying again.`, 409);
    if (end.resultStatus < 300) return answer(`${action} was already carried out and was not done again. The result was: ${end.resultText}`, 200, { alreadyDone: true });
    return answer(`${action} was already tried and was not tried again. The result was: ${end.resultText}`, 409);
  }
  if (end.isExpired) return answer(`${action} was not done: it lapsed after ${end.wasWaiting ? `${APPROVAL_TTL_MS / 3_600_000} hours without an approval` : `${ACTION_TTL_MS / 60_000} minutes`}. Nothing was changed. Propose it again if the person still wants it.`, 410);
  return answer(`${action} could not be sent just now. Nothing was changed. Propose it again.`, 404);
}

export async function confirmAction(deps: ActionDeps, raw: unknown): Promise<Outcome> {
  const confirmationId = asText(raw).trim();
  let target = `confirm:${confirmationId.slice(0, 40)}`;
  const fail = (text: string, status: number): Outcome => ({ ok: false, text, status, target });
  if (!ACTION_ID.test(confirmationId)) return fail("Give the confirmationId from propose_change or a propose_… tool.", 400);
  const now = nowMsOf(deps);
  const nowIso = new Date(now).toISOString();
  // A refusal here ends the proposal, so a second yes hears the same reason.
  const refuse = async (text: string, status: number): Promise<Outcome> => {
    await deps.store.finish(confirmationId, status, text);
    return fail(text, status);
  };
  const pending = await deps.store.peek(confirmationId, deps.tokenId, deps.userId, nowIso);
  if (!pending) {
    const switches = await deps.store.switches();
    return switches.main ? describeEnd(deps, confirmationId, target, nowIso) : fail(MAIN_SWITCH_OFF, 403);
  }
  const entry = catalogEntry(pending.kind);
  if (!entry || entry.tier === "excluded") return refuse("Not done - that action is not in the AI connector's write catalog.", 400);
  // A proposal made before the rule, or a row changed in the database, is refused again here.
  const neverDelete = isDeleteEntry(entry) ? `Not done: ${NEVER_DELETE_REASON}.` : neverDeleteRefusal(entry.method, asText(pending.payload.path), pending.payload.body);
  if (neverDelete) return refuse(neverDelete, 403);
  const neverRoles = neverRolesRefusal(asText(pending.payload.path), pending.payload.body);
  if (neverRoles) return refuse(neverRoles, 403);
  const outdated = outdatedRefusal(entry, pending);
  if (outdated) return refuse(outdated, 400);
  const label = asText(pending.payload.label);
  target = `${entry.id}:${label}`;
  const switchOff = switchRefusal(entry, await deps.store.switches());
  if (switchOff) return fail(switchOff, 403);
  if (!holdsNeeds(deps.perms, entry.needs)) return fail(`Not available to your role: ${entry.id} needs a permission you no longer have.`, 403);

  // High risk is never carried out from the chat: it waits for the person's own click in the hub. No code or phrase
  // comes back here, so the AI app cannot approve it on its own.
  if (entry.tier === "high") {
    const until = new Date(now + APPROVAL_TTL_MS).toISOString();
    if (!pending.firstConfirmedAt) {
      // Lost to a cancel, an expiry or a second confirm in the same instant: say so, never "go and approve it".
      if (!(await deps.store.markAwaiting(confirmationId, deps.tokenId, deps.userId, nowIso, until))) return describeEnd(deps, confirmationId, target, nowIso);
      await deps.audit({
        entity: entry.entity,
        entityId: label,
        action: "ai_proposed",
        before: null,
        after: { actionId: entry.id, confirmationId, waitingUntil: until },
        note: `AI connector proposed ${entry.id} (high risk); waiting for approval in the hub`,
      });
    }
    return {
      ok: true,
      status: 202,
      target,
      text: `Not done yet, and nothing was changed: ${entry.id} is high risk, so it is never carried out from the chat. ${deps.userName} must open the hub (${deps.origin}${APPROVALS_PAGE}: AI Connector > Waiting for your approval) and click Approve within ${APPROVAL_TTL_MS / 3_600_000} hours. Reject, or letting it lapse, changes nothing.`,
      details: { awaitingApproval: true, where: `${deps.origin}${APPROVALS_PAGE}` },
    };
  }

  const claimed = await claimProposal(deps, confirmationId, { by: "connector", tokenId: deps.tokenId }, now);
  if (!claimed.ok) return claimed.reason === "gone" ? describeEnd(deps, confirmationId, target, nowIso) : fail(claimed.text, claimed.status);
  return runClaimed(deps, confirmationId, entry, claimed.row, now, `AI connector: ${entry.id}, confirmation ${confirmationId}`);
}

// A proposal stored before its action was narrowed is refused before it is claimed or logged as approved.
// Raised when the card's own rules change: a proposal shown under older rules is proposed again, never approved.
export const CARD_FORMAT = 2;

function outdatedRefusal(entry: CatalogEntry, pending: PendingRow): string | null {
  const checked = checkChanges(entry, asRecord(pending.payload.body));
  if (!checked.ok) return `Not done: the AI connector no longer offers this change, so do it in the hub. ${checked.message}`;
  return pending.payload.cardFormat === CARD_FORMAT ? null : "Not done: this was prepared before the approval card changed. Ask the AI app to propose it again.";
}

async function claimProposal(deps: ActionDeps, confirmationId: string, mode: ClaimMode, now: number): Promise<{ ok: true; row: PendingRow } | { ok: false; reason: "gone" | "down"; text: string; status: number }> {
  try {
    const claim = await deps.store.claim(confirmationId, deps.userId, mode, new Date(now).toISOString());
    return claim.ok ? claim : { ok: false, reason: "gone", text: "", status: 404 };
  } catch (error) {
    console.error("[mcp] claim failed:", error);
    return { ok: false, reason: "down", text: "Not done - the AI connector could not reach its records just now. Try again in a minute.", status: 503 };
  }
}

// Runs a proposal already claimed (by the connector, or by the person's Approve in the hub) and keeps what it answered.
async function runClaimed(deps: ActionDeps, confirmationId: string, entry: CatalogEntry, claimed: PendingRow, now: number, note: string): Promise<Outcome> {
  const outcome = await carryOut(deps, confirmationId, entry, claimed, now, note);
  await deps.store.finish(confirmationId, outcome.status, outcome.text);
  return outcome;
}

// The one call.
async function carryOut(deps: ActionDeps, confirmationId: string, entry: CatalogEntry, claimed: PendingRow, now: number, note: string): Promise<Outcome> {
  const label = asText(claimed.payload.label);
  const target = `${entry.id}:${label}`;
  const fail = (text: string, status: number): Outcome => ({ ok: false, text, status, target });
  const params = Object.fromEntries(Object.entries(asRecord(claimed.payload.params)).map(([key, paramValue]) => [key, asText(paramValue)]));
  const body = asRecord(claimed.payload.body);
  const path = fillPath(entry, params);
  if (!path || path !== asText(claimed.payload.path) || !checkChanges(entry, body).ok) {
    return fail("Not done - the request was blocked by the AI connector's write fence.", 400);
  }

  const targetOf: Target = { params, label };
  let before: UnknownRecord | null = null;
  const seenAtProposal = asRecord(claimed.payload.seen);
  if (entry.read && (entry.kind !== "create" || Object.keys(seenAtProposal).length > 0)) {
    const fresh = await readRecord(deps, entry, targetOf);
    if (!fresh.ok) {
      // Nothing was sent yet, so a server error here must not be kept as "not known if it was saved".
      return fail(`Not done - ${fresh.text}`, isUnknownOutcome(fresh.status) ? 424 : fresh.status);
    }
    const onFileNow = await childrenOnFile(deps, entry, params, fresh.record);
    const keptNow = keepChildren(entry.id, body, onFileNow);
    if (!keptNow.ok || !isSameValue(keptNow.body, body)) {
      return fail(keptNow.ok ? `Not done: ${NEVER_DELETE_REASON} (rows were added since the proposal; propose it again).` : keptNow.refusal, 403);
    }
    const freshRecord = hangChildren(entry, fresh.record, onFileNow);
    before = freshRecord ? seenFields(entry, freshRecord, body) : null;
    const changed = Object.keys(seenAtProposal).filter((key) => !isSameValue(seenAtProposal[key], readFieldAt(freshRecord, key)));
    if (changed.length) {
      return fail(`Not done - ${entityLabel(entry)} ${label} was changed by someone since the summary was shown (${changed.join(", ")}). Look at it again and propose the change again.`, 409);
    }
  }

  if (Array.isArray(claimed.payload.effects)) {
    const effectsNow = await describeInvoiceEffects(entry, params, body, deps.read);
    if (!effectsNow.ok) return fail("Not done - the hub could not read the linked charge just now. Nothing was changed. Propose it again.", 424);
    if (!isSameValue(effectsNow.lines, claimed.payload.effects)) return fail("Not done - the linked charge was changed by someone since the summary was shown. Look at it again and propose the change again.", 409);
  }

  let writeReply: Reply;
  try {
    writeReply = await deps.write(confirmationId, { method: entry.method, path, body });
  } catch (error) {
    writeReply = { status: 502, body: { error: error instanceof Error ? error.message : String(error) } };
  }
  const written = describeWrite(entry, params, writeReply);
  if (!written.ok) {
    if (mayBeSaved(entry, writeReply.status)) {
      console.error(`[mcp] ${entry.id} ended with ${writeReply.status}:`, readErrorText(writeReply.body, writeReply.status).slice(0, 500));
      await deps.audit({ entity: entry.entity, entityId: label, action: "ai_outcome_unknown", before: null, after: { actionId: entry.id, confirmationId, responseStatus: writeReply.status }, note: `AI connector sent ${entry.id}; it is not known whether it was saved` });
    }
    return { ok: false, text: written.text, status: writeReply.status, target };
  }

  let after: UnknownRecord | "deleted" = "deleted";
  if (entry.kind === "create") after = redactedReply(writeReply.body);
  else if (entry.kind !== "delete" && entry.read) {
    // It is saved by now, so a failed read here must not turn the answer into anything else.
    const reread = await readRecord(deps, entry, targetOf).catch(() => ({ ok: false as const }));
    after = reread.ok && reread.record ? seenFields(entry, reread.record, body) : redactedReply(writeReply.body);
  } else if (entry.kind !== "delete") after = { ...body, reply: redactedReply(writeReply.body) };
  // A create's audit row names the record the route made, not "new"; without an id in the reply, the status says what the route answered.
  // A create under a target (a comment on a ticket) keeps naming the target, and the new id rides along in after.
  const createdId = entry.kind === "create" ? createdIdOf(writeReply.body) : null;
  const ownRecord = paramNames(entry.path).length === 0;
  const trail = { confirmationId, actionId: entry.id, ...(entry.kind === "create" ? { responseStatus: writeReply.status, ...(createdId ? { createdId } : {}) } : {}) };
  await deps.audit({
    entity: entry.entity,
    entityId: ownRecord && createdId ? createdId : label,
    action: entry.id,
    before,
    after: after === "deleted" ? { deleted: true, ...trail } : { ...after, ...trail },
    note,
  });
  return { ok: true, text: written.text, status: writeReply.status, target, details: { action: entry.id, tier: entry.tier, before, after, routeReply: redactedReply(writeReply.body) } };
}

// The person's Approve in the hub's own screen (their normal session, never the connector token): only the person who
// proposed it, only while it waits, once. The write goes through the route as them, with the same stale check.
export async function approveAction(deps: ActionDeps, raw: unknown): Promise<Outcome> {
  const confirmationId = asText(raw).trim();
  const fail = (text: string, status: number): Outcome => ({ ok: false, text, status, target: `approve:${confirmationId.slice(0, 40)}` });
  if (!ACTION_ID.test(confirmationId)) return fail("Unknown AI action.", 400);
  const now = nowMsOf(deps);
  const pending = await deps.store.peekAwaiting(confirmationId, deps.userId, new Date(now).toISOString());
  const gone = "This AI action is not waiting for your approval: it was already approved or rejected, it lapsed, or someone else proposed it.";
  if (!pending) return fail(gone, 404);
  const entry = catalogEntry(pending.kind);
  if (!entry || entry.tier !== "high") return fail("This action is not one that can be approved here.", 400);
  const neverDelete = isDeleteEntry(entry) ? `Not done: ${NEVER_DELETE_REASON}.` : neverDeleteRefusal(entry.method, asText(pending.payload.path), pending.payload.body);
  if (neverDelete) return fail(neverDelete, 403);
  const neverRoles = neverRolesRefusal(asText(pending.payload.path), pending.payload.body);
  if (neverRoles) return fail(neverRoles, 403);
  const outdated = outdatedRefusal(entry, pending);
  if (outdated) return fail(outdated, 400);
  const switchOff = switchRefusal(entry, await deps.store.switches());
  if (switchOff) return fail(switchOff, 403);
  if (!holdsNeeds(deps.perms, entry.needs)) return fail(`You no longer have the permission ${entry.id} needs.`, 403);
  const claimed = await claimProposal(deps, confirmationId, { by: "app" }, now);
  if (!claimed.ok) return fail(claimed.reason === "gone" ? gone : claimed.text, claimed.status);
  const label = asText(claimed.row.payload.label);
  await deps.audit({ entity: entry.entity, entityId: label, action: "ai_approved", before: null, after: { actionId: entry.id, confirmationId }, note: `Approved in the hub by ${deps.userName}` });
  return runClaimed(deps, confirmationId, entry, claimed.row, now, `AI connector proposal ${confirmationId} (${entry.id}), approved in the hub by ${deps.userName}`);
}

export async function rejectAction(deps: ActionDeps, raw: unknown): Promise<Outcome> {
  const confirmationId = asText(raw).trim();
  const target = `reject:${confirmationId.slice(0, 40)}`;
  if (!ACTION_ID.test(confirmationId)) return { ok: false, text: "Unknown AI action.", status: 400, target };
  const rejected = await deps.store.reject(confirmationId, deps.userId, new Date(nowMsOf(deps)).toISOString());
  if (!rejected) return { ok: false, text: "This AI action is not waiting for your approval.", status: 404, target };
  const entry = catalogEntry(rejected.kind);
  await deps.audit({ entity: entry?.entity ?? "ai_action", entityId: confirmationId, action: "ai_rejected", before: null, after: { actionId: rejected.kind, confirmationId }, note: `Rejected in the hub by ${deps.userName}; nothing was changed` });
  return { ok: true, text: "Rejected. Nothing was changed.", status: 200, target };
}

const ID_KEYS = ["code", "id", "key"] as const;

// Create routes answer in a few shapes: { code }, { id }, { ids: [..] } (a repeating meeting) or the record under a name ({ ticket: { code } }).
export function createdIdOf(replyBody: unknown): string | null {
  const reply = asRecord(replyBody);
  for (const key of ID_KEYS) {
    const value = reply[key];
    if ((typeof value === "string" && value) || typeof value === "number") return String(value);
  }
  if (Array.isArray(reply.ids) && reply.ids.length) return reply.ids.map((replyId) => asText(replyId)).join(",");
  for (const nested of Object.values(reply)) {
    if (!nested || typeof nested !== "object" || Array.isArray(nested)) continue;
    const found = createdIdOf(Object.fromEntries(ID_KEYS.map((key) => [key, asRecord(nested)[key]])));
    if (found) return found;
  }
  return null;
}

export async function cancelAction(deps: ActionDeps, raw: unknown): Promise<Outcome> {
  const confirmationId = asText(raw).trim();
  const target = `cancel:${confirmationId.slice(0, 40)}`;
  if (!ACTION_ID.test(confirmationId)) return { ok: false, text: "Give the confirmationId from propose_change or a propose_… tool.", status: 400, target };
  const nowIso = new Date(nowMsOf(deps)).toISOString();
  if (await deps.store.cancel(confirmationId, deps.tokenId, deps.userId, nowIso)) return { ok: true, text: "Cancelled. Nothing was changed.", status: 200, target };
  const end = await describeEnd(deps, confirmationId, target, nowIso);
  return { ok: false, text: `Nothing to cancel. ${end.text}`, status: end.ok ? 409 : end.status, target };
}

export const canActAtAll = (perms: readonly string[], switches: WriteSwitches): boolean => WRITE_CATALOG.some((entry) => mayAct(entry, perms, switches));

const describeNeeds = (entry: CatalogEntry) => (entry.needs ? entry.needs.map((group) => group.join(" + ")).join(" or ") : "any signed-in person");

// What this person can do now: their permissions and the switches; the modules that are off say which switch to ask for.
// For whoami: how much the AI may change for this person right now. list_write_actions has each action.
export function describeActionState(perms: readonly string[], switches: WriteSwitches): UnknownRecord {
  const permitted = WRITE_CATALOG.filter((entry) => entry.tier !== "excluded" && holdsNeeds(perms, entry.needs));
  const isOn = (module: string) => switches.main && switches.modules[module] === true;
  return {
    allowed: permitted.filter((entry) => mayAct(entry, perms, switches)).length,
    modules: [...new Set(permitted.map((entry) => entry.module))].map((module) => ({ module: moduleName(module), on: isOn(module) })),
    highRisk: switches.main && switches.high ? "On: each one waits for the person's Approve in the hub." : "Off.",
    more: "list_write_actions names every action allowed now and which switch the others need.",
  };
}

export function listWriteActions(perms: readonly string[], switches: WriteSwitches, module: unknown, wrapperFor: Record<string, string>): UnknownRecord {
  const wanted = asText(module).trim();
  if (wanted && !WRITE_MODULES.includes(wanted)) return { error: `Unknown module "${clip(wanted, 40)}". Modules: ${WRITE_MODULES.join(", ")}.` };
  const modules = wanted ? [wanted] : [...WRITE_MODULES];
  const actions = WRITE_CATALOG.filter((entry) => modules.includes(entry.module) && mayAct(entry, perms, switches)).map((entry) => ({
    action_id: entry.id,
    module: entry.module,
    tier: entry.tier,
    what: entry.summary,
    method: entry.method,
    target: paramNames(entry.path),
    fields: Object.fromEntries(Object.entries(entry.body ?? {}).map(([key, spec]) => [key, describeField(spec)])),
    ...(wrapperFor[entry.id] ? { tool: wrapperFor[entry.id] } : {}),
  }));
  const switchedOff = modules
    .map((name) => ({ module: name, label: MODULE_LABELS[name] ?? name, entries: WRITE_CATALOG.filter((entry) => entry.module === name && entry.tier !== "excluded" && holdsNeeds(perms, entry.needs)) }))
    .filter((group) => group.entries.length && group.entries.every((entry) => !mayAct(entry, perms, switches)))
    .map((group) => ({ module: group.module, label: group.label, ask: group.entries.map((entry) => switchRefusal(entry, switches)).find(Boolean) }));
  const notPermitted = WRITE_CATALOG.filter((entry) => modules.includes(entry.module) && entry.tier !== "excluded" && !holdsNeeds(perms, entry.needs)).map((entry) => ({ action_id: entry.id, needs: describeNeeds(entry) }));
  return {
    actions,
    switchedOff,
    notPermitted: notPermitted.slice(0, 60),
    how: "Use a propose_… tool when one fits, otherwise propose_change {action_id, target, changes}. Nothing changes until the person says yes and you call confirm_action. A high-risk action is never carried out from the chat: after confirm_action it waits for the person's Approve in the hub.",
    limits: { perDay: "no limit", confirmMinutes: ACTION_TTL_MS / 60_000 },
  };
}
