// Watching when the company's domain names run out. A throwaway Postgres; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

const { checkDomainExpiry, describeDomains, findApex, lookUpExpiry, nextRow, parseExpiry, sendHubReport } = await import("../src/services/health/domain-expiry.ts");
const { getDb } = await import("../src/db/client.ts");
const { default: worker } = await import("../src/index.ts");

const DAY_MS = 86_400_000;
// 10:00 Malaysia, when the daily run starts.
const NOW = Date.parse("2026-03-02T02:00:00Z");
const inDays = (days) => new Date(NOW + days * DAY_MS).toISOString();
const state = (changes) => ({ domain: "zztest.example", expiresAt: inDays(200), outcome: "ok", failedDays: 0, ...changes });
// The shape rdap.verisign.com answered with on 2026-12-26, cut down.
const answer = (expiry) => ({
  objectClassName: "domain",
  ldhName: "ZZTEST.COM",
  events: [
    { eventAction: "registration", eventDate: "1995-08-14T04:00:00Z" },
    { eventAction: "expiration", eventDate: expiry },
    { eventAction: "last update of RDAP database", eventDate: "2026-12-26T15:04:28Z" },
  ],
});
const answerWith = async (reply) => {
  const harnessFetch = globalThis.fetch;
  globalThis.fetch = async () => reply();
  try {
    return await lookUpExpiry("zztest.com");
  } finally {
    globalThis.fetch = harnessFetch;
  }
};

test("only the expiration date is taken from a registry answer", () => {
  assert.equal(parseExpiry(answer("2027-08-13T04:00:00Z")), "2027-08-13T04:00:00.000Z");
  assert.equal(parseExpiry(answer("soon")), null);
  for (const body of [null, "zz", {}, { events: "zz" }, { events: [null, { eventAction: "registration", eventDate: "2026-01-01" }] }]) assert.equal(parseExpiry(body), null);
});

test("a date that cannot be read is its own outcome, apart from a failed look-up", async () => {
  assert.deepEqual(await answerWith(() => Response.json(answer("2027-08-13T04:00:00Z"))), { outcome: "ok", expiresAt: "2027-08-13T04:00:00.000Z" });
  assert.deepEqual(await answerWith(() => Response.json({ events: [] })), { outcome: "hidden" });
  assert.deepEqual(await answerWith(() => new Response("{}", { status: 404 })), { outcome: "hidden" });
  assert.deepEqual(await answerWith(() => new Response("no", { status: 429 })), { outcome: "failed" });
  assert.deepEqual(await answerWith(() => new Response("<html>")), { outcome: "failed" });
  assert.deepEqual(await answerWith(() => { throw new Error("zztest network"); }), { outcome: "failed" });
});

test("a .com is asked at its registry, and rdap.org only when that fails or the ending is another one", async () => {
  const harnessFetch = globalThis.fetch;
  const ask = async (domain, registryStatus) => {
    const asked = [];
    globalThis.fetch = async (target) => {
      const { hostname } = new URL(target);
      asked.push(hostname);
      return hostname === "rdap.org" ? Response.json(answer("2027-08-13T04:00:00Z")) : new Response(JSON.stringify(answer("2028-01-01T00:00:00Z")), { status: registryStatus });
    };
    try {
      return [asked, (await lookUpExpiry(domain)).expiresAt?.slice(0, 4)];
    } finally {
      globalThis.fetch = harnessFetch;
    }
  };
  assert.deepEqual(await ask("zztest.com", 200), [["rdap.verisign.com"], "2028"]);
  assert.deepEqual(await ask("zztest.com", 503), [["rdap.verisign.com", "rdap.org"], "2027"]);
  assert.deepEqual(await ask("zztest.shop", 200), [["rdap.org"], "2027"]);
});

test("subdomains are stripped and Cloudflare's own addresses skipped", () => {
  assert.equal(findApex("https://support.houzscentury.com/api/health"), "houzscentury.com");
  assert.equal(findApex("https://a.b.zztest.com.my/"), "zztest.com.my");
  assert.equal(findApex("https://ZZTEST.my"), "zztest.my");
  for (const url of ["https://zz.zztest.workers.dev", "https://zztest.pages.dev/x", "http://localhost:8787", "http://app.localhost", "http://127.0.0.1", "http://[::1]/", "not a url"]) assert.equal(findApex(url), null, url);
});

