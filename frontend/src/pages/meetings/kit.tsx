import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { X } from "lucide-react";
import { viewableType } from "./viewable-type";

export const cn = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

export const errorText = (error: unknown, fallback?: string): string => (error instanceof Error ? error.message : fallback ?? String(error));

export function RemovableChip({ label, removeLabel, onRemove, className }: { label: ReactNode; removeLabel: string; onRemove: () => void; className?: string }) {
  return (
    <span className={cn("inline-flex h-7 items-center gap-1 rounded-full bg-primary-soft pl-2.5 pr-1 text-meta text-primary-ink", className)}>
      {label}
      <button type="button" aria-label={removeLabel} className="tap inline-flex items-center justify-center rounded-full p-0.5" onClick={onRemove}><X size={13} /></button>
    </span>
  );
}

class MeetingsApiError extends Error {
  readonly status: number;
  readonly rawBody: string;
  constructor(message: string, status: number, rawBody: string) {
    super(message);
    this.status = status;
    this.rawBody = rawBody;
  }
}

// The page is written against /api/meetings (the ERPs' relay); here the same routes sit at /api/v1/meetings.
const url = (path: string) => path.replace(/^\/api\/meetings/, "/api/v1/meetings");

function messageOf(status: number, raw: string): string {
  try {
    const parsedBody = JSON.parse(raw) as { error?: unknown };
    if (parsedBody.error === "conflict") return "That time is taken.";
    if (typeof parsedBody.error === "string" && parsedBody.error) return parsedBody.error;
  } catch {
    /* not JSON: the plain sentence for the status */
  }
  if (status === 401) return "You are signed out. Sign in again.";
  if (status === 403) return "You do not have permission for this.";
  return "Something went wrong. Please try again.";
}

async function call<T>(method: string, path: string, body?: unknown, form?: FormData): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url(path), {
      method,
      credentials: "include",
      headers: form || body === undefined ? undefined : { "Content-Type": "application/json" },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
  } catch {
    throw new MeetingsApiError(method === "GET" ? "Could not reach the server. Check your internet connection and try again." : "No answer came back from the server, so this may still have been saved. Refresh and check before trying again.", 0, "");
  }
  const raw = await response.text();
  if (!response.ok) throw new MeetingsApiError(messageOf(response.status, raw), response.status, raw);
  return (raw ? JSON.parse(raw) : {}) as T;
}

export const api = {
  get: <T,>(path: string) => call<T>("GET", path),
  post: <T = unknown,>(path: string, body?: unknown) => call<T>("POST", path, body ?? {}),
  patch: <T = unknown,>(path: string, body?: unknown) => call<T>("PATCH", path, body ?? {}),
  postForm: <T = unknown,>(path: string, form: FormData) => call<T>("POST", path, undefined, form),
  async fetchBlob(path: string): Promise<Blob> {
    const response = await fetch(url(path), { credentials: "include" });
    if (!response.ok) throw new MeetingsApiError("That file could not be opened.", response.status, "");
    return response.blob();
  },
};

function downloadBlob(blob: Blob, fileName: string) {
  const blobUrl = URL.createObjectURL(new Blob([blob], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = fileName || "file";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
}

export async function openMeetingFile(path: string, file: { file_name: string; mime_type?: string }, keepMs: number): Promise<void> {
  const viewAs = viewableType(file.mime_type);
  if (!viewAs) {
    downloadBlob(await api.fetchBlob(path), file.file_name);
    return;
  }
  await openLoadedTab(async () => {
    const blob = await api.fetchBlob(path);
    return URL.createObjectURL(new Blob([blob], { type: viewableType(blob.type) ?? viewAs }));
  }, keepMs);
}

export async function openLoadedTab(load: () => Promise<string>, keepMs: number): Promise<void> {
  const tab = window.open("", "_blank");
  try {
    const blobUrl = await load();
    if (tab) tab.location.href = blobUrl;
    else window.location.assign(blobUrl);
    setTimeout(() => URL.revokeObjectURL(blobUrl), keepMs);
  } catch (error) {
    tab?.close();
    throw error;
  }
}

export function TabStrip<T extends string>(props: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]; className?: string }) {
  return (
    <div role="tablist" aria-label="Meetings pages" className={cn("flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line [mask-image:linear-gradient(90deg,black_85%,transparent)] sm:[mask-image:none]", props.className)}>
      {props.options.map((option) => (
        <button key={option.value} type="button" role="tab" aria-selected={option.value === props.value} onClick={() => props.onChange(option.value)}
          className={cn("tap -mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-body font-semibold", option.value === props.value ? "border-primary text-primary" : "border-transparent text-ink-subtle hover:text-ink")}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function DateField(props: { value: string; onChange: (v: string) => void; fullWidth?: boolean; min?: string; "aria-label"?: string }) {
  // The native field shows the browser's locale order (mm/dd in en-US), so its text is hidden and dd/mm/yyyy is drawn over it.
  return (
    <span className={cn("relative inline-flex", props.fullWidth && "w-full")}>
      <input type="date" aria-label={props["aria-label"]} min={props.min} value={props.value} onChange={(event) => props.onChange(event.target.value)}
        onClick={(event) => event.currentTarget.showPicker?.()}
        className={cn("tap rounded-md border border-line bg-surface text-body font-normal text-transparent", props.fullWidth ? "h-8 w-full px-3" : "h-9 px-2")} />
      <span aria-hidden="true" className={cn("pointer-events-none absolute inset-y-0 left-0 flex items-center text-body", props.fullWidth ? "px-3" : "px-2", props.value ? "text-ink" : "text-ink-muted")}>
        {props.value ? props.value.split("-").reverse().join("/") : "dd/mm/yyyy"}
      </span>
    </span>
  );
}

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const mediaQueryList = window.matchMedia(query);
    mediaQueryList.addEventListener("change", onChange);
    return () => mediaQueryList.removeEventListener("change", onChange);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}

const REFRESH = "meetings:unread-refresh";

export function useRefreshMeetingsUnread(): () => void {
  return useCallback(() => window.dispatchEvent(new Event(REFRESH)), []);
}

// 0 on any failure; polled once a minute while visible.
export function useMeetingsUnread(): number {
  const [unreadCount, setUnreadCount] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => {
      if (document.visibilityState !== "visible") return;
      fetch("/api/v1/meetings/unread", { credentials: "include" })
        .then((response) => (response.ok ? response.json() : { unread: 0 }))
        .then((unreadBody: { unread?: unknown }) => { if (live) setUnreadCount(Math.max(0, Math.floor(Number(unreadBody.unread) || 0))); })
        .catch(() => { if (live) setUnreadCount(0); });
    };
    load();
    const intervalId = window.setInterval(load, 60_000);
    window.addEventListener(REFRESH, load);
    document.addEventListener("visibilitychange", load);
    return () => { live = false; window.clearInterval(intervalId); window.removeEventListener(REFRESH, load); document.removeEventListener("visibilitychange", load); };
  }, []);
  return unreadCount;
}
