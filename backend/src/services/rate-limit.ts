import type { DB } from "../db/client";
import { mcpDbOf } from "./mcp/db";
import { sha256Hex, takeSlots, type Slot } from "./mcp/store";

// Request limits for the public routes, kept in the same atomic counter table as the AI Connector's (mcp_counters).
const QUARTER_HOUR_MS = 15 * 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export const LOGIN_LIMITS = { failuresPerAccount: 5, failuresPerIp: 20, windowMs: QUARTER_HOUR_MS };
export const GUEST_BOOKING_LIMITS = { perIpPerHour: 10, perLinkPerDay: 60 };

export const GUEST_IP_HEADER = "X-Guest-Ip";

export const requestIp = (c: { req: { header(name: string): string | undefined } }): string => (c.req.header("CF-Connecting-IP") ?? "unknown").slice(0, 64);

// Every guess takes its place in one statement before the password is checked, so guesses sent at the same moment cannot
// all pass. A right password gives its place back.
const quarterHour = (nowMs: number) => Math.floor(nowMs / QUARTER_HOUR_MS);
const loginAddressKey = (ip: string, nowMs: number) => `login-fail:ip:${ip}:q:${quarterHour(nowMs)}`;
const passwordChangeKey = (userId: number, nowMs: number) => `password-change:user:${userId}:q:${quarterHour(nowMs)}`;

async function takeGuess(db: DB, key: string, limit: number, nowMs: number): Promise<boolean> {
  return (await takeSlots(mcpDbOf(db), [{ key, limit, ttlMs: 2 * QUARTER_HOUR_MS }], nowMs)) < 0;
}

async function returnGuess(db: DB, key: string): Promise<void> {
  await mcpDbOf(db).prepare("UPDATE mcp_counters SET n = n - 1 WHERE key = ? AND n > 0").bind(key).run();
}

export const takeAddressGuess = (db: DB, ip: string, nowMs: number) => takeGuess(db, loginAddressKey(ip, nowMs), LOGIN_LIMITS.failuresPerIp, nowMs);
export const returnAddressGuess = (db: DB, ip: string, nowMs: number) => returnGuess(db, loginAddressKey(ip, nowMs));
export const takePasswordChangeGuess = (db: DB, userId: number, nowMs: number) => takeGuess(db, passwordChangeKey(userId, nowMs), LOGIN_LIMITS.failuresPerAccount, nowMs);
export const returnPasswordChangeGuess = (db: DB, userId: number, nowMs: number) => returnGuess(db, passwordChangeKey(userId, nowMs));

export type AccountGuess = "allowed" | "last" | "locked";

// The last allowed guess locks the account; signing in with it clears the lock again.
export async function takeAccountGuess(db: DB, userId: number, nowMs: number): Promise<AccountGuess> {
  const now = new Date(nowMs).toISOString();
  const lockedUntil = new Date(nowMs + LOGIN_LIMITS.windowMs).toISOString();
  const taken = await mcpDbOf(db)
    .prepare(
      `UPDATE users SET failed_logins = CASE WHEN failed_logins + 1 >= ?::int THEN 0 ELSE failed_logins + 1 END,
              locked_until = CASE WHEN failed_logins + 1 >= ?::int THEN ? ELSE NULL END
        WHERE id = ? AND (locked_until IS NULL OR locked_until <= ?) RETURNING locked_until`,
    )
    .bind(LOGIN_LIMITS.failuresPerAccount, LOGIN_LIMITS.failuresPerAccount, lockedUntil, userId, now)
    .first<{ locked_until: string | null }>();
  if (!taken) return "locked";
  return taken.locked_until ? "last" : "allowed";
}

// A name nobody has locks exactly like a real one, or the lock would tell which names exist.
export async function takeUnknownNameGuess(db: DB, login: string, nowMs: number): Promise<AccountGuess> {
  const limit = LOGIN_LIMITS.failuresPerAccount;
  const keptUntil = new Date(nowMs + 30 * DAY_MS).toISOString();
  const taken = await mcpDbOf(db)
    .prepare(
      `INSERT INTO mcp_counters (key, n, expires_at) VALUES (?, 1, ?::timestamptz)
        ON CONFLICT (key) DO UPDATE SET n = CASE WHEN mcp_counters.n >= ?::int THEN 1 ELSE mcp_counters.n + 1 END,
              expires_at = CASE WHEN mcp_counters.n + 1 = ?::int THEN ?::timestamptz ELSE EXCLUDED.expires_at END
        WHERE mcp_counters.n < ?::int OR mcp_counters.expires_at <= ?::timestamptz RETURNING n`,
    )
    .bind(`login-name:${await sha256Hex(login)}`, keptUntil, limit, limit, new Date(nowMs + LOGIN_LIMITS.windowMs).toISOString(), limit, new Date(nowMs).toISOString())
    .first<{ n: number }>();
  if (!taken) return "locked";
  return Number(taken.n) >= limit ? "last" : "allowed";
}

// guestIp is null when an ERP relays the booking: its own site sees the guest's address, the hub only the ERP's.
export function guestBookingSlots(guestIp: string | null, linkCode: string, nowMs: number = Date.now()): Slot[] {
  const hour = Math.floor(nowMs / HOUR_MS);
  const day = Math.floor(nowMs / DAY_MS);
  const linkSlot = { key: `guest-book:link:${linkCode.slice(0, 64)}:day:${day}`, limit: GUEST_BOOKING_LIMITS.perLinkPerDay, ttlMs: 2 * DAY_MS };
  if (!guestIp) return [linkSlot];
  return [{ key: `guest-book:ip:${guestIp.slice(0, 64)}:hour:${hour}`, limit: GUEST_BOOKING_LIMITS.perIpPerHour, ttlMs: 2 * HOUR_MS }, linkSlot];
}

export async function takeGuestBookingSlot(db: DB, guestIp: string | null, linkCode: string, nowMs: number = Date.now()): Promise<boolean> {
  return (await takeSlots(mcpDbOf(db), guestBookingSlots(guestIp, linkCode, nowMs), nowMs)) < 0;
}
