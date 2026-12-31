// When an open tab takes a newer release by itself. No imports, so the node tests can load it.
export const CHECK_EVERY_MS = 60_000;
export const AWAY_MS = 2 * 60_000;
export const IDLE_MS = 10 * 60_000;
export const RELOAD_GAP_MS = 2 * 60 * 60_000;
export const LATER_MS = 30 * 60_000;
export const SAVE_SETTLE_MS = 10_000;
export const TRIED_KEY = "it-hub-version-tried";

// Writes the page sends on its own; they are not the person's work.
const BACKGROUND_WRITES = ["/api/v1/dev/presence", "/api/v1/dev/page-speed"];
// A guest booking keeps its chosen day and room in memory only, so it never reloads in place.
const MEMORY_ONLY_PAGES = ["/book/"];
const OPEN_DIALOG = "dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]";
const UNTYPED_INPUTS = ["button", "submit", "reset", "checkbox", "radio", "file", "hidden", "image"];

// Work the screen holds that no field shows: picked files, unsent replies, a code shown once.
const workProbes = new Set<() => boolean>();

export function addWorkProbe(isHeld: () => boolean): () => void {
  const probe = () => isHeld();
  workProbes.add(probe);
  return () => void workProbes.delete(probe);
}

export type VersionState = { isNewer: boolean; isBarShown: boolean; isSelfApplying: boolean };
type Moment = "page-change" | "return" | "idle";

const isField = (element: Element): boolean => /^(INPUT|TEXTAREA|SELECT)$/.test(element.tagName);

function readFieldValue(element: Element): string {
  const field = element as HTMLInputElement;
  return field.type === "checkbox" || field.type === "radio" ? String(field.checked) : String(field.value);
}

function isTypingPlace(element: Element | null): boolean {
  if (!element) return false;
  if ((element as HTMLElement).isContentEditable) return true;
  if (element.tagName === "INPUT") return !UNTYPED_INPUTS.includes((element as HTMLInputElement).type);
  return element.tagName === "TEXTAREA" || element.tagName === "SELECT";
}

