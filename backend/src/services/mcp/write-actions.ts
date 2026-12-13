// Write actions: propose_change reads the record as the person and stores a proposal; confirm_action makes ONE in-process call
// to the hub's own route AS the person, so the route's need(...) and record checks run again. The catalog (write-catalog.ts) says
// which routes exist and how risky they are. The fence (arm / take) lives here so dev-auth.ts can load it with no other runtime imports.
import type { McpDb } from "./db";
import { takeSlots } from "./store.ts";
import type { AuditActor } from "../audit/audit-core.ts";

import { asRecord, asText, type UnknownRecord } from "./coerce.ts";
import { MALAYSIA_UTC_OFFSET_MS } from "../malaysia-time.ts";
import {
  catalogEntry,
  checkChanges,
  fillPath,
  fillReadPath,
  HIGH_SWITCH,
  holdsNeeds,
  mayAct,
  MODULE_LABELS,
  moduleSwitchKey,
  NO_WRITE_SWITCHES,
  paramNames,
  switchRefusal,
  WRITE_CATALOG,
  WRITE_MODULES,
  writableEntryFor,
  type CatalogEntry,
  type Tier,
  type WriteSwitches,
} from "./write-catalog.ts";

export const ACTION_TTL_MS = 10 * 60 * 1000;
export const MAIN_SWITCH = "actions_enabled";
export const SWITCH_KEYS: readonly string[] = [MAIN_SWITCH, HIGH_SWITCH, ...WRITE_MODULES.map(moduleSwitchKey)];

// The one daily rule for confirmed writes, per person per Malaysia day; high-risk ones also count toward the total.
export const WRITE_LIMITS = { normal: 30, high: 10 } as const;

export function dailyLimitRefusal(tier: Tier, confirmed: { total: number; high: number }): string | null {
  if (confirmed.total >= WRITE_LIMITS.normal) return `You have reached today's limit of ${WRITE_LIMITS.normal} AI actions. Do it in the hub instead, or try again tomorrow.`;
  if (tier === "high" && confirmed.high >= WRITE_LIMITS.high) return `You have reached today's limit of ${WRITE_LIMITS.high} high-risk AI actions. Do it in the hub instead, or try again tomorrow.`;
  return null;
}

// The day's write slots for one confirm, taken in one statement just before the write (store.ts takeSlots), so two
// confirms at once cannot both pass the last slot. High risk takes its own slot first, then one of the 30.
export function writeSlots(userId: number, tier: Tier, nowMs: number): { key: string; limit: number; ttlMs: number }[] {
  const day = new Date(nowMs + MALAYSIA_UTC_OFFSET_MS).toISOString().slice(0, 10);
  const total = { key: `write:u${userId}:day:${day}`, limit: WRITE_LIMITS.normal, ttlMs: 2 * 86_400_000 };
  return tier === "high" ? [{ key: `write-high:u${userId}:day:${day}`, limit: WRITE_LIMITS.high, ttlMs: 2 * 86_400_000 }, total] : [total];
}

export function writeSlotRefusal(tier: Tier, fullIndex: number): string | null {
  if (fullIndex < 0) return null;
  return tier === "high" && fullIndex === 0 ? dailyLimitRefusal("high", { total: 0, high: WRITE_LIMITS.high }) : dailyLimitRefusal("normal", { total: WRITE_LIMITS.normal, high: 0 });
}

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

export type PendingRow = { kind: string; tier: Tier; payload: UnknownRecord; summary: string; firstConfirmedAt: string | null };

export interface ActionStore {
  switches(): Promise<WriteSwitches>;
  confirmedSince(userId: number, sinceIso: string): Promise<{ total: number; high: number }>;
  // -1 when every slot was taken, else the index of the full one (writeSlots order).
  takeWriteSlots(slots: { key: string; limit: number; ttlMs: number }[]): Promise<number>;
  create(action: { id: string; tokenId: string; userId: number; kind: string; tier: Tier; payload: UnknownRecord; summary: string; expiresAt: string }): Promise<void>;
  peek(id: string, tokenId: string, userId: number, nowIso: string): Promise<PendingRow | null>;
  markFirstConfirm(id: string, tokenId: string, userId: number, nowIso: string): Promise<boolean>;
  claim(id: string, tokenId: string, userId: number, nowIso: string): Promise<PendingRow | null>;
  finish(id: string, status: number, note: string): Promise<void>;
  cancel(id: string, tokenId: string, userId: number, nowIso: string): Promise<boolean>;
}

