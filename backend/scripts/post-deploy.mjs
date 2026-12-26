#!/usr/bin/env node
// Runs after the Worker deploy. Migrations run before it, so until the new Worker takes over the old one can
// still write rows in the old shape (email meeting keys, uploader-sent file types, a temporary password with no end date). These files are idempotent
// and put such rows right. Only right after the deploy that applied them: later, an unclaimed email key must not
// go to whoever holds that email by then (e.g. a successor given a departed person's address).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { connect } from "./db.mjs";

const DIR = "src/db/migrations";
const RERUN_AFTER_DEPLOY = ["030_meeting_person_per_company.sql", "031_meeting_file_types.sql", "035_temporary_password_expiry.sql"];
const WINDOW = "1 hour";
const { sql, target } = connect();

try {
  const fresh = await sql`SELECT name FROM _migrations WHERE name = ANY(${RERUN_AFTER_DEPLOY}) AND applied_at > now() - ${WINDOW}::interval`;
  const applied = new Set(fresh.map((row) => row.name));
  // The old Worker keeps serving for a short while. Nothing to put right: no wait.
  if (applied.size > 0) await wait(60_000);
  for (const fileName of RERUN_AFTER_DEPLOY) {
    if (!applied.has(fileName)) {
      console.log(`Skipped ${fileName}: not applied in the last ${WINDOW} (${target}).`);
      continue;
    }
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe("SET LOCAL lock_timeout = '5s'");
        await tx.unsafe(readFileSync(join(DIR, fileName), "utf8"));
      });
      console.log(`Re-ran ${fileName} (${target}).`);
    } catch (error) {
      // 030's gate applies here too: a window row that would be a guess stays an unreachable email key
      // (owned by no one) rather than going to a guessed person. The message carries counts only.
      console.error(`Re-run of ${fileName} rolled back: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }
} finally {
  await sql.end();
}
