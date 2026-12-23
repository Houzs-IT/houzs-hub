import type { Priority, Status, TicketRow } from "../../api/client";
import { BOARD_COLUMNS, isReporterWaiting } from "../../lib/labels";

const PRIORITY_RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2 };
const PAUSED: Status[] = ["on_hold", "waiting_reporter"];

export interface TaskGroup {
  status: Status;
  tickets: TicketRow[];
}

const byAge = (first: TicketRow, second: TicketRow): number => Date.parse(first.created_at) - Date.parse(second.created_at);

// Tickets the reporter answered come first, then the most urgent, then the oldest.
function byUrgency(first: TicketRow, second: TicketRow): number {
  return Number(isReporterWaiting(second)) - Number(isReporterWaiting(first)) || PRIORITY_RANK[first.priority] - PRIORITY_RANK[second.priority] || byAge(first, second);
}

export function groupTasks(tickets: TicketRow[]): TaskGroup[] {
  return BOARD_COLUMNS.map((status) => ({ status, tickets: tickets.filter((ticket) => ticket.status === status).sort(byUrgency) })).filter((group) => group.tickets.length > 0);
}

export function pickNextTask(activeTickets: TicketRow[]): TicketRow | null {
  return activeTickets.filter((ticket) => isReporterWaiting(ticket) || !PAUSED.includes(ticket.status)).sort(byUrgency)[0] ?? null;
}

export function oldestTasks(activeTickets: TicketRow[], count: number): TicketRow[] {
  return [...activeTickets].sort(byAge).slice(0, count);
}
