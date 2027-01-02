// A nightly backup that stopped is noticed on the day it is needed. Every hour the hub reads each system's backup
// runs on GitHub, and its own report says when the last good one was.
import { schema, type DB } from "../../db/client";
import type { HealthReport } from "../../db/schema";

type HealthCheckEntry = HealthReport["checks"][number];
type Row = typeof schema.backupChecks.$inferSelect;
export type BackupTarget = {
  system: string;
  name: string;
  repo: string;
  tokenSecret: string | null;
  /** Anyone may read the runs of a public repository, so any GitHub key the hub holds will do. */
  isPublic: boolean;
  workflow: string;
};
export type BackupLook = { outcome: Row["outcome"]; lastStoredAt: string | null; note: string };
type Run = { id: number; conclusion: string | null; updatedAt: string };

export const BACKUP_WORKFLOW = "nightly-db-backup.yml";
// The step that fails while the repository's backup secrets are missing; the workflow's test pins the name.
export const NOT_SET_UP_STEP = "Check the backup is set up";
const NOT_SET_UP_STEPS = [NOT_SET_UP_STEP, "Check the secrets are there"];
// Kept as the note of a public repository in which GitHub knows no such workflow.
const NO_WORKFLOW = "no_workflow";
// One missed night plus half a day to look at it.
const LATE_AFTER_MS = 36 * 3_600_000;
const REQUEST_TIMEOUT_MS = 20_000;

// Houzs ERP and Hookka tell their own backup in their own report.
export const BACKUP_TARGETS: BackupTarget[] = [
  { system: "IT", name: "IT Hub", repo: "Houzs-IT/houzs-hub", tokenSecret: "GH_DISPATCH_TOKEN_HOUZS_IT", isPublic: true, workflow: BACKUP_WORKFLOW },
  { system: "CARRES", name: "Carres", repo: "Houzs-IT/Carres-Portal-v2", tokenSecret: "GH_DISPATCH_TOKEN_HOUZS_IT", isPublic: true, workflow: BACKUP_WORKFLOW },
  { system: "CONTS", name: "The Conts", repo: "Houzs-IT/Conts-ERP", tokenSecret: "GH_DISPATCH_TOKEN_HOUZS_IT", isPublic: true, workflow: "backup.yml" },
  { system: "2990", name: "2990s", repo: "Houzs-IT/2990s", tokenSecret: "GH_DISPATCH_TOKEN_HOUZS_IT", isPublic: true, workflow: BACKUP_WORKFLOW },
  { system: "HR", name: "Houzs HRMS", repo: "hello-houzs/Houzs-HRMS", tokenSecret: null, isPublic: false, workflow: BACKUP_WORKFLOW },
];

/** The repository's own key, or for a public one any key the hub holds. None: nothing is asked and the check says so. */
export function keyFor(target: BackupTarget, secrets: Record<string, string | undefined>): string | undefined {
  const own = target.tokenSecret ? secrets[target.tokenSecret] : undefined;
  return own || (target.isPublic ? Object.values(secrets).find(Boolean) : undefined);
}

// GitHub's answer is untrusted: only the id, the conclusion and the time are taken from it.
export function readRuns(body: unknown): Run[] {
  const runs = (body as { workflow_runs?: unknown } | null)?.workflow_runs;
  if (!Array.isArray(runs)) throw new Error("the answer has no runs in it");
  return (runs as ({ id?: unknown; conclusion?: unknown; updated_at?: unknown } | null)[]).flatMap((run) =>
    typeof run?.id === "number" && typeof run.updated_at === "string" && !Number.isNaN(Date.parse(run.updated_at))
      ? [{ id: run.id, conclusion: typeof run.conclusion === "string" ? run.conclusion : null, updatedAt: new Date(Date.parse(run.updated_at)).toISOString() }]
      : [],
  );
}

export function hasNotSetUpStep(body: unknown): boolean {
  const jobs = (body as { jobs?: unknown } | null)?.jobs;
  if (!Array.isArray(jobs)) return false;
  return (jobs as ({ steps?: unknown } | null)[]).some((job) => {
    const steps = Array.isArray(job?.steps) ? (job.steps as ({ name?: unknown; conclusion?: unknown } | null)[]) : [];
    return steps.some((step) => typeof step?.name === "string" && NOT_SET_UP_STEPS.includes(step.name) && step.conclusion === "failure");
  });
}

