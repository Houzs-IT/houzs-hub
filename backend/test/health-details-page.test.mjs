// What the System health page says from a system's details: what is wrong, who handles it, and what a press would close.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register(new URL("./support/app-loader.mjs", import.meta.url));
const { buildCallSheets, buildErrorSheets, buildTransferSheets, countHidden, listCallViews, listTroubles, sayHeadline, sayRequest } = await import("../../frontend/src/pages/admin/health-details.ts");

const AT = "2026-03-01T00:00:00.000Z";
const section = (rows, total = rows.length) => ({ status: "warning", summary: "", read_at: AT, total, rows });
const transfer = (changes) => ({ key: "email_outbox", label: "Emails", status: "warning", note: "3 failed", handled_by: "IT", can_close: true, open: 143, waiting: 0, oldest_waiting_min: null, failed: 3, refused: 0, older: 140, last_good_at: null, ...changes });
const check = (key, status, changes = {}) => ({ key, label: key, value: "1", status, summary: "words", ...changes });
const report = (checks) => ({ ok: true, time: AT, db: { ok: true, latency_ms: 5 }, storage: null, counts: {}, checks, problems: [] });

test("the worst comes first, each transfer names who handles it, and an unread figure is last and not called wrong", () => {
  const sections = { transfers: section([transfer(), transfer({ key: "connect_payment_pushes", label: "Payments", status: "critical", handled_by: "Finance" }), transfer({ key: "scan_jobs", status: "ok" })]), jobs: section([]) };
  const troubles = listTroubles(report([check("backup", "warning", { summary: "Could not read the database size." }), check("jobs", "warning"), check("queues", "critical"), check("ai", "off"), check("db_load", "ok")]), sections, null);
  assert.deepEqual(troubles.map(({ what, status, handledBy, section: place }) => [what, status, handledBy, place]), [
    ["Payments", "critical", "Finance", "transfers"],
    ["jobs", "warning", "IT", "jobs"],
    ["Emails", "warning", "IT", "transfers"],
    ["backup", "not_measured", "IT", null],
  ]);
});

test("without details the report's own checks are still listed, and nobody is named", () => {
  assert.deepEqual(listTroubles(report([check("queues", "critical")]), {}, null).map(({ what, handledBy, section: place }) => [what, handledBy, place]), [["queues", "", null]]);
  assert.deepEqual(listTroubles(null, {}, null), []);
  assert.equal(listTroubles({ ...report([]), db: { ok: false, latency_ms: null, error: "no answer" } }, {}, null)[0].why, "no answer");
});

test("the question says how many of the failures are not in the list", () => {
  const items = Array(100).fill({ transfer: "email_outbox" });
  assert.equal(countHidden(transfer(), items), 43);
  assert.equal(countHidden(transfer({ open: 2 }), items), 0);
});

test("each answer of the system has its own words", () => {
  const request = { id: 1, transfer: "email_outbox", askedName: "ZZTEST Alice", askedAt: AT, state: "asked", answeredAt: AT, closed: 143, error: "no answer" };
  assert.match(sayRequest(request, "Demo ERP"), /Waiting for Demo ERP to confirm/);
  assert.match(sayRequest({ ...request, state: "done" }, "Demo ERP"), /ZZTEST Alice marked 143 as dealt with/);
  assert.match(sayRequest({ ...request, state: "failed" }, "Demo ERP"), /could not mark them as dealt with: no answer/);
  assert.match(sayRequest({ ...request, state: "expired" }, "Demo ERP"), /did not answer within 30 minutes/);
});

test("the Excel files say when they were read and how many there really are", () => {
  const [errors] = buildErrorSheets(section([{ kind: "Page stopped", place: "/orders/:id", message: "broke", count: 2, people: 1, last_at: AT }], 250));
  assert.match(errors.rows[0][0].v, /Showing 1 of 250/);
  assert.equal(errors.rows[2][2], "broke");
  const sheets = buildTransferSheets(section([transfer()]), section([{ transfer: "email_outbox", what: "Demo notice", status: "Failed", reason: "x", at: AT }], 143));
  assert.deepEqual([sheets[1].rows[2][0], sheets[1].rows[2][1]], ["Emails", "Demo notice"]);
});