export function startVersionWatch(win: Window, doc: Document, ownBuild: string, now: () => number = Date.now) {
  const loadedAt = win.performance.timeOrigin;
  // The value each field had before the person touched it; null when that was never seen.
  const touchedFields = new Map<Element, string | null>();
  const watchers = new Set<() => void>();
  let state: VersionState = { isNewer: false, isBarShown: false, isSelfApplying: false };
  let liveBuild: string | null = null;
  let pendingSaves = 0;
  let savedAt = -Infinity;
  let activeAt = now();
  let hiddenAt: number | null = null;
  let postponedUntil = 0;
  let pagePath = win.location.pathname;
  let openTicket = new URLSearchParams(win.location.search).get("selected");
  let screenNumber = 0;
  // Set once the person does anything on this screen beyond scrolling or following a link.
  let hasTouchedScreen = false;

  const isVisible = (): boolean => doc.visibilityState === "visible";
  const canApplyInPlace = (): boolean => !MEMORY_ONLY_PAGES.some((prefix) => win.location.pathname.startsWith(prefix));

  function hasChangedFields(): boolean {
    let isChanged = false;
    touchedFields.forEach((originalValue, field) => {
      if (!field.isConnected) touchedFields.delete(field);
      // data-kept: the value is saved, held in the address or declared elsewhere, so a reload keeps it.
      else if (field.closest("[data-kept]")) return;
      else if (originalValue === null || readFieldValue(field) !== originalValue) isChanged = true;
    });
    return isChanged;
  }

  // A window can hold choices and pasted files that no field shows.
  function canLoseWork(): boolean {
    return pendingSaves > 0 || [...workProbes].some((isHeld) => isHeld()) || hasChangedFields() || doc.querySelector(OPEN_DIALOG) !== null;
  }

  function isBusy(): boolean {
    return canLoseWork() || now() - savedAt < SAVE_SETTLE_MS || isTypingPlace(doc.activeElement);
  }

  // False also when the tab cannot remember what it tried, so it can never loop.
  function isUntried(): boolean {
    try {
      return win.sessionStorage.getItem(TRIED_KEY) !== liveBuild;
    } catch {
      return false;
    }
  }

  function publish(): void {
    const isNewer = liveBuild !== null && liveBuild !== ownBuild;
    const next: VersionState = {
      isNewer,
      isBarShown: isNewer && now() >= postponedUntil,
      isSelfApplying: isNewer && canApplyInPlace() && isUntried(),
    };
    if (next.isNewer === state.isNewer && next.isBarShown === state.isBarShown && next.isSelfApplying === state.isSelfApplying) return;
    state = next;
    watchers.forEach((watcher) => watcher());
  }

  function applyIfFree(): void {
    if (!liveBuild || !isVisible() || now() - loadedAt < RELOAD_GAP_MS || !isUntried() || isBusy()) return;
    try {
      win.sessionStorage.setItem(TRIED_KEY, liveBuild);
      if (win.sessionStorage.getItem(TRIED_KEY) !== liveBuild) return;
    } catch {
      return;
    }
    // A plain reload keeps the address, so the person lands on the same screen.
    win.location.reload();
  }

  async function check(moment?: Moment): Promise<void> {
    if (!isVisible()) return;
    const askedAt = now();
    const askedScreen = screenNumber;
    const answeredBuild = await win
      .fetch("/version.json", { cache: "no-store" })
      .then(async (response) => (response.ok ? ((await response.json()) as { build?: unknown }).build : null))
      .catch(() => null);
    if (typeof answeredBuild !== "string" || !answeredBuild) return;
    liveBuild = answeredBuild;
    publish();
    // A screen the person has used, or left for another while asking, is left alone; so is someone who started again.
    if (moment && state.isNewer && !hasTouchedScreen && screenNumber === askedScreen && (moment === "page-change" || activeAt <= askedAt)) applyIfFree();
  }

  const originalFetch = win.fetch;
  win.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const address = typeof input === "string" ? input : "url" in input ? input.url : input.href;
    const isSave = method !== "GET" && method !== "HEAD" && !BACKGROUND_WRITES.some((path) => address.endsWith(path));
    if (!isSave) return originalFetch.call(win, input, init);
    pendingSaves += 1;
    return originalFetch.call(win, input, init).finally(() => {
      pendingSaves -= 1;
      savedAt = now();
      activeAt = now();
    });
  };

  function handleActivity(): void {
    activeAt = now();
  }
  function handleFocus(event: Event): void {
    const field = event.target as Element;
    if (isField(field) && !touchedFields.has(field)) touchedFields.set(field, readFieldValue(field));
  }
  function handleEdit(event: Event): void {
    handleActivity();
    const field = event.target as HTMLInputElement;
    if (!isField(field)) return;
    // A picked file stays picked even after the box is emptied so it can be chosen again.
    if (field.type === "file") {
      if (field.files?.length) touchedFields.set(field, null);
    } else if (!touchedFields.has(field)) touchedFields.set(field, null);
  }
  function handleTouch(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (event.type === "click" && target?.closest?.("a[href]")) return;
    if (event.type === "keydown" && !(target && (isField(target) || target.isContentEditable))) return;
    hasTouchedScreen = true;
  }
  function handleVisibility(): void {
    if (!isVisible()) {
      hiddenAt = now();
      return;
    }
    const wasAway = hiddenAt !== null && now() - hiddenAt >= AWAY_MS;
    hiddenAt = null;
    activeAt = now();
    void check(wasAway && canApplyInPlace() ? "return" : undefined);
  }

  const activityEvents = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"];
  const listeners: [string, (event: Event) => void][] = [
    ...activityEvents.map((name): [string, () => void] => [name, handleActivity]),
    ["focusin", handleFocus],
    ["input", handleEdit],
    ["change", handleEdit],
    ...["click", "input", "change", "paste", "drop", "keydown"].map((name): [string, (event: Event) => void] => [name, handleTouch]),
    ["visibilitychange", handleVisibility],
  ];
  listeners.forEach(([name, listener]) => doc.addEventListener(name, listener, { capture: true, passive: true }));

  function tick(): void {
    if (!isVisible()) return;
    publish();
    void check(canApplyInPlace() && now() - activeAt >= IDLE_MS ? "idle" : undefined);
  }
  const timer = win.setInterval(tick, CHECK_EVERY_MS);
  void check();

  return {
    getState: (): VersionState => state,
    watch(watcher: () => void): () => void {
      watchers.add(watcher);
      return () => void watchers.delete(watcher);
    },
    // Another ticket beside the list is a fresh screen; only another page is also a moment to reload.
    async openPage(path: string, ticket: string | null): Promise<void> {
      if (path === pagePath && ticket === openTicket) return;
      const isOtherPage = path !== pagePath;
      pagePath = path;
      openTicket = ticket;
      hasTouchedScreen = false;
      screenNumber += 1;
      if (isOtherPage) await check("page-change");
    },
    postpone(): void {
      postponedUntil = now() + LATER_MS;
      publish();
    },
    refreshNow(): void {
      if (canLoseWork() && !win.confirm("Leave without saving?")) return;
      win.location.reload();
    },
    stop(): void {
      win.clearInterval(timer);
      listeners.forEach(([name, listener]) => doc.removeEventListener(name, listener, { capture: true }));
      win.fetch = originalFetch;
    },
  };
}
