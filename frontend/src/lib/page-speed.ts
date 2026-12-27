// How long each page takes until its figures are on the screen. The browser adds
// the times up and sends the sums every few minutes. Only a page pattern leaves
// the browser: never an id, a search text or a token.
//
// A page is open from the moment the address changes (first load: from the start
// of the page load) until its requests are answered, drawn, and no new one has
// started for half a second. Requests after that (badges, polls) are not counted.

export type PageSpeedRow = {
  page: string;
  device: "phone" | "desktop";
  // Times opened.
  n: number;
  total_ms: number;
  worst_ms: number;
  // Opened in more than 3 seconds.
  slow_n: number;
  // Not finished after 15 seconds, or left while it was still loading that long.
  stuck_n: number;
};

export const QUIET_MS = 500;
export const SLOW_MS = 3_000;
export const STUCK_MS = 15_000;
export const GIVE_UP_MS = 60_000;
export const SEND_EVERY_MS = 5 * 60_000;
const MAX_ROWS = 100;

type Opening = { page: string; startedAt: number; busy: number; doneAt: number };

export type PageSpeedDeps = {
  // Sends the sums. Must never throw and never touch the page. `leaving` = the tab is being hidden or closed.
  send: (rows: PageSpeedRow[], leaving: boolean) => void;
  isPhone: () => boolean;
  // Milliseconds since the page load started.
  now: () => number;
  // Runs once the browser has drawn what is waiting to be drawn.
  afterPaint: (run: () => void) => void;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
};

/** How long to wait for the browser to draw before going on without it. */
export const FRAME_WAIT_MS = 250;

/**
 * Runs `run` once: after the next drawn frame, or after FRAME_WAIT_MS when no frame comes.
 *
 * A window that is not being drawn (covered by another window, or in a pane that is not shown) gets no animation
 * frame at all, and the browser does not always call such a page hidden. Waiting for the frame alone left every
 * opening unfinished until the 60 s give-up, so an ordinary page was written down as stuck for a minute: a false
 * alarm on the one figure meant to be believed. Seen on 27 Dec 2026 in a browser pane that was not on screen.
 */
export function afterPaintOrWait(frame: (run: () => void) => unknown, setTimer: (run: () => void, ms: number) => unknown, run: () => void) {
  let ran = false;
  const once = () => { if (!ran) { ran = true; run(); } };
  frame(() => frame(once));
  setTimer(once, FRAME_WAIT_MS);
}

