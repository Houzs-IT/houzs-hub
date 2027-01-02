// The hub reads each system's nightly backup runs on GitHub. GitHub is answered here; a throwaway Postgres; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

const { BACKUP_TARGETS, checkBackupAge, describeBackup, hasNotSetUpStep, keyFor, lookAtBackup, readBackupChecks, readRuns } = await import("../src/services/health/backup-age.ts");
const { sendHubReport } = await import("../src/services/health/domain-expiry.ts");
const { getDb } = await import("../src/db/client.ts");

const HOUR_MS = 3_600_000;
const NOW = Date.parse("2026-03-02T02:00:00Z");
const hoursAgo = (hours) => new Date(NOW - hours * HOUR_MS).toISOString();
const target = { system: "ZZ", name: "ZZTEST System", repo: "zztest/zztest-repo", tokenSecret: "ZZTEST_TOKEN", isPublic: false, workflow: "nightly-db-backup.yml" };
const run = (id, conclusion, hours) => ({ id, conclusion, status: "completed", updated_at: hoursAgo(hours), name: "ignored" });
const jobsWith = (stepName, conclusion) => ({ jobs: [{ name: "backup", steps: [{ name: "Set up job", conclusion: "success" }, { name: stepName, conclusion }] }] });

// Answers by the part of the address after /actions/, and keeps what was asked.
const answerGitHub = (answers) => {
  const asked = [];
  const fetcher = async (url, init) => {
    asked.push({ url: String(url), authorization: init.headers.Authorization });
    const key = Object.keys(answers).find((part) => String(url).includes(part));
    const answer = key ? answers[key] : 404;
    return typeof answer === "number" ? new Response("no", { status: answer }) : Response.json(answer);
  };
  return { asked, fetcher };
};

test("a good run last night is read with the system's own key, and is fine", async () => {
  const { asked, fetcher } = answerGitHub({ "status=success": { workflow_runs: [run(7, "success", 7)] }, "status=completed": { workflow_runs: [run(7, "success", 7)] } });
  const look = await lookAtBackup(target, "zztest-key", fetcher);
  assert.deepEqual(look, { outcome: "stored", lastStoredAt: hoursAgo(7), note: "" });
  assert.deepEqual(asked.map((call) => call.url), [
    "https://api.github.com/repos/zztest/zztest-repo/actions/workflows/nightly-db-backup.yml/runs?status=success&per_page=1",
    "https://api.github.com/repos/zztest/zztest-repo/actions/workflows/nightly-db-backup.yml/runs?status=completed&per_page=1",
  ]);
  assert.ok(asked.every((call) => call.authorization === "Bearer zztest-key"));
  const check = describeBackup(target, look, NOW);
  assert.deepEqual([check.key, check.label, check.value, check.status], ["backup_zz", "Backup: ZZTEST System", "7 h ago", "ok"]);
});

test("older than 36 hours is a warning, 36 hours or less is not", () => {
  const stored = (hours) => describeBackup(target, { outcome: "stored", lastStoredAt: hoursAgo(hours), note: "" }, NOW);
  assert.equal(stored(36).status, "ok");
  assert.deepEqual([stored(37).status, stored(37).value], ["warning", "37 h ago"]);
  assert.deepEqual([stored(80).status, stored(80).value], ["warning", "3 days ago"]);
  assert.match(stored(80).summary, /^No good backup for more than 36 hours\. The last good backup was on 27 Feb/);
  const failedSince = describeBackup(target, { outcome: "failed", lastStoredAt: hoursAgo(10), note: "" }, NOW);
  assert.equal(failedSince.status, "ok");
  assert.match(failedSince.summary, /The run after it failed\.$/);
});

test("a run that fails at the set-up step is told as not set up, whatever the last good run was", async () => {
  const { asked, fetcher } = answerGitHub({
    "status=success": { workflow_runs: [] },
    "status=completed": { workflow_runs: [run(9, "failure", 3)] },
    "runs/9/jobs": jobsWith("Check the backup is set up", "failure"),
  });
  const look = await lookAtBackup(target, "zztest-key", fetcher);
  assert.deepEqual(look, { outcome: "not_set_up", lastStoredAt: null, note: "" });
  assert.equal(asked.length, 3);
  const check = describeBackup(target, look, NOW);
  assert.deepEqual([check.value, check.status], ["Not set up", "warning"]);
  assert.match(check.summary, /nothing is stored/);
  assert.equal(describeBackup(target, { ...look, lastStoredAt: hoursAgo(2) }, NOW).status, "warning");
});

test("a run that fails later is a failed backup, and no run at all is said as such", async () => {
  const failedAnswers = answerGitHub({ "status=success": { workflow_runs: [] }, "status=completed": { workflow_runs: [run(9, "failure", 3)] }, "runs/9/jobs": jobsWith("Dump the database", "failure") });
  const failedLook = await lookAtBackup(target, "zztest-key", failedAnswers.fetcher);
  assert.equal(failedLook.outcome, "failed");
  assert.deepEqual([describeBackup(target, failedLook, NOW).value, describeBackup(target, failedLook, NOW).status], ["Never", "warning"]);
  const emptyAnswers = answerGitHub({ "status=success": { workflow_runs: [] }, "status=completed": { workflow_runs: [] } });
  const emptyLook = await lookAtBackup(target, "zztest-key", emptyAnswers.fetcher);
  assert.equal(emptyLook.outcome, "none");
  assert.match(describeBackup(target, emptyLook, NOW).summary, /has not run yet/);
});

