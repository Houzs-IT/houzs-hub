import type { DB } from "../db/client";
import { mcpDbOf } from "./mcp/db";
import { takeSlots, type Slot } from "./mcp/store";

// Request limits for the public routes, kept in the same atomic counter table as the AI Connector's (mcp_counters).
const QUARTER_HOUR_MS = 15 * 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export const LOGIN_LIMITS = { failuresPerIp: 20, windowMs: QUARTER_HOUR_MS };
export const GUEST_BOOKING_LIMITS = { perIpPerHour: 10, perLinkPerDay: 60 };

export const GUEST_IP_HEADER = "X-Guest-Ip";

export const requestIp = (c: { req: { header(name: string): string | undefined } }): string => (c.req.header("CF-Connecting-IP") ?? "unknown").slice(0, 64);

const loginFailureKey = (ip: string, nowMs: number) => `login-fail:ip:${ip}:q:${Math.floor(nowMs / LOGIN_LIMITS.windowMs)}`;

export async function isLoginIpBlocked(db: DB, ip: string, nowMs: number = Date.now()): Promise<boolean> {
  const counter = await mcpDbOf(db).prepare("SELECT n FROM mcp_counters WHERE key = ? AND expires_at > ?").bind(loginFailureKey(ip, nowMs), new Date(nowMs).toISOString()).first<{ n: number }>();
  return Number(counter?.n ?? 0) >= LOGIN_LIMITS.failuresPerIp;
}

export async function countLoginFailure(db: DB, ip: string, nowMs: number = Date.now()): Promise<void> {
  await takeSlots(mcpDbOf(db), [{ key: loginFailureKey(ip, nowMs), limit: LOGIN_LIMITS.failuresPerIp, ttlMs: 2 * LOGIN_LIMITS.windowMs }], nowMs);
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