test("the nearest date decides the colour: under 30 days warns, under 14 is serious", () => {
  const statusAt = (days) => describeDomains([state({ expiresAt: inDays(days) }), state({ domain: "later.example" })], NOW).status;
  assert.deepEqual([30, 29, 14, 13, -1].map(statusAt), ["ok", "warning", "warning", "critical", "critical"]);
  const check = describeDomains([state({ domain: "later.example" }), state({ expiresAt: inDays(9) })], NOW);
  assert.deepEqual([check.value, check.label], ["9 days", "Domain names"]);
  assert.equal(check.summary, "zztest.example runs out in 9 days (11 March 2026). Renew it now, or every system on it stops opening.");
  assert.match(describeDomains([state()], NOW).summary, /^Next to renew: zztest\.example, 200 days left/);
});

test("an unreadable date never alarms, and nothing readable is not called OK", () => {
  const unread = state({ domain: "zztest.my", expiresAt: null, outcome: "hidden" });
  const mixed = describeDomains([state(), unread], NOW);
  assert.equal(mixed.status, "ok");
  assert.match(mixed.detail, /zztest\.my: the date cannot be read, check it by hand/);
  assert.deepEqual([describeDomains([unread], NOW).status, describeDomains([unread], NOW).value], ["off", "Cannot read"]);
});

test("a look-up is serious on its third day of failing, and a good answer ends the streak", () => {
  const failed = { outcome: "failed" };
  const first = nextRow("zztest.com", undefined, { outcome: "ok", expiresAt: inDays(200) }, NOW);
  const second = nextRow("zztest.com", first, failed, NOW + DAY_MS);
  const again = nextRow("zztest.com", second, failed, NOW + DAY_MS + 60_000);
  const third = nextRow("zztest.com", again, failed, NOW + 2 * DAY_MS);
  const fourth = nextRow("zztest.com", third, failed, NOW + 3 * DAY_MS);
  assert.deepEqual([second, again, third, fourth].map((row) => row.failedDays), [1, 1, 2, 3]);
  assert.equal(fourth.expiresAt, inDays(200));
  assert.equal(describeDomains([third], NOW).status, "ok");
  const serious = describeDomains([fourth], NOW);
  assert.deepEqual([serious.status, serious.value], ["critical", "Cannot check"]);
  assert.match(serious.summary, /^Could not look up zztest\.com for 3 days or more/);
  assert.equal(nextRow("zztest.com", fourth, { outcome: "hidden" }, NOW + 4 * DAY_MS).failedDays, 0);
});

test("the daily run keeps the result, and the hub's report raises the alert", async () => {
  const db = getDb(hub.env);
  await hub.sql`UPDATE health_targets SET active = 0`;
  await hub.sql`INSERT INTO health_targets (name, check_url, active, created_at, updated_at) VALUES ('ZZTEST Shop', 'https://shop.zztest.com/health', 1, '2026-03-01', '2026-03-01')`;
  const harnessFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (target) => {
    asked.push(String(target));
    return Response.json(answer(inDays(9)));
  };
  try {
    await checkDomainExpiry(db, NOW);
    await checkDomainExpiry(db, NOW);
  } finally {
    globalThis.fetch = harnessFetch;
  }
  assert.deepEqual(asked, ["https://rdap.verisign.com/com/v1/domain/zztest.com", "https://rdap.verisign.com/com/v1/domain/zztest.com"]);

  await hub.sql`INSERT INTO health_reports (system_code, received_at, ok, report) VALUES ('IT', ${inDays(-8)}, 1, '{}')`;
  await sendHubReport(db, NOW);
  const reports = await hub.sql`SELECT received_at, ok, report FROM health_reports WHERE system_code = 'IT'`;
  assert.equal(reports.length, 1);
  assert.equal(reports[0].ok, 0);
  assert.equal(reports[0].report.checks[0].status, "critical");
  // The hub measures itself too: answer time, database size, probes run, addresses failing now.
  assert.equal(reports[0].report.db.ok, true);
  assert.equal(typeof reports[0].report.db.latency_ms, "number");
  const ownKeys = reports[0].report.checks.map((entry) => entry.key);
  assert.deepEqual(ownKeys, ["domains", "background", "db_size", "probes", "probe_failures", "money_ai_cost", "money_egress"]);
  const probes = reports[0].report.checks.find((entry) => entry.key === "probes");
  assert.equal(probes.status, "critical");
  assert.match(probes.summary, /checker itself is not running/);

  const { sendHealthAlerts } = await import("../src/services/health/alerts.ts");
  await sendHubReport(db, NOW + 300_000);
  await sendHealthAlerts(hub.env, db, NOW + 300_000);
  const [alert] = await hub.sql`SELECT what FROM health_alerts WHERE key = 'report:IT:check:domains'`;
  assert.match(alert.what, /^Domain names: zztest\.com runs out in 8 days/);
});