export function createPageSpeed(deps: PageSpeedDeps) {
  const sums = new Map<string, PageSpeedRow>();
  let opening: Opening | null = null;
  let quietTimer: unknown = null;
  let giveUpTimer: unknown = null;

  const stopTimers = () => {
    if (quietTimer !== null) deps.clearTimer(quietTimer);
    if (giveUpTimer !== null) deps.clearTimer(giveUpTimer);
    quietTimer = giveUpTimer = null;
  };

  const add = (page: string, ms: number) => {
    const device = deps.isPhone() ? "phone" : "desktop";
    const key = `${device} ${page}`;
    let row = sums.get(key);
    if (!row) {
      if (sums.size >= MAX_ROWS) return;
      row = { page, device, n: 0, total_ms: 0, worst_ms: 0, slow_n: 0, stuck_n: 0 };
      sums.set(key, row);
    }
    // A computer that slept in the middle would otherwise count the night.
    const whole = Math.min(GIVE_UP_MS, Math.max(0, Math.round(ms)));
    row.n += 1;
    row.total_ms += whole;
    row.worst_ms = Math.max(row.worst_ms, whole);
    if (whole > SLOW_MS) row.slow_n += 1;
    if (whole >= STUCK_MS) row.stuck_n += 1;
  };

  const finish = (at: number) => {
    if (!opening) return;
    add(opening.page, at - opening.startedAt);
    opening = null;
    stopTimers();
  };

  const waitForQuiet = (mine: Opening) => {
    if (quietTimer !== null) deps.clearTimer(quietTimer);
    quietTimer = deps.setTimer(() => {
      quietTimer = null;
      if (opening === mine && mine.busy === 0) finish(mine.doneAt);
    }, QUIET_MS);
  };

  return {
    // Call when the address or phone screen changes. `null` = a page that is not measured.
    openPage(page: string | null, startedAt: number = deps.now()) {
      // Left while still loading: only a real wait counts, not someone clicking through.
      if (opening && deps.now() - opening.startedAt > SLOW_MS) finish(deps.now());
      opening = null;
      stopTimers();
      if (!page) return;
      const mine: Opening = { page, startedAt, busy: 0, doneAt: startedAt };
      opening = mine;
      giveUpTimer = deps.setTimer(() => { if (opening === mine) finish(deps.now()); }, GIVE_UP_MS);
      deps.afterPaint(() => {
        if (opening !== mine) return;
        mine.doneAt = Math.max(mine.doneAt, deps.now());
        if (mine.busy === 0) waitForQuiet(mine);
      });
    },

    // The address was replaced while the page was opening (a redirect): the same opening goes on under the new name.
    renamePage(page: string | null) {
      if (!opening) { this.openPage(page); return; }
      if (page) opening.page = page;
      else { opening = null; stopTimers(); }
    },

    // Call before a request goes out; call the returned function when it is answered or failed.
    requestStarted(): () => void {
      const mine = opening;
      if (!mine) return () => {};
      mine.busy += 1;
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        deps.afterPaint(() => {
          mine.busy -= 1;
          if (opening !== mine) return;
          mine.doneAt = deps.now();
          if (mine.busy === 0) waitForQuiet(mine);
        });
      };
    },

    // A hidden tab runs slowly: what was being measured is dropped.
    tabHidden() {
      opening = null;
      stopTimers();
      this.flush(true);
    },

    flush(leaving: boolean) {
      if (sums.size === 0) return;
      const rows = [...sums.values()];
      sums.clear();
      deps.send(rows, leaving);
    },
  };
}

// Wires the meter to the real browser. Call once, before the app is drawn, in
// production only. `pageOf` turns a path into its pattern (/orders/:id) and
// answers null for pages that are not measured (sign-in, public links).
//
// The router calls pushState the moment someone clicks, before the new page is
// drawn, so the time includes drawing it, and the page's own requests always
// belong to it. Nothing here may ever stop a click from working.
export function startPageSpeed(wiring: {
  send: PageSpeedDeps["send"];
  isPhone: () => boolean;
  pageOf: (path: string) => string | null;
}) {
  const quietly = (run: () => void) => { try { run(); } catch { /* measuring must never disturb the page */ } };
  const speed = createPageSpeed({
    send: (rows, leaving) => quietly(() => wiring.send(rows, leaving)),
    isPhone: wiring.isPhone,
    now: () => performance.now(),
    afterPaint: (run) => afterPaintOrWait((f) => requestAnimationFrame(f), (f, ms) => window.setTimeout(f, ms), run),
    setTimer: (run, ms) => window.setTimeout(run, ms),
    clearTimer: (timer) => window.clearTimeout(timer as number),
  });

  let path = location.pathname;
  const moved = (how: "push" | "replace") => quietly(() => {
    if (location.pathname === path) return;
    path = location.pathname;
    // Nothing is drawn in a hidden tab, so an opening there would look stuck.
    if (document.hidden) return;
    if (how === "push") speed.openPage(wiring.pageOf(path));
    else speed.renamePage(wiring.pageOf(path));
  });
  const push = history.pushState, replace = history.replaceState;
  history.pushState = function (...args: Parameters<History["pushState"]>) { push.apply(this, args); moved("push"); };
  history.replaceState = function (...args: Parameters<History["replaceState"]>) { replace.apply(this, args); moved("replace"); };
  window.addEventListener("popstate", () => moved("push"), true);

  document.addEventListener("visibilitychange", () => { if (document.hidden) speed.tabHidden(); });
  window.addEventListener("pagehide", () => speed.tabHidden());
  window.setInterval(() => speed.flush(false), SEND_EVERY_MS);
  if (!document.hidden) quietly(() => speed.openPage(wiring.pageOf(path), 0));
  return speed;
}
