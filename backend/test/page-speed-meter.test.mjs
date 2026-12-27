import test from "node:test";
import assert from "node:assert/strict";
import { afterPaintOrWait, createPageSpeed, FRAME_WAIT_MS, startPageSpeed } from "../../frontend/src/lib/page-speed.ts";

function rig() {
  let clock = 0, id = 0;
  const timers = new Map(), sent = [];
  let phone = false;
  const speed = createPageSpeed({
    send: (rows, leaving) => sent.push({ rows, leaving }),
    isPhone: () => phone,
    now: () => clock,
    afterPaint: (run) => { const at = clock + 20; timers.set(++id, { at, run }); },
    setTimer: (run, ms) => { timers.set(++id, { at: clock + ms, run }); return id; },
    clearTimer: (timer) => timers.delete(timer),
  });
  const pass = (ms) => {
    const end = clock + ms;
    for (;;) {
      const next = [...timers].filter(([, timer]) => timer.at <= end).sort((first, second) => first[1].at - second[1].at || first[0] - second[0])[0];
      if (!next) break;
      timers.delete(next[0]); clock = next[1].at; next[1].run();
    }
    clock = end;
  };
  const rows = () => { sent.length = 0; speed.flush(false); return sent[0]?.rows ?? []; };
  return { speed, pass, rows, sent, setPhone: (isOnPhone) => { phone = isOnPhone; } };
}

test("a page is timed until its last request is answered and drawn", () => {
  const meter = rig();
  meter.speed.openPage("/orders");
  const endFirst = meter.speed.requestStarted();
  meter.pass(800); const endSecond = meter.speed.requestStarted(); endFirst();
  meter.pass(1200); endSecond();
  meter.pass(600);
  assert.deepEqual(meter.rows(), [{ page: "/orders", device: "desktop", n: 1, total_ms: 2020, worst_ms: 2020, slow_n: 0, stuck_n: 0 }]);
});

test("requests that follow within half a second belong to the page, later polls do not", () => {
  const meter = rig();
  meter.speed.openPage("/a");
  const endFirst = meter.speed.requestStarted(); meter.pass(100); endFirst();
  meter.pass(300); const endSecond = meter.speed.requestStarted(); meter.pass(1000); endSecond();
  meter.pass(600);
  const endPoll = meter.speed.requestStarted(); meter.pass(9000); endPoll(); meter.pass(1000);
  const [row] = meter.rows();
  assert.equal(row.n, 1); assert.equal(row.total_ms, 1420);
});

test("a page with nothing to load is timed until it is drawn", () => {
  const meter = rig();
  meter.speed.openPage("/plain"); meter.pass(600);
  assert.equal(meter.rows()[0].total_ms, 20);
});

test("over 3 seconds is slow, 15 seconds is stuck, and it gives up after a minute", () => {
  const meter = rig();
  meter.speed.openPage("/a"); const endFirst = meter.speed.requestStarted(); meter.pass(3500); endFirst(); meter.pass(600);
  meter.speed.openPage("/a"); const endSecond = meter.speed.requestStarted(); meter.pass(16_000); endSecond(); meter.pass(600);
  meter.speed.openPage("/a"); meter.speed.requestStarted(); meter.pass(70_000);
  assert.deepEqual(meter.rows(), [{ page: "/a", device: "desktop", n: 3, total_ms: 3520 + 16_020 + 60_000, worst_ms: 60_000, slow_n: 3, stuck_n: 2 }]);
});

test("leaving a page that is still loading counts only when the wait was real", () => {
  const meter = rig();
  meter.speed.openPage("/a"); const endFirst = meter.speed.requestStarted(); meter.pass(1000);
  meter.speed.openPage("/b"); meter.speed.requestStarted(); meter.pass(4000);
  meter.speed.openPage("/c"); endFirst(); meter.pass(600);
  assert.deepEqual(meter.rows().map((row) => [row.page, row.total_ms, row.slow_n]), [["/b", 4000, 1], ["/c", 20, 0]]);
});

test("a request of the page before does not hold up the next page", () => {
  const meter = rig();
  meter.speed.openPage("/a"); const endOld = meter.speed.requestStarted(); meter.pass(200);
  meter.speed.openPage("/b"); meter.pass(300); endOld(); endOld(); meter.pass(600);
  assert.deepEqual(meter.rows().map((row) => [row.page, row.total_ms]), [["/b", 20]]);
});

test("a hidden tab drops what it was timing and sends the rest", () => {
  const meter = rig();
  meter.speed.openPage("/a"); meter.pass(600);
  meter.speed.openPage("/b"); meter.speed.requestStarted(); meter.pass(100);
  meter.speed.tabHidden();
  assert.equal(meter.sent.length, 1); assert.equal(meter.sent[0].leaving, true);
  assert.deepEqual(meter.sent[0].rows.map((row) => row.page), ["/a"]);
  meter.pass(90_000); assert.deepEqual(meter.rows(), []);
});

