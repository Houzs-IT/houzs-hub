import { sql } from "drizzle-orm";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { getDb, type DB } from "../../db/client";
import type { Env } from "../../types";
import { recordAudit, staffActor, systemActor, type AuditActor, type AuditEntry, type AuditRow } from "./audit-core";

export { CRON_ACTOR, staffActor, type AuditActor, type AuditEntry } from "./audit-core";

// The portal's meeting pages reach the meetings code in-process as system IT, X-Reporter-Id = the staff user's id.
const STAFF_SYSTEM = "IT";
const STAFF_FORWARD_HOST = "meetings.internal";
export const STAFF_VIA_HEADER = "X-Hub-Via";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the portal, system and guest apps all record through here
type AnyContext = Context<any>;
type ContextVars = { user?: { id: number; name: string }; viaMcp?: boolean; aiApproved?: boolean; systemCode?: string; reporterId?: string; db?: DB };

const recordedRequests = new WeakSet<Request>();

const readVar = <K extends keyof ContextVars>(c: AnyContext, key: K): ContextVars[K] =>
  (c as unknown as { get(name: string): unknown }).get(key) as ContextVars[K];

export function clientIp(c: { req: { header(name: string): string | undefined } }): string | null {
  return c.req.header("CF-Connecting-IP") ?? null;
}

export function actorOf(c: AnyContext, nameHint?: string | null): AuditActor {
  const user = readVar(c, "user");
  if (user) return { kind: "staff", userId: user.id, name: user.name, system: null, onBehalfOf: null, via: readVar(c, "viaMcp") || readVar(c, "aiApproved") ? "ai_connector" : "portal" };
  const system = readVar(c, "systemCode");
  if (system) {
    const reporterId = readVar(c, "reporterId") ?? "";
    const read = (name: string) => c.req.header(name);
    if (system === STAFF_SYSTEM && /^\d+$/.test(reporterId) && new URL(c.req.url).host === STAFF_FORWARD_HOST) {
      const name = (c.req.header("X-Person-Name") ?? "").trim() || `User ${reporterId}`;
      // Set only by portalMeetings, which builds the forwarded headers itself; a browser cannot send it through.
      const via = c.req.header(STAFF_VIA_HEADER) === "ai_connector" ? "ai_connector" : "portal";
      return staffActor(Number(reporterId), name, via);
    }
    return systemActor(system, reporterId, read, nameHint);
  }
  return { kind: "anonymous", userId: null, name: "Not signed in", system: null, onBehalfOf: null, via: "portal" };
}

const rowValues = (row: AuditRow) => sql`(${row.entity}, ${row.entity_id}, ${row.action}, ${row.actor_kind}, ${row.actor_user_id}, ${row.actor_name}, ${row.actor_system},
  ${row.actor_on_behalf_of ? JSON.stringify(row.actor_on_behalf_of) : null}::jsonb, ${row.via},
  ${row.before ? JSON.stringify(row.before) : null}::jsonb, ${row.after ? JSON.stringify(row.after) : null}::jsonb, ${row.note}, ${row.ip})`;

const INSERT_CHUNK = 500;

export async function auditManyAs(db: DB, actor: AuditActor, entries: AuditEntry[]): Promise<void> {
  await recordAudit(
    async (rows) => {
      for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        await db.execute(sql`INSERT INTO audit_log (entity, entity_id, action, actor_kind, actor_user_id, actor_name, actor_system, actor_on_behalf_of, via, before, after, note, ip)
          VALUES ${sql.join(rows.slice(i, i + INSERT_CHUNK).map(rowValues), sql`, `)}`);
      }
    },
    actor,
    entries,
    (message) => console.error("[audit]", message),
  );
}

export async function auditAs(db: DB, actor: AuditActor, entry: AuditEntry): Promise<void> {
  await auditManyAs(db, actor, [entry]);
}

// A route that wrote its own audit rows inside its own statement: the catch-all must not add another row.
export function markAudited(c: AnyContext): void {
  recordedRequests.add(c.req.raw);
}

export async function auditMany(c: AnyContext, entries: AuditEntry[], db?: DB, nameHint?: string | null): Promise<void> {
  recordedRequests.add(c.req.raw);
  let actor: AuditActor;
  try {
    actor = actorOf(c, nameHint);
  } catch (error) {
    console.error("[audit] could not tell who acted", error instanceof Error ? error.message : error);
    return;
  }
  await auditManyAs(db ?? readVar(c, "db") ?? getDb(c.env), actor, entries);
}

export async function audit(c: AnyContext, entry: AuditEntry, db?: DB, nameHint?: string | null): Promise<void> {
  await auditMany(c, [entry], db, nameHint);
}

// Machine traffic, heartbeats and calls with their own log (mcp_calls, sign-in) are left out of the catch-all.
const UNLOGGED_PATHS = [
  /^\/api\/v1\/auth\//,
  /^\/api\/v1\/dev\/presence$/,
  /^\/api\/v1\/dev\/page-speed$/,
  /\/notifications\/read$/,
  /^\/api\/mcp(\/|$)/,
  /^\/api\/v1\/sys\/(health|page-speed|ai-usage|usage-costs)(\/|$)/,
  /\/mail\/(claim|results)$/,
  /\/directory$/,
  /\/tick$/,
  /^\/api\/v1\/meetings\//,
];
const MAX_BODY_BYTES = 16_384;

// Reads that hand out many tickets or a stored file at once, recorded like a change.
const RECORDED_READS: { pattern: RegExp; action: string }[] = [
  { pattern: /^\/api\/v1\/dev\/tickets\/(report|digest)$/, action: "export" },
  { pattern: /^\/api\/v1\/dev\/attachments\/\d+$/, action: "download" },
  { pattern: /^\/api\/v1\/dev\/billing\/.+\/file$/, action: "download" },
];
export const recordedReadAction = (method: string, path: string): string | null =>
  method === "GET" ? (RECORDED_READS.find((read) => read.pattern.test(path))?.action ?? null) : null;

const isKnownActor = (c: AnyContext): boolean => Boolean(readVar(c, "user") || readVar(c, "systemCode"));

// A guest's private link is part of the address they call.
const hidePrivateLinks = (path: string): string => path.replace(/[0-9a-f]{64}/gi, "***");

// Catch-all: any successful change no route recorded itself still leaves who, when, what path and the masked input.
// Also: a signed-in person or system refused for lack of permission, and the bulk reads above.
export const auditRequests = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  await next();
  const method = c.req.method;
  const path = hidePrivateLinks(c.req.path);
  if (recordedRequests.has(c.req.raw) || UNLOGGED_PATHS.some((pattern) => pattern.test(path))) return;
  if (c.res.status === 403) {
    if (isKnownActor(c)) await auditMany(c, [{ entity: "request", entityId: path, action: "denied", note: method }]);
    return;
  }
  if (c.res.status >= 400) return;
  const readAction = recordedReadAction(method, path);
  if (readAction) {
    // Range probes (the AI Connector's size check) read one byte; only whole reads count.
    if (!c.req.header("Range")) await auditMany(c, [{ entity: "request", entityId: path, action: readAction, note: new URL(c.req.url).search.slice(0, 200) || null }]);
    return;
  }
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  const isJson = (c.req.header("Content-Type") ?? "").includes("json");
  const isSmall = Number(c.req.header("Content-Length") ?? MAX_BODY_BYTES) <= MAX_BODY_BYTES;
  const input = isJson && isSmall ? await c.req.json().catch(() => null) : null;
  await auditMany(c, [{ entity: "request", entityId: path, action: method.toLowerCase(), after: input }]);
});