test("no key asks nothing and is shown as not connected; an answer that cannot be read is not measured", async () => {
  const { asked, fetcher } = answerGitHub({});
  const noKeyLook = await lookAtBackup(target, undefined, fetcher);
  assert.equal(asked.length, 0);
  assert.deepEqual([describeBackup(target, noKeyLook, NOW).status, describeBackup(target, noKeyLook, NOW).value], ["off", "Not connected"]);
  const refusedLook = await lookAtBackup(target, "zztest-key", answerGitHub({ "status=success": 403 }).fetcher);
  assert.deepEqual(refusedLook, { outcome: "unread", lastStoredAt: null, note: "HTTP 403" });
  const check = describeBackup(target, refusedLook, NOW);
  assert.deepEqual([check.status, check.value], ["warning", "Not measured"]);
  assert.match(check.summary, /^Could not read the runs of nightly-db-backup\.yml in zztest\/zztest-repo \(HTTP 403\)\.$/);
  const strangeLook = await lookAtBackup(target, "zztest-key", answerGitHub({ "status=success": { ok: true } }).fetcher);
  assert.deepEqual([strangeLook.outcome, strangeLook.note], ["unread", "the answer has no runs in it"]);
});

test("a public repository is read with any key the hub holds, a private one only with its own", () => {
  const open = { ...target, isPublic: true };
  const held = { ZZTEST_TOKEN: undefined, ZZTEST_OTHER: "zztest-other" };
  assert.equal(keyFor(open, held), "zztest-other");
  assert.equal(keyFor(open, { ...held, ZZTEST_TOKEN: "zztest-own" }), "zztest-own");
  assert.equal(keyFor(target, held), undefined);
  assert.equal(keyFor({ ...target, tokenSecret: null }, held), undefined);
  assert.equal(keyFor(open, {}), undefined);
});

test("a public repository with no backup workflow is a warning; the same answer for a private one is not measured", async () => {
  const open = { ...target, isPublic: true, workflow: "backup.yml" };
  const { asked, fetcher } = answerGitHub({});
  const look = await lookAtBackup(open, "zztest-key", fetcher);
  assert.match(asked[0].url, /workflows\/backup\.yml\/runs/);
  const check = describeBackup(open, look, NOW);
  assert.deepEqual([check.value, check.status], ["None", "warning"]);
  assert.match(check.summary, /^No nightly backup of our own is made/);
  assert.equal((await lookAtBackup(target, "zztest-key", fetcher)).outcome, "unread");
});

test("the set-up step of The Conts is known too", () => {
  assert.equal(hasNotSetUpStep(jobsWith("Check the secrets are there", "failure")), true);
});

test("only the id, the conclusion and a real time are taken from GitHub's answer", () => {
  assert.deepEqual(readRuns({ workflow_runs: [run(1, "success", 1), { id: "2", updated_at: hoursAgo(1) }, { id: 3, updated_at: "soon" }, null] }), [{ id: 1, conclusion: "success", updatedAt: hoursAgo(1) }]);
  assert.throws(() => readRuns(null));
  assert.equal(hasNotSetUpStep(jobsWith("Check the backup is set up", "success")), false);
  assert.equal(hasNotSetUpStep({ jobs: [null, { steps: "none" }] }), false);
  assert.equal(hasNotSetUpStep("nothing"), false);
});

test("the hourly look is kept, survives a GitHub that stops answering, and shows in the hub's own report", async () => {
  const db = getDb(hub.env);
  assert.deepEqual(await readBackupChecks(db, NOW), []);
  const goodAnswers = answerGitHub({ "status=success": { workflow_runs: [run(7, "success", 7)] }, "status=completed": { workflow_runs: [run(7, "success", 7)] } });
  await checkBackupAge(db, { GH_DISPATCH_TOKEN_HOUZS_IT: "zztest-key" }, goodAnswers.fetcher, NOW);
  const withKey = BACKUP_TARGETS.filter((backupTarget) => backupTarget.tokenSecret === "GH_DISPATCH_TOKEN_HOUZS_IT").map((backupTarget) => backupTarget.system);
  const rows = await hub.sql`SELECT system_code, outcome, last_stored_at FROM backup_checks ORDER BY system_code`;
  assert.deepEqual(rows.map((row) => row.system_code), BACKUP_TARGETS.map((backupTarget) => backupTarget.system).sort());
  for (const row of rows) assert.deepEqual([row.outcome, row.last_stored_at], withKey.includes(row.system_code) ? ["stored", hoursAgo(7)] : ["no_key", null], row.system_code);

  await checkBackupAge(db, { GH_DISPATCH_TOKEN_HOUZS_IT: "zztest-key" }, answerGitHub({ "status=success": 502 }).fetcher, NOW + 40 * HOUR_MS);
  const laterChecks = await readBackupChecks(db, NOW + 40 * HOUR_MS);
  const hubCheck = laterChecks.find((check) => check.key === "backup_it");
  assert.deepEqual([hubCheck.status, hubCheck.value], ["warning", "Not measured"]);
  assert.match(hubCheck.summary, /HTTP 502\)\. The last good backup was on /);

  await checkBackupAge(db, { GH_DISPATCH_TOKEN_HOUZS_IT: "zztest-key" }, goodAnswers.fetcher, NOW);
  await sendHubReport(db, NOW + 300_000);
  const [report] = await hub.sql`SELECT report FROM health_reports WHERE system_code = 'IT' ORDER BY received_at DESC LIMIT 1`;
  const backupChecks = report.report.checks.filter((check) => check.key.startsWith("backup_"));
  assert.deepEqual(backupChecks.map((check) => [check.key, check.status]), BACKUP_TARGETS.map((backupTarget) => [`backup_${backupTarget.system.toLowerCase()}`, backupTarget.tokenSecret ? "ok" : "off"]));
});
