import type { McpDb } from "./mcp/db";

// Notices about the hub itself, not a ticket or a meeting. They live in the meeting notification table under a key of
// their own, so the Meetings page never lists or counts them. The last line of the stored text is the page to open.
const keyOf = (userId: number) => `hub:${userId}`;
const LIST_LIMIT = 30;

export type HubNotice = { id: number; text: string; link: string; at: string; isRead: boolean };

export async function addHubNotice(db: McpDb, userIds: number[], text: string, link: string): Promise<void> {
  for (const userId of new Set(userIds)) {
    await db.prepare("INSERT INTO meeting_notifications (person_key, text) VALUES (?, ?)").bind(keyOf(userId), `${text.replace(/\s+/g, " ")}\n${link}`).run();
  }
}

// Unread first, so that what the badge counts is what the list holds.
export async function listHubNotices(db: McpDb, userId: number): Promise<{ notices: HubNotice[]; unread: number }> {
  const { results } = await db
    .prepare(`SELECT id, text, created_at, read_at FROM meeting_notifications WHERE person_key = ? ORDER BY (read_at IS NULL) DESC, created_at DESC, id DESC LIMIT ${LIST_LIMIT}`)
    .bind(keyOf(userId))
    .all<{ id: number; text: string; created_at: string | Date; read_at: string | Date | null }>();
  const counted = await db.prepare("SELECT count(*)::int AS unread FROM meeting_notifications WHERE person_key = ? AND read_at IS NULL").bind(keyOf(userId)).first<{ unread: number }>();
  const notices = results.map((row) => {
    const [text = "", link = "/"] = row.text.split("\n");
    return { id: Number(row.id), text, link, at: new Date(row.created_at).toISOString(), isRead: row.read_at !== null };
  });
  return { notices, unread: Number(counted?.unread ?? 0) };
}

// One notice, or with null every notice of this person's.
export async function markHubNoticesRead(db: McpDb, userId: number, noticeId: number | null): Promise<void> {
  const one = noticeId === null ? "" : " AND id = ?";
  const values = noticeId === null ? [keyOf(userId)] : [keyOf(userId), noticeId];
  await db.prepare(`UPDATE meeting_notifications SET read_at = now() WHERE person_key = ? AND read_at IS NULL${one}`).bind(...values).run();
}

const TICKET_NOTICE = /^(\S+) (is late|is still not done after twice the time it should take|is yours now): "(.*)"\. (.*)$/;
const TICKET_LABELS: Record<string, string> = { "is late": "Late", "is yours now": "Yours now" };
const HEALTH_NOTICE = /^(Problem|Fixed|Warning|Maintenance): ([^:]+): (.*)$/;

// The stored sentence as a card: a label, the ticket it is about, a title and one line under it.
export function describeHubNotice(text: string): { label: string; ticket_code: string | null; ticket_title: string; body: string | null } {
  const ticket = TICKET_NOTICE.exec(text);
  if (ticket) {
    const [, code = "", what = "", title = "", rest = ""] = ticket;
    const label = TICKET_LABELS[what];
    return { label: label ?? "Still late", ticket_code: code, ticket_title: title, body: label ? rest : `Twice the time it should take. ${rest}` };
  }
  const health = HEALTH_NOTICE.exec(text);
  if (health) return { label: health[1]!, ticket_code: null, ticket_title: health[2]!, body: health[3]! };
  const cut = text.indexOf(". ") + 1;
  return { label: "Hub", ticket_code: null, ticket_title: cut ? text.slice(0, cut) : text, body: cut ? text.slice(cut + 1) : null };
}

// The newest `limit` notices as cards for the Notifications page, with how many there are in all.
export async function listHubFeed(db: McpDb, userId: number, isUnreadOnly: boolean, limit: number) {
  const where = `person_key = ?${isUnreadOnly ? " AND read_at IS NULL" : ""}`;
  const { results } = await db
    .prepare(`SELECT id, text, created_at, read_at FROM meeting_notifications WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .bind(keyOf(userId), limit)
    .all<{ id: number; text: string; created_at: string | Date; read_at: string | Date | null }>();
  const counted = await db.prepare(`SELECT count(*)::int AS total FROM meeting_notifications WHERE ${where}`).bind(keyOf(userId)).first<{ total: number }>();
  const rows = results.map((row) => {
    const [text = "", link = "/"] = row.text.split("\n");
    return { kind: "hub" as const, id: Number(row.id), ...describeHubNotice(text), link, created_at: new Date(row.created_at).toISOString(), is_read: row.read_at !== null };
  });
  return { rows, total: Number(counted?.total ?? 0) };
}
