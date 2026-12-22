import { useEffect, useRef } from "react";

// Skips ticks while the tab is hidden and refreshes as soon as it becomes visible again.
export function usePoll(callback: () => void, intervalMs: number) {
  const latestCallback = useRef(callback);
  latestCallback.current = callback;
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") latestCallback.current();
    }, intervalMs);
    const handleVisibilityChange = () => document.visibilityState === "visible" && latestCallback.current();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [intervalMs]);
}
