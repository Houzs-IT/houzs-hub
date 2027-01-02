import { useState, useSyncExternalStore } from "react";

const MALAYSIA_OFFSET_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;

export const todayInMalaysia = (atMs = Date.now()): string => new Date(atMs + MALAYSIA_OFFSET_MS).toISOString().slice(0, 10);

const listeners = new Set<() => void>();
let midnightTimer: ReturnType<typeof setTimeout> | undefined;

function waitForMidnight() {
  clearTimeout(midnightTimer);
  midnightTimer = setTimeout(checkDay, DAY_MS - ((Date.now() + MALAYSIA_OFFSET_MS) % DAY_MS));
}
function checkDay() {
  for (const notify of [...listeners]) notify();
  waitForMidnight();
}
// A sleeping computer holds timers back, so coming back to the page checks the day too.
const checkWhenSeen = () => {
  if (document.visibilityState !== "hidden") checkDay();
};

function subscribeToDay(notify: () => void) {
  if (listeners.size === 0) {
    waitForMidnight();
    document.addEventListener("visibilitychange", checkWhenSeen);
    window.addEventListener("focus", checkWhenSeen);
    window.addEventListener("pageshow", checkWhenSeen);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (listeners.size > 0) return;
    clearTimeout(midnightTimer);
    document.removeEventListener("visibilitychange", checkWhenSeen);
    window.removeEventListener("focus", checkWhenSeen);
    window.removeEventListener("pageshow", checkWhenSeen);
  };
}

// Draws the page again when the day turns, so a page left open never keeps yesterday as today.
export const useToday = (): string => useSyncExternalStore(subscribeToDay, () => todayInMalaysia(), () => todayInMalaysia());

// Follows `current` until the person picks something else.
export function useFollowing(current: string): [string, (next: string) => void] {
  const [picked, setPicked] = useState<string | null>(null);
  return [picked ?? current, (next) => setPicked(next === current ? null : next)];
}
