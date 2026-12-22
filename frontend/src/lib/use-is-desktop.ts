import { useSyncExternalStore } from "react";

// Tailwind's sm and lg breakpoints, for code that has to know the layout in JS.
export const PHONE_QUERY = "(max-width: 639px)"; // ds-allow-hardcode
const DESKTOP_QUERY = "(min-width: 1024px)"; // ds-allow-hardcode

function subscribeToDesktopQuery(onChange: () => void): () => void {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

export function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribeToDesktopQuery, () => window.matchMedia(DESKTOP_QUERY).matches);
}