test("a transfer nobody could read stays in the list, and so does the check on them all when no transfer explains it", () => {
  const queues = report([check("queues", "critical")]);
  const unread = { transfers: section([transfer({ status: "ok" }), transfer({ key: "scan_jobs", label: "Scans", status: "not_measured", note: "Could not be read", open: null })]) };
  assert.deepEqual(listTroubles(queues, unread, null).map(({ what, status }) => [what, status]), [["Scans", "not_measured"]]);
  assert.deepEqual(listTroubles(queues, { transfers: section([]) }, null).map(({ what, status }) => [what, status]), [["queues", "critical"]]);
  assert.deepEqual(listTroubles(queues, { transfers: section([transfer({ status: "ok" })]) }, null).map(({ what }) => what), ["queues"]);
});

test("the headline is never green while a figure could not be read", () => {
  const unread = check("db_memory", "warning", { value: "Not measured" });
  assert.deepEqual(sayHeadline(report([check("jobs", "ok")]), null, false), { look: "good", words: "All systems normal" });
  assert.deepEqual(sayHeadline(report([unread]), null, false), { look: "unknown", words: "Nothing wrong found, but 1 figure could not be read" });
  assert.deepEqual(sayHeadline(report([unread, check("jobs", "warning")]), null, false), { look: "warned", words: "Working, but 1 thing needs attention" });
  assert.equal(sayHeadline({ ...report([unread]), ok: false }, null, false).look, "bad");
});

test("the Excel file says when the list could not be read", () => {
  const sheets = buildTransferSheets(section([transfer()]), { status: "not_measured", summary: "Not read: the database is busy", read_at: null, total: 0, rows: [] });
  assert.equal(sheets[1].rows[0][0].v, "Not read: the database is busy");
});

test("a system that does not answer from outside is said first, even when its own last report was good", () => {
  const good = report([check("jobs", "ok")]);
  for (const fault of ["down", "stuck"]) {
    assert.equal(listTroubles(good, {}, fault)[0].status, "critical");
    for (const isStale of [false, true]) assert.equal(sayHeadline(good, fault, isStale).look, "bad");
  }
  assert.equal(listTroubles(null, {}, "down").length, 1);
  assert.equal(sayHeadline(good, null, true).look, "unknown");
});

test("each list of slow calls can be picked by its name and its period, and Excel holds them all", () => {
  const call = (view, period, name) => ({ view, period, name, company: "", count: 4, usual_ms: 100, slow_ms: 900, very_slow_ms: 950, worst_ms: 1000, total_s: 2, slow_share: "0%", database_ms: 40, database_trips: "2.0", failed: null });
  const rows = [call("Slowest", "24 hours", "GET /api/a"), call("Busiest", "24 hours", "GET /api/b"), call("Slowest", "7 days", "GET /api/c"), call("Slowest", "24 hours", "GET /api/d")];
  assert.deepEqual(listCallViews(rows).map(({ label, rows: shown }) => [label, shown.map(({ name }) => name)]), [["Slowest, 24 hours", ["GET /api/a", "GET /api/d"]], ["Busiest, 24 hours", ["GET /api/b"]], ["Slowest, 7 days", ["GET /api/c"]]]);
  const [sheet] = buildCallSheets(section(rows));
  assert.equal(sheet.rows.length, 6);
  assert.ok(sheet.rows.slice(1).every((cells) => cells.length === sheet.widths.length));
});

test("the stock check and the inside connections lead to the list that explains them", () => {
  const troubles = listTroubles(report([check("ledger", "warning"), check("connections", "critical")]), { backups: section([]), services: section([]) }, null);
  assert.deepEqual(troubles.map(({ what, section: place }) => [what, place]), [["connections", "services"], ["ledger", "backups"]]);
});

test("one email fault told by the report and by the transfers is listed once, with the people who handle it", () => {
  const transfer = (key, status) => ({ transfers: section([{ key, label: "Outgoing email", status, note: "4 never went out", handled_by: "Office" }]) });
  const shown = (email, sections) => listTroubles(report([email]), sections, null).map(({ key, handledBy }) => [key, handledBy]);
  assert.deepEqual(shown(check("email", "warning"), transfer("email", "warning")), [["transfer:email", "Office"]]);
  assert.deepEqual(shown(check("email", "warning"), transfer("email_outbox", "warning")), [["transfer:email_outbox", "Office"]]);
  assert.deepEqual(shown(check("email", "critical"), transfer("email_outbox", "ok")), [["check:email", "IT"]]);
  assert.deepEqual(shown(check("email", "critical"), transfer("email", "warning")).map(([key]) => key), ["check:email", "transfer:email"]);
  assert.deepEqual(shown(check("scans", "warning"), transfer("email", "warning")).map(([key]) => key), ["check:scans", "transfer:email"]);
});
