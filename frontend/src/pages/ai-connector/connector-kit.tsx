import { goToSignIn } from "../../api/client";
import { fetchNoted } from "../../lib/load-failures";
import { NO_ANSWER_TO_READ, NO_ANSWER_TO_WRITE, sayError } from "../../lib/error-words";

// Lives beside /api/v1/dev, so it has its own fetch; an expired session goes back to login.
export async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetchNoted(`/api/v1/ai-connector${path}`, {
    credentials: "same-origin",
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  }).catch((error: unknown) => {
    if (init?.signal?.aborted) throw error;
    throw new Error(!init?.method || init.method === "GET" ? NO_ANSWER_TO_READ : NO_ANSWER_TO_WRITE);
  });
  const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
  if (response.status === 401) return goToSignIn<T>(payload.code);
  if (!response.ok) throw Object.assign(new Error(sayError(response.status, payload.error)), { status: response.status });
  return payload as T;
}
export const hub = {
  get: <T,>(path: string, _o?: { signal?: AbortSignal }) => call<T>(path, { signal: _o?.signal }),
  post: <T,>(path: string, body?: unknown) => call<T>(path, { method: "POST", body: JSON.stringify(body ?? {}) }),
  del: <T,>(path: string) => call<T>(path, { method: "DELETE" }),
};

export function Button({ variant = "primary", icon, className, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger"; icon?: React.ReactNode }) {
  const variantClass = variant === "primary" ? "btn-primary" : variant === "danger" ? "btn-default text-err border-err/40" : "btn-default";
  return (
    <button type="button" className={[variantClass, className].filter(Boolean).join(" ")} {...rest}>
      {icon}
      {children}
    </button>
  );
}

export const cn = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(" ");

export type Person = { userId: number; name: string; position: string };
export type Overview = {
  connectorUrl: string;
  stats: { connectedPeople: number; callsToday: number; refusedToday: number; waiting: number };
  limits?: { perMinute: number; exportRows: number };
  requests: (Person & { id: string; reason: string; createdAt: string | null })[];
  connected: (Person & { tokenId: string; app: string; connectedAt: string | null; lastUsedAt: string | null })[];
  allowed: (Person & { approvedAt: string | null })[];
  calls: { id: string; userId: number; name: string; app: string; tool: string; target: string; status: number; ok: boolean; note: string; ms: number; at: string | null; what: string; outcome: string }[];
  noGuide?: { tool: string; toolTitle: string; question: string; times: number; lastAt: string | null }[];
  staff: Person[];
  actions?: ActionsState;
};
export type ActionSwitch = { key: string; label: string; name?: string; changes?: string; needs?: string; isHighRisk?: boolean; hint?: string; enabled: boolean };
export type ActionsState = { enabled: boolean; confirmMinutes: number; list: ActionSwitch[] };
export type SwitchChange = { id: string; at: string | null; by: string; key: string; name: string; before: boolean; after: boolean; note: string };
export type LeakRow = { path: string; outcome: "opened" | "refused" | "error"; status: number; hidden: string[]; sensitive: string[] };

export const CARD = "card";
export const TH = "px-3 py-2 text-left text-xs font-semibold text-ink-subtle";
export const TD = "px-3 py-2 align-top text-sm text-ink";

export const when = (iso: string | null): string => {
  if (!iso) return "-";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString("en-MY", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};

export function Section({ title, sub, right, children }: { title: string; sub?: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className={cn(CARD, "overflow-hidden")}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
        <div>
          <h2 className="text-base font-semibold text-ink">{title}</h2>
          {sub && <p className="text-body text-ink-subtle">{sub}</p>}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-4 py-4 text-sm text-ink-subtle sm:px-5">{children}</p>;
}
