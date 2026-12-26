import type { DB } from "../db/client";
import { mcpDbOf } from "./mcp/db";
import { takeSlots, type Slot } from "./mcp/store";

// Request limits for the public routes, kept in the same atomic counter table as the AI Connector's (mcp_counters).
const QUARTER_HOUR_MS = 15 * 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export const LOGIN_LIMITS = { failuresPerAccount: 5, failuresPerIp: 20, windowMs: QUARTER_HOUR_MS };
export const GUEST_BOOKING_LIMITS = { perIpPerHour: 10, perLinkPerDay: 20 };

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
// True for the first refusal in a quarter hour: one line in the history per network and window, however many follow.
export const isFirstAddressRefusal = (db: DB, ip: string, nowMs: number) => takeGuess(db, `login-refused:ip:${ip}:q:${quarterHour(nowMs)}`, 1, nowMs);
export const takePasswordChangeGuess = (db: DB, userId: number, nowMs: number) => takeGuess(db, passwordChangeKey(userId, nowMs), LOGIN_LIMITS.failuresPerAccount, nowMs);
export const returnPasswordChangeGuess = (db: DB, userId: number, nowMs: number) => returnGuess(db, passwordChangeKey(userId, nowMs));

// Sign-in codes: counted per person, and the same count at sign-in and on My account.
const signInCodeKey = (userId: number, nowMs: number) => `two-step:user:${userId}:q:${quarterHour(nowMs)}`;
export const takeCodeGuess = (db: DB, userId: number, nowMs: number) => takeGuess(db, signInCodeKey(userId, nowMs), LOGIN_LIMITS.failuresPerAccount, nowMs);
export const returnCodeGuess = (db: DB, userId: number, nowMs: number) => returnGuess(db, signInCodeKey(userId, nowMs));

// Emailed reset links: a few an hour for each network, each typed name and each account. Refused requests count too.
export const RESET_LINK_LIMITS = { perNamePerHour: 3, perIpPerHour: 5 };
const resetSlot = (kind: "ip" | "name" | "user", key: string | number, limit: number, nowMs: number): Slot => ({ key: `reset-link:${kind}:${key}:hour:${Math.floor(nowMs / HOUR_MS)}`, limit, ttlMs: 2 * HOUR_MS });

export async function takeResetRequest(db: DB, ip: string, nameHash: string, nowMs: number): Promise<boolean> {
  return (await takeSlots(mcpDbOf(db), [resetSlot("ip", ip, RESET_LINK_LIMITS.perIpPerHour, nowMs), resetSlot("name", nameHash, RESET_LINK_LIMITS.perNamePerHour, nowMs)], nowMs)) < 0;
}

// Username and email are two names for one account.
export async function takeResetMail(db: DB, userId: number, nowMs: number): Promise<boolean> {
  return (await takeSlots(mcpDbOf(db), [resetSlot("user", userId, RESET_LINK_LIMITS.perNamePerHour, nowMs)], nowMs)) < 0;
}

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
