export type PageTiming = {
  system: string;
  page: string;
  device: "phone" | "desktop";
  opened: number;
  averageMs: number;
  worstMs: number;
  slow: number;
  stuck: number;
  staff: number;
  slowStaff: number;
};
export type PersonTiming = { key: string; name: string; opened: number; averageMs: number; worstMs: number; slow: number; stuck: number };
export type SlowPagesSummary = { pages: PageTiming[]; total: number; slowTotal: number; systems: { code: string; name: string }[] };

// "/purchase-orders/:id" reads as "Purchase orders › detail".
export function describePage(pattern: string): string {
  const parts = pattern
    .replace(/^phone:/, "")
    .split("/")
    .filter(Boolean)
    .map((part) => (part.startsWith(":") ? "detail" : part.replaceAll("-", " ")));
  if (!parts.length) return "Home";
  const readable = parts.join(" › ");
  return readable[0].toUpperCase() + readable.slice(1);
}

export const formatSeconds = (milliseconds: number): string => `${(milliseconds / 1000).toFixed(1)} s`;

export const formatShare = (slow: number, opened: number): string => `${slow} (${opened ? Math.round((slow / opened) * 100) : 0}%)`;

export const pickSpeedInk = (averageMs: number): string => (averageMs > 6000 ? "text-loz-red-ink" : averageMs > 3000 ? "text-loz-orange-ink" : "text-ink");
