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
