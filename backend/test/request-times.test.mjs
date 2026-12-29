import test from "node:test";
import assert from "node:assert/strict";
import { createPageSpeed } from "../../frontend/src/lib/page-speed.ts";
import { createRequestTimes, requestPattern } from "../../frontend/src/lib/request-times.ts";

const HOME = "https://erp.example";
const entry = (path, duration, changes = {}) => ({ name: path.startsWith("http") ? path : `${HOME}${path}`, initiatorType: "fetch", startTime: 100, duration, responseStatus: 200, ...changes });

test("only an address pattern leaves the browser, and only for our own servers", () => {
  const patterns = {
    "/api/orders/SO-2612-001?search=ZZTEST": "/api/orders/:id",
    "/api/v1/dev/tickets/42/comments": "/api/v1/dev/tickets/:id/comments",
    "/api/files/abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz": "/api/files/:id",
    "/api/people/zz%40test.example": "/api/people/:id",
    "/inbox/7f3a": "/inbox/:id",
    "https://api.example/api/scm/salesOrders": "/api/scm/salesOrders",
    "https://maps.example/tiles/1": null,
    "/assets/index-abc.js": null,
    "/api/page-speed": null,
  };
  for (const [address, pattern] of Object.entries(patterns)) assert.equal(requestPattern(address, HOME), pattern, address);
});

test("every request is counted, slow and failed ones are named, and a sleeping computer is not a wait", () => {
  const times = createRequestTimes({ pageAt: () => "/orders", isPhone: () => false, ownOrigin: HOME });
  assert.equal(times.take(), null);
  times.note(entry("/api/a", 100));
  times.note(entry("/api/a", 1500));
  times.note(entry("/api/a", 2999));
  times.note(entry("/api/a/1", 3000));
  times.note(entry("/api/a/2", 9000));
  times.note(entry("/api/b", 40, { responseStatus: 503 }));
  times.note(entry("/api/c", 40, { responseStatus: 404 }));
  times.note(entry("/api/a", 3_600_000));
  times.note(entry("/logo", 5000, { initiatorType: "img" }));
  assert.deepEqual(times.take(), {
    n: 7, over_1500: 4, over_2000: 3, failed_n: 1,
    slow: [
      { page: "/orders", device: "desktop", path: "/api/a/:id", slow_n: 2, failed_n: 0, worst_ms: 9000 },
      { page: "/orders", device: "desktop", path: "/api/b", slow_n: 0, failed_n: 1, worst_ms: 40 },
    ],
  });
  assert.equal(times.take(), null);
});

test("a request belongs to the page that was open when it was asked, and to none on a page that is not measured", () => {
  const sent = [];
  let clock = 0;
  const speed = createPageSpeed({ send: (rows, leaving, requests) => sent.push({ rows, requests }), isPhone: () => true, now: () => clock, afterPaint: () => {}, setTimer: () => 0, clearTimer: () => {}, ownOrigin: HOME });
  speed.openPage("/first");
  clock = 1000; speed.openPage("/second");
  clock = 2000; speed.openPage(null);
  clock = 3000; speed.showPage("/hidden-move");
  speed.noteRequest(entry("/api/a", 4000, { startTime: 900 }));
  speed.noteRequest(entry("/api/b", 4000, { startTime: 1500 }));
  speed.noteRequest(entry("/api/c", 4000, { startTime: 2500 }));
  speed.noteRequest(entry("/api/d", 4000, { startTime: 3500 }));
  speed.flush(false);
  assert.deepEqual(sent[0].rows, []);
  assert.deepEqual(sent[0].requests.slow.map((row) => [row.page, row.path, row.device]), [["/first", "/api/a", "phone"], ["/second", "/api/b", "phone"], ["/hidden-move", "/api/d", "phone"]]);
  assert.equal(sent[0].requests.n, 3);
});
