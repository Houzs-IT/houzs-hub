// The nightly backup has three rules that must never quietly disappear: the copy is encrypted
// before it leaves the runner, what R2 holds is read back and compared, and a run that is not
// set up is RED. Each test below fails when its rule is taken out.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const readFile = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const scriptPath = (name) => path.join(ROOT, "scripts", "backup", name);
const nightly = readFile(".github/workflows/nightly-db-backup.yml");
const drill = readFile(".github/workflows/backup-restore-drill.yml");
const onWindows = process.platform === "win32";

const listSteps = (workflow) => workflow.split(/\n      - /).slice(1);
const readStepTitle = (step) => /^(?:name|uses): (.+)/.exec(step)?.[1] ?? "";
const findStep = (workflow, name) => listSteps(workflow).find((step) => readStepTitle(step) === name) ?? "";
function readRunBlock(step) {
  const lines = step.split("\n");
  const at = lines.findIndex((line) => /^\s*run: \|\s*$/.test(line));
  const body = [];
  for (let i = at + 1; i < lines.length && (lines[i].trim() === "" || lines[i].startsWith("          ")); i++) body.push(lines[i]);
  return body.join("\n");
}
function runStep(workflow, name, env) {
  const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", readRunBlock(findStep(workflow, name))], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  return { status: result.status, lines: result.stdout.trim().split("\n").filter(Boolean) };
}
const makeTempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "backup-test-"));
const runBash = (args, env = {}) => spawnSync("bash", args, { env: { ...process.env, ...env }, encoding: "utf8" });