test("phone and desktop are kept apart, a page that is not measured leaves nothing", () => {
  const meter = rig();
  meter.speed.openPage("/a"); meter.pass(600); meter.setPhone(true);
  meter.speed.openPage("/a"); meter.pass(600);
  meter.speed.openPage(null); meter.speed.requestStarted()(); meter.pass(5000);
  assert.deepEqual(meter.rows().map((row) => [row.device, row.n]), [["desktop", 1], ["phone", 1]]);
});

test("a wait is never longer than a minute, also when the computer slept in between", () => {
  const meter = rig();
  meter.speed.openPage("/a", -8 * 3_600_000); meter.pass(600);
  assert.equal(meter.rows()[0].total_ms, 60_000);
});

test("the first load counts from the start of the page load", () => {
  const meter = rig();
  meter.pass(1500); meter.speed.openPage("/a", 0); meter.pass(600);
  assert.equal(meter.rows()[0].total_ms, 1520);
});

test("a redirect goes on under the new name and keeps the time already waited", () => {
  const meter = rig();
  meter.speed.openPage("/", 0); meter.pass(400); meter.speed.renamePage("/home"); meter.pass(600);
  assert.deepEqual(meter.rows().map((row) => [row.page, row.n]), [["/home", 1]]);
  meter.speed.openPage("/a"); meter.speed.renamePage(null); meter.pass(5000);
  assert.deepEqual(meter.rows(), []);
});

test("in the browser: a click to another page is timed, a filter in the address is not, and a fault never stops the click", () => {
  let clock = 0;
  const heard = {}, frames = [], timers = [];
  const listen = (on) => (name, run) => { (heard[on + name] ??= []).push(run); };
  const calls = [];
  const go = (...args) => { calls.push(args); globalThis.location.pathname = args[2].split("?")[0]; };
  Object.assign(globalThis, {
    location: { pathname: "/start" },
    history: { pushState: go, replaceState: go },
    requestAnimationFrame: (run) => frames.push(run),
    document: { hidden: false, addEventListener: listen("doc ") },
    window: { addEventListener: listen("win "), setInterval: () => 0, clearTimeout: (i) => { timers[i] = null; }, setTimeout: (run) => timers.push(run) - 1 },
  });
  const realNow = performance.now;
  performance.now = () => clock;
  const settle = () => { while (frames.length) frames.shift()(); timers.splice(0).forEach((run) => run?.()); };
  try {
    const sent = [];
    startPageSpeed({
      isPhone: () => false,
      pageOf: (path) => { if (path === "/broken") throw new Error("no"); return path.replace(/\/\d+/g, "/:id"); },
      send: (rows) => { sent.push(...rows); throw new Error("offline"); },
    });
    clock = 700; settle();
    clock = 1000; history.pushState(null, "", "/orders/12");
    clock = 1300; settle();
    history.pushState(null, "", "/orders/12?status=open"); settle();
    history.pushState(null, "", "/broken"); settle();
    globalThis.document.hidden = true;
    heard["doc visibilitychange"].forEach((run) => run());
    assert.deepEqual(sent.map((row) => [row.page, row.n, row.total_ms]), [["/start", 1, 700], ["/orders/:id", 1, 300]]);
    assert.equal(calls.length, 3, "every click went through");
    history.replaceState(null, "", "/orders/13"); settle();
    heard["win pagehide"].forEach((run) => run());
    assert.equal(sent.length, 2, "a page opened in a hidden tab is not timed");
  } finally { performance.now = realNow; }
});

test("a window that is not being drawn still finishes: the wait for a frame gives way to a short timer", () => {
  // No frame ever comes (a covered window, a pane that is not shown): the timer runs it, once.
  let ran = 0; const timers = [];
  afterPaintOrWait(() => {}, (run, ms) => timers.push({ run, ms }), () => { ran += 1; });
  assert.equal(ran, 0, "nothing before either comes");
  assert.equal(timers[0].ms, FRAME_WAIT_MS);
  timers[0].run();
  assert.equal(ran, 1);

  // The frame comes first (the ordinary case): it runs then, and the timer that fires later does nothing more.
  ran = 0; const frames = [], later = [];
  afterPaintOrWait((run) => frames.push(run), (run) => later.push(run), () => { ran += 1; });
  frames.shift()(); frames.shift()();
  assert.equal(ran, 1, "after the second frame, as before");
  later[0]();
  assert.equal(ran, 1, "never twice");
  assert.ok(FRAME_WAIT_MS <= 500, "short enough that it cannot hide a slow page");
});