export async function lookAtBackup(target: BackupTarget, token: string | undefined, fetcher: typeof fetch): Promise<BackupLook> {
  if (!token) return { outcome: "no_key", lastStoredAt: null, note: "" };
  let isWorkflowMissing = false;
  const ask = async (path: string): Promise<unknown> => {
    const response = await fetcher(`https://api.github.com/repos/${target.repo}/actions/${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "houzs-hub" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // For a private repository the same answer can mean that the key may not see it.
    if (response.status === 404 && target.isPublic && path.startsWith("workflows/")) isWorkflowMissing = true;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  };
  try {
    const [stored] = readRuns(await ask(`workflows/${target.workflow}/runs?status=success&per_page=1`));
    const [latest] = readRuns(await ask(`workflows/${target.workflow}/runs?status=completed&per_page=1`));
    const lastStoredAt = stored?.updatedAt ?? null;
    if (!latest) return { outcome: "none", lastStoredAt, note: "" };
    if (latest.conclusion === "success") return { outcome: "stored", lastStoredAt: lastStoredAt ?? latest.updatedAt, note: "" };
    const isNotSetUp = hasNotSetUpStep(await ask(`runs/${latest.id}/jobs?per_page=30`));
    return { outcome: isNotSetUp ? "not_set_up" : "failed", lastStoredAt, note: "" };
  } catch (error) {
    if (isWorkflowMissing) return { outcome: "none", lastStoredAt: null, note: NO_WORKFLOW };
    return { outcome: "unread", lastStoredAt: null, note: (error instanceof Error ? error.message : String(error)).slice(0, 100) };
  }
}

const timeFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const sayAge = (ageMs: number) => (ageMs < 48 * 3_600_000 ? `${Math.max(0, Math.floor(ageMs / 3_600_000))} h ago` : `${Math.floor(ageMs / 86_400_000)} days ago`);

export function describeBackup(target: BackupTarget, look: BackupLook, nowMs: number): HealthCheckEntry {
  const base = { key: `backup_${target.system.toLowerCase()}`, label: `Backup: ${target.name}` };
  const where = `${target.workflow} in ${target.repo}`;
  const lastGood = look.lastStoredAt ? ` The last good backup was on ${timeFormat.format(new Date(look.lastStoredAt))}.` : "";
  if (look.outcome === "no_key") return { ...base, value: "Not connected", status: "off", summary: `The hub holds no GitHub key that can read ${target.repo}, so this backup is not watched here.` };
  if (look.outcome === "unread") return { ...base, value: "Not measured", status: "warning", summary: `Could not read the runs of ${where} (${look.note || "no reason given"}).${lastGood}` };
  if (look.outcome === "not_set_up") {
    return { ...base, value: "Not set up", status: "warning", summary: `The nightly backup is not set up, so nothing is stored: the run names the missing secrets (${where}).${lastGood}` };
  }
  if (look.note === NO_WORKFLOW) {
    return { ...base, value: "None", status: "warning", summary: `No nightly backup of our own is made for this system: ${target.repo} has no ${target.workflow}. Its database provider may keep its own copy; the hub cannot see that.` };
  }
  if (!look.lastStoredAt) {
    const summary = look.outcome === "none" ? `The nightly backup has not run yet (${where}).` : `No backup has been stored yet: the run fails (${where}).`;
    return { ...base, value: "Never", status: "warning", summary };
  }
  const ageMs = nowMs - Date.parse(look.lastStoredAt);
  if (ageMs > LATE_AFTER_MS) return { ...base, value: sayAge(ageMs), status: "warning", summary: `No good backup for more than 36 hours.${lastGood} Look at the failed run of ${where}.` };
  const latestFailed = look.outcome === "failed" ? " The run after it failed." : "";
  return { ...base, value: sayAge(ageMs), status: "ok", summary: `Stored, encrypted and read back.${lastGood}${latestFailed}` };
}

// A GitHub that does not answer keeps the last good run that was read.
export async function checkBackupAge(db: DB, secrets: Record<string, string | undefined>, fetcher: typeof fetch, nowMs = Date.now()): Promise<void> {
  const backupChecks = schema.backupChecks;
  const previousRows = await db.select().from(backupChecks);
  const looks = await Promise.all(BACKUP_TARGETS.map(async (target) => ({ target, look: await lookAtBackup(target, keyFor(target, secrets), fetcher) })));
  for (const { target, look } of looks) {
    const previous = previousRows.find((previousRow) => previousRow.systemCode === target.system);
    const row: Row = {
      systemCode: target.system,
      outcome: look.outcome,
      lastStoredAt: look.outcome === "unread" ? (previous?.lastStoredAt ?? null) : look.lastStoredAt,
      note: look.note,
      checkedAt: new Date(nowMs).toISOString(),
    };
    await db.insert(backupChecks).values(row).onConflictDoUpdate({ target: backupChecks.systemCode, set: row });
  }
}

// Only what has been looked at: before the first hourly run there is nothing to say.
export async function readBackupChecks(db: DB, nowMs: number): Promise<HealthCheckEntry[]> {
  try {
    const rows = await db.select().from(schema.backupChecks);
    return BACKUP_TARGETS.flatMap((target) => {
      const row = rows.find((storedRow) => storedRow.systemCode === target.system);
      return row ? [describeBackup(target, row, nowMs)] : [];
    });
  } catch {
    return [{ key: "backup", label: "Backups", value: "-", status: "warning", summary: "Could not be read." }];
  }
}