// What a reviewer would look for in the workflow text, as a list of faults.
function findFaults(workflow) {
  const titles = listSteps(workflow).map(readStepTitle);
  const findIndex = (name) => titles.indexOf(name);
  const faults = [];
  if (findIndex("Check the backup is set up") !== 0) faults.push("the set-up check is not the first step");
  if (findIndex("Encrypt the dump to the owner's key") < 0) faults.push("no encryption step");
  else if (findIndex("Encrypt the dump to the owner's key") > findIndex("Upload the encrypted files to R2, read them back and compare")) faults.push("the upload comes before the encryption");
  if (findIndex("Dump the database") > findIndex("Encrypt the dump to the owner's key")) faults.push("the dump comes after the encryption");
  if (!/seal\.sh seal backup /.test(findStep(workflow, "Encrypt the dump to the owner's key"))) faults.push("the encryption step does not seal the dump");
  const upload = findStep(workflow, "Upload the encrypted files to R2, read them back and compare");
  if (!/test ! -e backup \|\| \{[^\n]*exit 1; \}\n\s+bash scripts\/backup\/r2\.sh put sealed /.test(upload)) faults.push("the upload does not refuse a plaintext dump or does not store through r2.sh");
  if (/upload-artifact/.test(workflow.replace(/^\s*#.*$/gm, ""))) faults.push("a workflow artifact is uploaded");
  if (/continue-on-error|\n        if: /.test(workflow)) faults.push("a step may be skipped or may fail without failing the run");
  return faults;
}

test("the nightly workflow encrypts before it uploads, and the check notices when it does not", () => {
  assert.deepEqual(findFaults(nightly), []);
  const unsealed = nightly.replace(/\n      - name: Encrypt the dump[\s\S]*?(?=\n      - name: Upload)/, "");
  assert.notEqual(unsealed, nightly);
  assert.ok(findFaults(unsealed).includes("no encryption step"));
  assert.ok(findFaults(nightly.replace("test ! -e backup", "true")).length > 0);
  assert.ok(findFaults(nightly.replace("    timeout-minutes: 60", "    timeout-minutes: 60\n    continue-on-error: true")).length > 0);
});

const ALL = { DB_URL: "x", DB_URL_SECRET: "DATABASE_URL", BACKUP_R2_ACCOUNT_ID: "x", BACKUP_R2_ACCESS_KEY_ID: "x", BACKUP_R2_SECRET_ACCESS_KEY: "x", BACKUP_R2_BUCKET: "x", BACKUP_PUBKEY: "x" };

test("not set up is a red run with one line that names what is missing", () => {
  if (onWindows) return;
  const unset = runStep(nightly, "Check the backup is set up", { DB_URL_SECRET: "DATABASE_URL" });
  assert.equal(unset.status, 1);
  assert.deepEqual(unset.lines, [
    "::error::The backup is not set up, nothing stored: DATABASE_URL BACKUP_R2_ACCOUNT_ID BACKUP_R2_ACCESS_KEY_ID BACKUP_R2_SECRET_ACCESS_KEY BACKUP_R2_BUCKET BACKUP_PUBKEY missing. See docs/db-restore-runbook.md.",
  ]);
  for (const name of Object.keys(ALL).filter((key) => key !== "DB_URL_SECRET")) {
    const partly = runStep(nightly, "Check the backup is set up", { ...ALL, [name]: "" });
    assert.equal(partly.status, 1, name);
    assert.equal(partly.lines.length, 1, name);
    assert.match(partly.lines[0], new RegExp(`: ${name === "DB_URL" ? "DATABASE_URL" : name} missing\\.`));
  }
  assert.deepEqual(runStep(nightly, "Check the backup is set up", ALL), { status: 0, lines: [] });
  // Every trigger fails alike: the job has no condition that could skip the check.
  assert.doesNotMatch(nightly, /\n    if: /);
});

test("the drill is red when it is not set up, and is given no way to reach production", () => {
  if (onWindows) return;
  const unset = runStep(drill, "Check the drill is set up", {});
  assert.equal(unset.status, 1);
  assert.equal(unset.lines.length, 1);
  assert.match(unset.lines[0], /^::error::The restore drill is not set up, nothing was proven: .*BACKUP_PRIVKEY missing\./);
  const listSecrets = (workflow) => [...new Set([...workflow.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((match) => match[1]))].sort();
  assert.deepEqual(listSecrets(drill), ["BACKUP_PRIVKEY", "BACKUP_R2_ACCESS_KEY_ID", "BACKUP_R2_ACCOUNT_ID", "BACKUP_R2_BUCKET", "BACKUP_R2_SECRET_ACCESS_KEY"]);
  assert.doesNotMatch(drill, /secrets\[/);
  assert.ok(!listSecrets(nightly).includes("BACKUP_PRIVKEY"));
  assert.match(findStep(drill, "Restore and compare with the backup's own manifest"), /RESTORE_DB_URL: postgresql:\/\/postgres:drill@127\.0\.0\.1:55432\/postgres\n\s+run: bash scripts\/backup\/restore-check\.sh /);
});

function makeKeyPair(keyDir) {
  const privateKey = path.join(keyDir, "private.pem");
  assert.equal(runBash(["-c", `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "${privateKey}" 2>/dev/null`]).status, 0);
  const publicKey = runBash(["-c", `openssl pkey -in "${privateKey}" -pubout | base64 | tr -d '\\n'`]).stdout;
  return { publicKey, privateKey: fs.readFileSync(privateKey, "utf8") };
}

test("sealing really encrypts, removes the plaintext, and only the private key opens it", () => {
  if (onWindows) return;
  const workDir = makeTempDir();
  try {
    const keys = makeKeyPair(workDir);
    const marker = "PLAINTEXT-ROW-MARKER ".repeat(200);
    fs.mkdirSync(path.join(workDir, "backup"));
    fs.writeFileSync(path.join(workDir, "backup", "rows.dump"), marker);
    assert.notEqual(runBash([scriptPath("seal.sh"), "seal", path.join(workDir, "backup"), "night", path.join(workDir, "sealed")], { BACKUP_PUBKEY: "" }).status, 0);
    assert.ok(fs.existsSync(path.join(workDir, "backup", "rows.dump")));
    assert.equal(runBash([scriptPath("seal.sh"), "seal", path.join(workDir, "backup"), "night", path.join(workDir, "sealed")], { BACKUP_PUBKEY: keys.publicKey }).status, 0);
    assert.ok(!fs.existsSync(path.join(workDir, "backup")));
    assert.deepEqual(fs.readdirSync(path.join(workDir, "sealed")).sort(), ["night.key.enc", "night.tgz.enc"]);
    assert.ok(!fs.readFileSync(path.join(workDir, "sealed", "night.tgz.enc"), "latin1").includes("PLAINTEXT-ROW-MARKER"));
    fs.mkdirSync(path.join(workDir, "other"));
    const otherKeys = makeKeyPair(path.join(workDir, "other"));
    const sealedFiles = [path.join(workDir, "sealed", "night.tgz.enc"), path.join(workDir, "sealed", "night.key.enc")];
    assert.notEqual(runBash([scriptPath("seal.sh"), "open", ...sealedFiles, path.join(workDir, "wrong")], { BACKUP_PRIVKEY: otherKeys.privateKey }).status, 0);
    assert.equal(runBash([scriptPath("seal.sh"), "open", ...sealedFiles, path.join(workDir, "opened")], { BACKUP_PRIVKEY: keys.privateKey }).status, 0);
    assert.equal(fs.readFileSync(path.join(workDir, "opened", "backup", "rows.dump"), "utf8"), marker);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

// A stand-in for aws-cli that keeps objects in a folder, and can damage what it stores.
const FAKE_AWS = `#!/usr/bin/env bash
set -euo pipefail
at() { echo "$FAKE_R2/\${1#s3://}"; }
case "$2" in
  cp) from="$3"; to="$4"
      case "$from" in s3://*) from="$(at "$from")";; esac
      case "$to" in s3://*) to="$(at "$to")"; mkdir -p "$(dirname "$to")";; esac
      cp "$from" "$to"
      if [ -n "\${FAKE_R2_DAMAGE:-}" ] && [ "\${4#s3://}" != "$4" ]; then printf x >> "$to"; fi ;;
  ls) [ -d "$(at "$3")" ] || exit 1
      for entry in "$(at "$3")"*; do
        [ -e "$entry" ] || exit 1
        if [ -d "$entry" ]; then echo "                           PRE $(basename "$entry")/"; else echo "2027-01-01 00:00:00 1 $(basename "$entry")"; fi
      done ;;
esac
`;

test("a stored file is read back and compared: a damaged copy in R2 fails the run", () => {
  if (onWindows) return;
  const workDir = makeTempDir();
  try {
    fs.mkdirSync(path.join(workDir, "bin"));
    fs.writeFileSync(path.join(workDir, "bin", "aws"), FAKE_AWS, { mode: 0o755 });
    fs.mkdirSync(path.join(workDir, "sealed"));
    for (const ending of ["tgz.enc", "key.enc"]) fs.writeFileSync(path.join(workDir, "sealed", `demo-2027-01-01T1910Z.${ending}`), `ciphertext ${ending}`);
    const env = { PATH: `${path.join(workDir, "bin")}:${process.env.PATH}`, FAKE_R2: path.join(workDir, "r2"), R2_ACCOUNT: "account", R2_BUCKET: "bucket", AWS_ACCESS_KEY_ID: "x", AWS_SECRET_ACCESS_KEY: "x" };
    const stored = runBash([scriptPath("r2.sh"), "put", path.join(workDir, "sealed"), "demo"], env);
    assert.equal(stored.status, 0, stored.stderr);
    assert.equal(stored.stdout.split("\n").filter((line) => line.startsWith("read back and compared: ")).length, 4);
    for (const folder of ["daily/2027-01-01", "monthly/2027-01"]) {
      assert.deepEqual(fs.readdirSync(path.join(workDir, "r2", "bucket", "demo", folder)).sort(), ["demo-2027-01-01T1910Z.key.enc", "demo-2027-01-01T1910Z.tgz.enc"]);
    }
    const damaged = runBash([scriptPath("r2.sh"), "put", path.join(workDir, "sealed"), "demo"], { ...env, FAKE_R2_DAMAGE: "1" });
    assert.equal(damaged.status, 1);
    assert.match(damaged.stderr, /::error::demo\/daily\/2027-01-01\/[^ ]+: what R2 holds is not what was sent/);
    fs.rmSync(path.join(workDir, "sealed", "demo-2027-01-01T1910Z.key.enc"));
    assert.equal(runBash([scriptPath("r2.sh"), "put", path.join(workDir, "sealed"), "demo"], env).status, 1);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("the restore check refuses any database that is not on this machine", () => {
  if (onWindows) return;
  const refused = runBash([scriptPath("restore-check.sh"), "/nowhere"], { RESTORE_DB_URL: "postgresql://postgres:secret@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres" });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /only ever writes to a scratch database on this machine/);
  assert.doesNotMatch(refused.stdout + refused.stderr, /secret|pooler/);
});

test("the step and the workflow file the health page reads by name exist", () => {
  const backupAge = readFile("backend/src/services/health/backup-age.ts");
  const stepName = /export const NOT_SET_UP_STEP = "([^"]+)"/.exec(backupAge)[1];
  const workflowName = /export const BACKUP_WORKFLOW = "([^"]+)"/.exec(backupAge)[1];
  assert.ok(nightly.includes(`      - name: ${stepName}\n`));
  assert.ok(fs.existsSync(path.join(ROOT, ".github", "workflows", workflowName)));
});
