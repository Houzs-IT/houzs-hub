export type AverageSplit = { opened: number; serverMs: number; networkMs: number; codeMs: number; otherMs: number };
type Splits = { split?: AverageSplit | null; slowSplit?: AverageSplit | null };
export type PageTiming = Splits & {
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
export type PersonTiming = Splits & { key: string; name: string; opened: number; averageMs: number; worstMs: number; slow: number; stuck: number };
export type PartWaits = { key: string; label: string; hours: string; opened: number; slow: number };
export type SlowPart = PartWaits & { stuck: number; pages: { system: string; page: string; device: "phone" | "desktop"; opened: number; slow: number; worstMs: number }[] };
export type WaitedRequest = { path: string; slow: number; failed: number; worstMs: number };
export type PageDetail = { people: PersonTiming[]; parts?: (PartWaits & { worstMs: number })[]; requests?: WaitedRequest[] };
export type SlowPagesSummary = { pages: PageTiming[]; total: number; slowTotal: number; systems: { code: string; name: string }[]; parts?: SlowPart[] };

export const SPLIT_PARTS = [
  { key: "serverMs", label: "Server", fill: "bg-loz-blue-ink", meaning: "Our system was working on it" },
  { key: "networkMs", label: "Network", fill: "bg-loz-orange-ink", meaning: "On the way between the device and our system" },
  { key: "codeMs", label: "Code", fill: "bg-loz-purple-ink", meaning: "Downloading the program files: long on a slow connection or just after a release" },
  { key: "otherMs", label: "Other", fill: "bg-ink-subtlest", meaning: "Drawing the page, a request without an answer, and anything not explained" },
] as const;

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

// "/api/scm/orders/:id 12x, up to 9.1 s, 2 failed"
export const sayRequest = ({ path, slow, failed, worstMs }: WaitedRequest): string =>
  [slow ? `${path} ${slow}x, up to ${formatSeconds(worstMs)}` : path, failed ? `${failed} failed` : ""].filter(Boolean).join(", ");
