import type { Slot } from "./mcp/store";

// Per calling system, per minute. Writes follow the default; reads are higher because every reporter's unread badge polls through /sys.
// Guests (public booking) get their own smaller bucket, so a guest flood never uses up staff tickets and bookings.
export const SYS_RATE_LIMITS = { writesPerMinute: 60, readsPerMinute: 1200, guestPerMinute: 30 };

export const GUEST_REPORTER_ID = "guest";

export function sysSlots(systemCode: string, method: string, reporterId: string, nowMs: number = Date.now(), limits = SYS_RATE_LIMITS): Slot[] {
  const isRead = method === "GET" || method === "HEAD";
  const minute = Math.floor(nowMs / 60_000);
  if (reporterId === GUEST_REPORTER_ID) return [{ key: `sys:${systemCode}:guest:min:${minute}`, limit: limits.guestPerMinute, ttlMs: 2 * 60_000 }];
  return [
    {
      key: `sys:${systemCode}:${isRead ? "read" : "write"}:min:${minute}`,
      limit: isRead ? limits.readsPerMinute : limits.writesPerMinute,
      ttlMs: 2 * 60_000,
    },
  ];
}

export function secondsToNextMinute(nowMs: number = Date.now()): number {
  return Math.max(1, 60 - Math.floor((nowMs % 60_000) / 1000));
}