const parsePayload = (raw: unknown): UnknownRecord => {
  try {
    return asRecord(JSON.parse(String(raw ?? "{}")));
  } catch {
    return {};
  }
};
const tierOf = (value: unknown): Tier => (value === "high" ? "high" : "normal");
const isoOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : value instanceof Date ? value.toISOString() : String(value));
const rowOf = (row: UnknownRecord): PendingRow => ({ kind: asText(row.kind), tier: tierOf(row.tier), payload: parsePayload(row.payload_json), summary: asText(row.summary), firstConfirmedAt: isoOrNull(row.first_confirmed_at) });

const LIVE = "used_at IS NULL AND cancelled_at IS NULL AND expires_at > ?";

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
    takeWriteSlots: (slots) => takeSlots(db, slots),
    async confirmedSince(userId, sinceIso) {
      const countRow = await db
        .prepare("SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE tier = 'high') AS high FROM mcp_pending_actions WHERE user_id = ? AND used_at >= ?")
        .bind(userId, sinceIso)
        .first<UnknownRecord>();
      return { total: Number(countRow?.total ?? 0), high: Number(countRow?.high ?? 0) };
    },
    async create(action) {
      await db
        .prepare(
          `INSERT INTO mcp_pending_actions (id, token_id, user_id, kind, tier, payload_json, summary, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(action.id, action.tokenId, action.userId, action.kind, action.tier, JSON.stringify(action.payload), action.summary.slice(0, 4000), new Date().toISOString(), action.expiresAt)
        .run();
    },
    async peek(id, tokenId, userId, nowIso) {
      const pendingRow = await db
        .prepare(`SELECT kind, tier, payload_json, summary, first_confirmed_at FROM mcp_pending_actions WHERE id = ? AND token_id = ? AND user_id = ? AND ${LIVE}`)
        .bind(id, tokenId, userId, nowIso)
        .first<UnknownRecord>();
      return pendingRow ? rowOf(pendingRow) : null;
    },
    async markFirstConfirm(id, tokenId, userId, nowIso) {
      const updateResult = await db
        .prepare(`UPDATE mcp_pending_actions SET first_confirmed_at = ? WHERE id = ? AND token_id = ? AND user_id = ? AND first_confirmed_at IS NULL AND ${LIVE}`)
        .bind(nowIso, id, tokenId, userId, nowIso)
        .run();
      return updateResult.count > 0;
    },
    async claim(id, tokenId, userId, nowIso) {
      // Single use: the UPDATE … RETURNING claims the row or returns nothing.
      const claimedRow = await db
        .prepare(`UPDATE mcp_pending_actions SET used_at = ? WHERE id = ? AND token_id = ? AND user_id = ? AND ${LIVE} RETURNING kind, tier, payload_json, summary, first_confirmed_at`)
        .bind(nowIso, id, tokenId, userId, nowIso)
        .first<UnknownRecord>();
      return claimedRow ? rowOf(claimedRow) : null;
    },
    async finish(id, status, note) {
      // Keep the outcome; drop the payload (comment / description text) once it ran.
      try {
        await db.prepare("UPDATE mcp_pending_actions SET result_status = ?, result_note = ?, payload_json = '{}' WHERE id = ?").bind(status, note.slice(0, 300), id).run();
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

export async function setActionSwitch(db: McpDb, key: string, enabled: boolean, by: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO mcp_settings (key, enabled, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
    )
    .bind(key, enabled ? 1 : 0, by, new Date().toISOString())
    .run();
}

export const clip = (text: string, maxLength: number) => (text.length > maxLength ? text.slice(0, maxLength - 1) + "…" : text);

export function myDayStartIso(nowMs: number): string {
  const malaysiaTime = new Date(nowMs + MALAYSIA_UTC_OFFSET_MS);
  return new Date(Date.UTC(malaysiaTime.getUTCFullYear(), malaysiaTime.getUTCMonth(), malaysiaTime.getUTCDate()) - MALAYSIA_UTC_OFFSET_MS).toISOString();
}

export function newActionId(): string {
  const randomBytes = new Uint8Array(12);
  crypto.getRandomValues(randomBytes);
  return "mcpa_" + Array.from(randomBytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
export const ACTION_ID = /^mcpa_[a-f0-9]{24}$/;

// The person, never the token: the same staff actor the route's own audit row names, marked as the AI connector.
export const aiConnectorActor = (userId: number, name: string): AuditActor => ({ kind: "staff", userId, name, system: null, onBehalfOf: null, via: "ai_connector" });

export type Reply = { status: number; body: unknown };
export type ActionAudit = { entity: string; entityId: string; action: string; before: unknown; after: unknown; note: string };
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

const errText = (body: unknown, status: number): string => {
  const message = asRecord(body).error;
  return typeof message === "string" && message ? message : `HTTP ${status}`;
};

export function readRefusal(reply: Reply, what: string): string {
  if (reply.status === 401 || reply.status === 403) return `Not available to your role: you do not have permission for ${what} in the hub.`;
  if (reply.status === 404) return `No ${what} found. Check the code or id with search.`;
  return `The hub answered: ${errText(reply.body, reply.status)}`;
}

// Columns that change on every touch (a view, the Board order) and say nothing about the record itself.
const NOISE = new Set(["updatedAt", "updated_at", "updatedBy", "updated_by", "lastSeenAt", "viewingPage", "reporterSeenAt", "lastPublicActivityAt", "lastPublicActor", "boardRank", "attachments", "emails"]);

const display = (fieldValue: unknown): string => {
  if (fieldValue === undefined) return "(none)";
  if (fieldValue === null || fieldValue === "") return "(empty)";
  return clip(typeof fieldValue === "string" ? fieldValue : JSON.stringify(fieldValue), 300);
};
const same = (left: unknown, right: unknown) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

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
  const missing = names.filter((name) => !params[name]);
  if (missing.length) return { error: `${entry.id} needs a target: ${names.join(" + ")} (give "target" as ${names.length === 1 ? `"${names[0]}"` : `{${names.map((name) => `"${name}": ...`).join(", ")}}`}).` };
  return { params, label: names.map((name) => params[name]).join("/") };
}

type BeforeRead = { ok: true; record: UnknownRecord | null } | { ok: false; text: string; status: number };

async function readRecord(deps: ActionDeps, entry: CatalogEntry, target: Target): Promise<BeforeRead> {
  if (!entry.read) return { ok: true, record: null };
  const reply = await deps.read(fillReadPath(entry.read, target.params));
  const what = `${entry.entity.replace(/_/g, " ")} ${target.label}`;
  if (reply.status !== 200) return { ok: false, text: readRefusal(reply, what), status: reply.status };
  const held = asRecord(reply.body)[entry.read.key];
  if (!entry.read.listBy) return { ok: true, record: asRecord(held) };
  const { field, param } = entry.read.listBy;
  const found = Array.isArray(held) ? (held as unknown[]).map(asRecord).find((row) => asText(row[field]) === target.params[param]) : undefined;
  return found ? { ok: true, record: found } : { ok: false, text: `No ${what} found that you can see in the hub.`, status: 404 };
}

const fieldOf = (entry: CatalogEntry, key: string): string => entry.body?.[key]?.field ?? key;

// What the stale check compares: the fields being changed plus the entry's watch list; a delete with no watch list compares the record.
function seenFields(entry: CatalogEntry, record: UnknownRecord, body: UnknownRecord): UnknownRecord {
  const fields = new Set<string>([...Object.keys(body).map((key) => fieldOf(entry, key)), ...(entry.read?.watch ?? [])]);
  if (fields.size === 0 || (entry.kind === "delete" && !entry.read?.watch)) for (const key of Object.keys(record)) if (!NOISE.has(key)) fields.add(key);
  return Object.fromEntries([...fields].filter((key) => key in record).map((key) => [key, record[key]]));
}

const RECORD_NAME_FIELDS = ["code", "title", "name", "nickname", "vendor", "username", "invoiceNo", "body"];
const recordName = (record: UnknownRecord | null): string => {
  if (!record) return "";
  const key = RECORD_NAME_FIELDS.find((name) => typeof record[name] === "string" && record[name]);
  return key ? ` "${clip(asText(record[key]), 80)}"` : "";
};

export function confirmPhrase(entry: CatalogEntry, targetLabel: string): string {
  const verb = entry.kind === "delete" ? "DELETE" : entry.kind === "create" ? "CREATE" : entry.kind === "update" ? "CHANGE" : (entry.verb ?? entry.id.split("_").pop() ?? "RUN").toUpperCase();
  return `${verb} ${entry.entity.replace(/_/g, " ").toUpperCase()} ${targetLabel.toUpperCase()}`.replace(/\s+/g, " ").trim();
}
const samePhrase = (given: unknown, phrase: string) => asText(given).replace(/\s+/g, " ").trim().toUpperCase() === phrase;

export type ProposeOutcome =
  | { ok: true; confirmationId: string; action: string; tier: Tier; target: string; summary: string; before: UnknownRecord | null; after: UnknownRecord | "deleted"; warnings: string[]; expiresInMinutes: number; secondConfirmation: boolean }
  | { ok: false; text: string; status: number; target: string };

export type ProposeExtras = { lines?: string[]; warnings?: string[] };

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

  const beforeRead = await readRecord(deps, entry, target);
  if (!beforeRead.ok) return refuse(beforeRead.text, beforeRead.status, targetName);
  const record = beforeRead.record;
  const body = checked.body;
  const lines: string[] = [];
  let before: UnknownRecord | null = null;
  let after: UnknownRecord | "deleted";
  if (entry.kind === "delete") {
    before = record ? seenFields(entry, record, {}) : null;
    after = "deleted";
    lines.push(`Delete ${entry.entity.replace(/_/g, " ")} ${target.label}${recordName(record)}: it will be gone for good.`);
  } else if (entry.kind === "create") {
    after = body;
    for (const [key, fieldValue] of Object.entries(body)) lines.push(`${key}: (none) → ${display(fieldValue)}`);
  } else {
    before = {};
    after = {};
    for (const [key, fieldValue] of Object.entries(body)) {
      const was = record ? record[fieldOf(entry, key)] : undefined;
      if (record && same(was, fieldValue)) continue;
      before[key] = was ?? null;
      after[key] = fieldValue;
      lines.push(`${key}: ${record ? display(was) : "(not readable before)"} → ${display(fieldValue)}`);
    }
    if (entry.kind === "update" && Object.keys(body).length && !lines.length) return refuse(`Nothing to change: ${entry.entity.replace(/_/g, " ")} ${target.label} already has those values.`, 400, targetName);
    if (entry.kind === "action") lines.unshift(`${(entry.verb ?? entry.id).replace(/^./, (first) => first.toUpperCase())} ${entry.entity.replace(/_/g, " ")} ${target.label}${recordName(record)}.`);
  }
  const phrase = entry.tier === "high" ? confirmPhrase(entry, target.label) : "";
  const warnings = [...(extras.warnings ?? [])];
  if (entry.openWorld) warnings.push("This sends something outside the hub (email or another service).");
  if (entry.tier === "high") warnings.push("High risk: confirm_action asks for a second confirmation (a short phrase the person repeats) before it runs.");
  const summary = [
    `${entry.summary} As ${deps.userName}.`,
    `Action: ${entry.id} (${entry.tier} risk). Target: ${entry.entity.replace(/_/g, " ")} ${target.label}${recordName(record)}.`,
    ...(extras.lines ?? []),
    ...lines,
  ].join("\n");

  const confirmationId = newActionId();
  const now = deps.now?.() ?? Date.now();
  await deps.store.create({
    id: confirmationId,
    tokenId: deps.tokenId,
    userId: deps.userId,
    kind: entry.id,
    tier: entry.tier === "high" ? "high" : "normal",
    payload: { path, params: target.params, label: target.label, body, ...(record && entry.kind !== "create" ? { seen: seenFields(entry, record, body) } : {}), ...(phrase ? { phrase } : {}) },
    summary,
    expiresAt: new Date(now + ACTION_TTL_MS).toISOString(),
  });
  return { ok: true, confirmationId, action: entry.id, tier: entry.tier, target: targetName, summary, before, after, warnings, expiresInMinutes: ACTION_TTL_MS / 60_000, secondConfirmation: entry.tier === "high" };
}

const redactedReply = (body: unknown): UnknownRecord => {
  const record = { ...asRecord(body) };
  for (const key of Object.keys(record)) if (/password|secret|token|api_?key/i.test(key)) record[key] = "(not shown: see the hub)";
  return record;
};

function describeWrite(entry: CatalogEntry, label: string, reply: Reply): { ok: boolean; text: string } {
  if (reply.status >= 200 && reply.status < 300) {
    const created = asRecord(reply.body);
    const createdName = asText(created.code ?? created.id ?? asRecord(created[entry.entity]).id);
    return { ok: true, text: `Done: ${entry.id} on ${entry.entity.replace(/_/g, " ")} ${entry.kind === "create" && createdName ? createdName : label}.` };
  }
  if (reply.status === 401 || reply.status === 403) return { ok: false, text: `Not done - the hub refused: ${errText(reply.body, reply.status)}` };
  if (reply.status === 404) return { ok: false, text: `Not done - ${entry.entity.replace(/_/g, " ")} ${label} was not found.` };
  return { ok: false, text: `Not done - the hub answered: ${errText(reply.body, reply.status)}` };
}

export async function confirmAction(deps: ActionDeps, raw: unknown, secondConfirmation?: unknown): Promise<Outcome> {
  const confirmationId = asText(raw).trim();
  let target = `confirm:${confirmationId.slice(0, 40)}`;
  const fail = (text: string, status: number): Outcome => ({ ok: false, text, status, target });
  if (!ACTION_ID.test(confirmationId)) return fail("Give the confirmationId from propose_change or a propose_… tool.", 400);
  const now = deps.now?.() ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const gone = "That confirmation is unknown, already used, cancelled, expired (10 minutes) or not yours. Propose it again.";
  const pending = await deps.store.peek(confirmationId, deps.tokenId, deps.userId, nowIso);
  if (!pending) {
    const switches = await deps.store.switches();
    return fail(switches.main ? gone : 'AI actions are switched off. An admin must turn on "Allow AI actions" on the AI Connector page.', switches.main ? 404 : 403);
  }
  const entry = catalogEntry(pending.kind);
  if (!entry || entry.tier === "excluded") {
    await deps.store.finish(confirmationId, 400, "not in the write catalog");
    return fail("Not done - that action is not in the AI connector's write catalog.", 400);
  }
  const label = asText(pending.payload.label);
  target = `${entry.id}:${label}`;
  const switchOff = switchRefusal(entry, await deps.store.switches());
  if (switchOff) return fail(switchOff, 403);
  if (!holdsNeeds(deps.perms, entry.needs)) return fail(`Not available to your role: ${entry.id} needs a permission you no longer have.`, 403);
  const limit = dailyLimitRefusal(entry.tier, await deps.store.confirmedSince(deps.userId, myDayStartIso(now)));
  if (limit) return fail(limit, 429);

  const phrase = asText(pending.payload.phrase);
  if (entry.tier === "high") {
    if (!pending.firstConfirmedAt) {
      await deps.store.markFirstConfirm(confirmationId, deps.tokenId, deps.userId, nowIso);
      return {
        ok: true,
        status: 202,
        target,
        text: `Not done yet: this is a high-risk action. Ask the person to type exactly: ${phrase}\nThen call confirm_action again with this confirmationId and second_confirmation set to what they typed.`,
        details: { secondConfirmationNeeded: true, phrase },
      };
    }
    if (!samePhrase(secondConfirmation, phrase)) return fail(`Not done: second_confirmation must be exactly "${phrase}".`, 400);
  }

  const claimed = await deps.store.claim(confirmationId, deps.tokenId, deps.userId, nowIso);
  if (!claimed) return fail(gone, 404);
  const params = Object.fromEntries(Object.entries(asRecord(claimed.payload.params)).map(([key, paramValue]) => [key, asText(paramValue)]));
  const body = asRecord(claimed.payload.body);
  const path = fillPath(entry, params);
  if (!path || path !== asText(claimed.payload.path) || !checkChanges(entry, body).ok) {
    await deps.store.finish(confirmationId, 400, "blocked by the write fence");
    return fail("Not done - the request was blocked by the AI connector's write fence.", 400);
  }

  const targetOf: Target = { params, label };
  let before: UnknownRecord | null = null;
  if (entry.read && entry.kind !== "create") {
    const fresh = await readRecord(deps, entry, targetOf);
    if (!fresh.ok) {
      await deps.store.finish(confirmationId, fresh.status, "re-read refused");
      return fail(`Not done - ${fresh.text}`, fresh.status);
    }
    const seen = asRecord(claimed.payload.seen);
    before = fresh.record ? seenFields(entry, fresh.record, body) : null;
    const changed = Object.keys(seen).filter((key) => !same(seen[key], fresh.record?.[key]));
    if (changed.length) {
      await deps.store.finish(confirmationId, 409, `changed since proposal: ${changed.join(", ")}`);
      return fail(`Not done - ${entry.entity.replace(/_/g, " ")} ${label} was changed by someone since the summary was shown (${changed.join(", ")}). Look at it again and propose the change again.`, 409);
    }
  }

  // The early count above answers quickly; this is the one that holds when two confirms race for the last slot.
  let fullSlot: number;
  try {
    fullSlot = await deps.store.takeWriteSlots(writeSlots(deps.userId, entry.tier, now));
  } catch (error) {
    console.error("[mcp] write limiter failed:", error);
    await deps.store.finish(confirmationId, 503, "limiter failed");
    return fail("Not done - the AI connector could not check today's action limit just now. Propose it again in a minute.", 503);
  }
  const slotRefused = writeSlotRefusal(entry.tier, fullSlot);
  if (slotRefused) {
    await deps.store.finish(confirmationId, 429, "daily limit");
    return fail(slotRefused, 429);
  }

  let writeReply: Reply;
  try {
    writeReply = await deps.write(confirmationId, { method: entry.method, path, body });
  } catch (error) {
    writeReply = { status: 502, body: { error: error instanceof Error ? error.message : String(error) } };
  }
  const written = describeWrite(entry, label, writeReply);
  if (!written.ok) {
    await deps.store.finish(confirmationId, writeReply.status, clip(written.text, 200));
    return { ok: false, text: written.text, status: writeReply.status, target };
  }

  let after: UnknownRecord | "deleted" = "deleted";
  if (entry.kind === "create") after = redactedReply(writeReply.body);
  else if (entry.kind !== "delete" && entry.read) {
    const reread = await readRecord(deps, entry, targetOf);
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
    note: `AI connector: ${entry.id}, confirmation ${confirmationId}`,
  });
  await deps.store.finish(confirmationId, writeReply.status, "done");
  return { ok: true, text: written.text, status: writeReply.status, target, details: { action: entry.id, tier: entry.tier, before, after, result: redactedReply(writeReply.body) } };
}

const ID_KEYS = ["code", "id", "key"] as const;

// Create routes answer in a few shapes: { code }, { id }, { ids: [..] } (a repeating meeting) or the record under a name ({ ticket: { code } }).
export function createdIdOf(replyBody: unknown): string | null {
  const reply = asRecord(replyBody);
  for (const key of ID_KEYS) {
    const value = reply[key];
    if ((typeof value === "string" && value) || typeof value === "number") return String(value);
  }
  if (Array.isArray(reply.ids) && reply.ids.length) return reply.ids.map((one) => asText(one)).join(",");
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
  const done = await deps.store.cancel(confirmationId, deps.tokenId, deps.userId, new Date(deps.now?.() ?? Date.now()).toISOString());
  return done
    ? { ok: true, text: "Cancelled. Nothing was changed.", status: 200, target }
    : { ok: false, text: "Nothing to cancel: that confirmation is unknown, already used or cancelled, or not yours.", status: 404, target };
}

export const canActAtAll = (perms: readonly string[], switches: WriteSwitches): boolean => WRITE_CATALOG.some((entry) => mayAct(entry, perms, switches));

const describeNeeds = (entry: CatalogEntry) => (entry.needs ? entry.needs.map((group) => group.join(" + ")).join(" or ") : "any signed-in person");

// What this person can do now: their permissions and the switches; the modules that are off say which switch to ask for.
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
    fields: Object.fromEntries(Object.entries(entry.body ?? {}).map(([key, spec]) => [key, `${spec.type}${spec.options ? ` (${spec.options.join(" | ")})` : ""}${spec.required ? ", required" : ""}${spec.nullable ? ", may be null" : ""}`])),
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
    how: "Use a propose_… tool when one fits, otherwise propose_change {action_id, target, changes}. Nothing changes until the person says yes and you call confirm_action; high-risk actions need a second confirmation phrase.",
    limits: { perDay: WRITE_LIMITS.normal, highRiskPerDay: WRITE_LIMITS.high, confirmMinutes: ACTION_TTL_MS / 60_000 },
  };
}