test("a registry that throws cannot stop the morning summary", async () => {
  await hub.sql`DELETE FROM domain_expiry`;
  await hub.sql`DELETE FROM mcp_counters`;
  const mails = [];
  let lookups = 0;
  const harnessFetch = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    const url = String(target);
    if (url.startsWith("https://rdap.")) {
      lookups += 1;
      throw new Error("zztest registry down");
    }
    if (init?.body && String(init.body).includes("System health,")) mails.push(url);
    return Response.json({ id: "zztest" });
  };
  const env = { ...hub.env, RESEND_API_KEY: "zztest-mail-key", HEALTH_ALERT_TO: "it@example.test" };
  const pendingWork = [];
  try {
    await worker.scheduled({ scheduledTime: NOW }, env, { waitUntil: (work) => pendingWork.push(work), passThroughOnException: () => {} });
    await Promise.all(pendingWork);
  } finally {
    globalThis.fetch = harnessFetch;
  }
  assert.equal(lookups, 2);
  assert.equal(mails.length, 1);
  const rows = await hub.sql`SELECT domain, outcome, failed_days FROM domain_expiry`;
  assert.deepEqual(rows.map((row) => [row.domain, row.outcome, row.failed_days]), [["zztest.com", "failed", 1]]);
});

test("a name that could not be looked up is asked for again within the hour; one that answered is not", async () => {
  const db = getDb(hub.env);
  await hub.sql`DELETE FROM domain_expiry`;
  await hub.sql`UPDATE health_targets SET active = 0`;
  for (const name of ["zzfails", "zzworks"])
    await hub.sql`INSERT INTO health_targets (name, check_url, active, created_at, updated_at) VALUES (${name}, ${`https://shop.${name}.com/health`}, 1, '2026-03-01', '2026-03-01')`;
  const harnessFetch = globalThis.fetch;
  let isDown = true;
  let asked = [];
  globalThis.fetch = async (target) => {
    const url = String(target);
    if (url.startsWith("https://rdap.")) asked.push(url);
    if (isDown && url.includes("zzfails")) throw new Error("zztest registry down");
    return Response.json(answer(inDays(200)));
  };
  const hourLater = async (hours) => {
    const pendingWork = [];
    await worker.scheduled({ scheduledTime: NOW + hours * 3_600_000 }, hub.env, { waitUntil: (work) => pendingWork.push(work), passThroughOnException: () => {} });
    await Promise.all(pendingWork);
  };
  try {
    await checkDomainExpiry(db, NOW);
    isDown = false;
    asked = [];
    await hourLater(1);
    assert.deepEqual(asked, ["https://rdap.verisign.com/com/v1/domain/zzfails.com"]);
    const [row] = await hub.sql`SELECT outcome, failed_days FROM domain_expiry WHERE domain = 'zzfails.com'`;
    assert.deepEqual([row.outcome, Number(row.failed_days)], ["ok", 0]);
    asked = [];
    await hourLater(2);
    assert.deepEqual(asked, []);
  } finally {
    globalThis.fetch = harnessFetch;
  }
});
