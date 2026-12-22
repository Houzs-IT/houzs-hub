import type { McpDb } from "./db";
import { randomToken } from "./store";
import { subscriptionFromRow, type Subscription } from "./proactive";

type Db = McpDb;
type Row = Record<string, unknown>;

// The OAuth client row the brief's short-lived tokens are issued under (hidden from the connected-apps lists).
export const BRIEF_CLIENT_ID = "mcpc_morning_brief";

export async function ensureBriefClient(db: Db): Promise<void> {
  await db
    .prepare("INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, 'Morning brief', '[]', ?) ON CONFLICT (client_id) DO NOTHING")
    .bind(BRIEF_CLIENT_ID, new Date().toISOString())
    .run();
}

export async function getSubscription(db: Db, userId: number): Promise<Subscription | null> {
  const row = await db.prepare("SELECT * FROM mcp_brief_subscriptions WHERE user_id = ?").bind(userId).first<Row>();
  return row ? subscriptionFromRow(row) : null;
}

export async function saveSubscription(db: Db, subscription: Subscription): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO mcp_brief_subscriptions (user_id, brief_enabled, brief_time, brief_days, alerts_enabled, unsub_token, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET brief_enabled = EXCLUDED.brief_enabled, brief_time = EXCLUDED.brief_time,
         brief_days = EXCLUDED.brief_days, alerts_enabled = EXCLUDED.alerts_enabled, updated_at = EXCLUDED.updated_at`,
    )
    .bind(subscription.userId, subscription.briefEnabled ? 1 : 0, subscription.briefTime, subscription.briefDays, subscription.alertsEnabled ? 1 : 0, randomToken(24), now, now)
    .run();
}

export async function unsubscribeToken(db: Db, userId: number): Promise<string> {
  const row = await db.prepare("SELECT unsub_token FROM mcp_brief_subscriptions WHERE user_id = ?").bind(userId).first<Row>();
  return row ? String(row.unsub_token ?? "") : "";
}

export async function unsubscribeWithToken(db: Db, token: string): Promise<number | null> {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return null;
  const row = await db
    .prepare("UPDATE mcp_brief_subscriptions SET brief_enabled = 0, alerts_enabled = 0, updated_at = ? WHERE unsub_token = ? RETURNING user_id")
    .bind(new Date().toISOString(), token)
    .first<Row>();
  return row ? Number(row.user_id) : null;
}

export type Subscriber = Subscription & { lastAlertCheckAt: string; name: string; email: string };

export async function activeSubscribers(db: Db): Promise<Subscriber[]> {
  const rows = await db
    .prepare(
      `SELECT s.*, u.name, u.email FROM mcp_brief_subscriptions s JOIN users u ON u.id = s.user_id
        WHERE (s.brief_enabled = 1 OR s.alerts_enabled = 1) AND u.active = 1 AND u.email IS NOT NULL AND u.email <> ''
        ORDER BY s.user_id`,
    )
    .all<Row>();
  return rows.results.map((row) => ({
    ...subscriptionFromRow(row),
    lastAlertCheckAt: row.last_alert_check_at instanceof Date ? row.last_alert_check_at.toISOString() : String(row.last_alert_check_at ?? ""),
    name: String(row.name ?? ""),
    email: String(row.email ?? "").trim(),
  }));
}

export async function markAlertChecked(db: Db, userId: number): Promise<void> {
  await db.prepare("UPDATE mcp_brief_subscriptions SET last_alert_check_at = ? WHERE user_id = ?").bind(new Date().toISOString(), userId).run();
}

export async function claimKeys(db: Db, userId: number, keys: string[], day: string): Promise<string[]> {
  const won: string[] = [];
  for (const key of keys) {
    const claimedRow = await db
      .prepare("INSERT INTO mcp_proactive_keys (user_id, alert_key, day, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING alert_key")
      .bind(userId, key.slice(0, 200), day, new Date().toISOString())
      .first<Row>();
    if (claimedRow) won.push(key);
  }
  return won;
}

export async function releaseKey(db: Db, userId: number, key: string, day: string): Promise<void> {
  await db.prepare("DELETE FROM mcp_proactive_keys WHERE user_id = ? AND alert_key = ? AND day = ?").bind(userId, key, day).run();
}

export async function keysSentToday(db: Db, userId: number, day: string): Promise<Set<string>> {
  const rows = await db.prepare("SELECT alert_key FROM mcp_proactive_keys WHERE user_id = ? AND day = ?").bind(userId, day).all<Row>();
  return new Set(rows.results.map((row) => String(row.alert_key)));
}

export async function usersWithKey(db: Db, key: string, day: string): Promise<Set<number>> {
  const rows = await db.prepare("SELECT user_id FROM mcp_proactive_keys WHERE alert_key = ? AND day = ?").bind(key, day).all<Row>();
  return new Set(rows.results.map((row) => Number(row.user_id)));
}

export async function pruneKeys(db: Db, beforeDay: string): Promise<void> {
  await db.prepare("DELETE FROM mcp_proactive_keys WHERE day < ?").bind(beforeDay).run();
}

export async function logSend(db: Db, entry: { userId: number; kind: string; day: string; items: number; status: string; note: string }): Promise<void> {
  try {
    await db
      .prepare("INSERT INTO mcp_proactive_sends (id, user_id, kind, day, items, status, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(`mps_${randomToken(12)}`, entry.userId, entry.kind, entry.day, entry.items, entry.status, entry.note.slice(0, 300), new Date().toISOString())
      .run();
  } catch (error) {
    console.warn("[proactive] send log failed:", error instanceof Error ? error.message : String(error));
  }
}

export async function recentSends(db: Db, userId: number, limit = 10) {
  const rows = await db.prepare("SELECT kind, day, items, status, note, created_at FROM mcp_proactive_sends WHERE user_id = ? ORDER BY created_at DESC LIMIT ?").bind(userId, limit).all<Row>();
  return rows.results.map((row) => ({
    kind: String(row.kind),
    day: String(row.day),
    items: Number(row.items ?? 0),
    status: String(row.status),
    note: String(row.note ?? ""),
    at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ""),
  }));
}
