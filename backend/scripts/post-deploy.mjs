#!/usr/bin/env node
// Runs after the Worker deploy. Migrations run before it, so until the new Worker takes over the old one can
// still write rows in the old shape (email meeting keys, uploader-sent file types). These files are idempotent
// and put such rows right; on a database already in the new shape they change nothing.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./db.mjs";

const DIR = "src/db/migrations";
const RERUN_AFTER_DEPLOY = ["030_meeting_person_per_company.sql", "031_meeting_file_types.sql"];
const { sql, target } = connect();

try {
  const applied = new Set((await sql`SELECT name FROM _migrations`).map((row) => row.name));
  for (const fileName of RERUN_AFTER_DEPLOY) {
    if (!applied.has(fileName)) {
      console.log(`Skipped ${fileName}: not applied yet (${target}).`);
      continue;
    }
    await sql.begin((tx) => tx.unsafe(readFileSync(join(DIR, fileName), "utf8")));
    console.log(`Re-ran ${fileName} (${target}).`);
  }
} finally {
  await sql.end();
}
