import { sql } from "drizzle-orm";
import type { DB } from "../db/client";
import type { TicketPriority } from "../db/schema";
import { addHubNotice } from "./hub-notices";
import { mcpDbOf, type McpDb } from "./mcp/db";
import { SLA_HOURS } from "./mcp/period-tools";
import { WAITING_H } from "./report";
import { findUsersWith } from "./users-with-perm";

// Only what turned late in the last day, so an old backlog is not told all at once.
const NEWLY_HOURS = 24;
const CLAIM_KEPT_MS = 10 * 365 * 86_400_000;

type OpenTicket = { id: number; code: string; title: string; priority: TicketPriority; created_at: string; assignee_id: number | null; assignee: string | null; waiting_hours: number };
export type LateLevel = 1 | 2;

// Level 1 = past the Reports page's target, level 2 = past twice that; null when neither has just happened.
export function findLateLevel(priority: TicketPriority, hoursUsed: number): LateLevel | null {
  for (const level of [2, 1] as const) {
    const hoursPast = hoursUsed - level * SLA_HOURS[priority]!;
    if (hoursPast > 0) return hoursPast <= NEWLY_HOURS ? level : null;
  }
  return null;
}

function describeLate(ticket: OpenTicket, level: LateLevel) {
  const priority = ticket.priority[0]!.toUpperCase() + ticket.priority.slice(1);
  if (level === 1) return `${ticket.code} is late: "${ticket.title}". ${priority} priority should be done within ${SLA_HOURS[ticket.priority]} hours.`;
  return `${ticket.code} is still not done after twice the time it should take: "${ticket.title}". ${ticket.assignee ? `It is with ${ticket.assignee}.` : "Nobody has it."}`;
}

async function claimOnce(db: McpDb, key: string, nowMs: number) {
  const claimed = await db.prepare("INSERT INTO mcp_counters (key, n, expires_at) VALUES (?, 1, ?) ON CONFLICT DO NOTHING RETURNING key").bind(key, new Date(nowMs + CLAIM_KEPT_MS).toISOString()).first();
  return Boolean(claimed);
}

// Late: the assignee, or the desk when nobody has it. Twice the time: whoever runs the desk (the hub keeps no managers).
export async function tellLateTickets(db: DB, nowMs = Date.now()): Promise<void> {
  // The clock stops while IT waits on the reporter, and tickets imported from the old sheet never count.
  const openTickets = (await db.execute(sql`SELECT t.id, t.code, t.title, t.priority, t.created_at, t.assignee_id, u.name AS assignee, ${WAITING_H}::float8 AS waiting_hours
    FROM tickets t LEFT JOIN users u ON u.id = t.assignee_id AND u.active = 1
    WHERE t.status IN ('open', 'in_progress', 'on_hold', 'testing') AND t.legacy_code IS NULL`)) as unknown as OpenTicket[];
  const lateTickets = openTickets.flatMap((ticket) => {
    const level = findLateLevel(ticket.priority, (nowMs - Date.parse(ticket.created_at)) / 3_600_000 - Number(ticket.waiting_hours));
    return level ? [{ ticket, level }] : [];
  });
  if (!lateTickets.length) return;

  const [canOpen, hearsTickets, canDelete] = await Promise.all([findUsersWith(db, "it"), findUsersWith(db, "notifications"), findUsersWith(db, "delete_tickets")]);
  const desk = canOpen.filter((userId) => hearsTickets.includes(userId));
  const deskLeads = canOpen.filter((userId) => canDelete.includes(userId));
  const store = mcpDbOf(db);
  for (const { ticket, level } of lateTickets) {
    const holder = ticket.assignee && ticket.assignee_id && canOpen.includes(ticket.assignee_id) ? ticket.assignee_id : null;
    const recipients = level === 2 ? deskLeads.filter((userId) => userId !== holder) : holder ? [holder] : desk;
    const claimKey = `ticket-late:${ticket.id}:${level}`;
    if (!recipients.length || !(await claimOnce(store, claimKey, nowMs))) continue;
    try {
      await addHubNotice(store, recipients, describeLate(ticket, level), `/tickets/${ticket.code}`);
    } catch (error) {
      await store.prepare("DELETE FROM mcp_counters WHERE key = ?").bind(claimKey).run();
      console.error("[ticket-late]", ticket.code, error);
    }
  }
}
