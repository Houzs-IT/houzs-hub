#!/usr/bin/env node
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { connect } from "./db.mjs";

const DIR = "src/db/migrations";
const BASELINE = "000_baseline.sql";
const { sql, target } = connect();

try {
  await sql`CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
  await sql`ALTER TABLE _migrations ENABLE ROW LEVEL SECURITY`;

  const applied = new Set((await sql`SELECT name FROM _migrations`).map((r) => r.name));
  // 000_baseline.sql is migrations 001-019 in one file: a database that already ran them records it, never runs it.
  if (applied.has("019_board_rank.sql") && !applied.has(BASELINE)) {
    await sql`INSERT INTO _migrations (name) VALUES (${BASELINE})`;
    applied.add(BASELINE);
    console.log(`Recorded ${BASELINE} as applied (the database already had 001 to 019).`);
  }
  const pending = readdirSync(DIR)
    .filter((fileName) => fileName.endsWith(".sql"))
    .sort()
    .filter((fileName) => !applied.has(fileName));

  if (pending.length === 0) {
    console.log(`Nothing to apply (${applied.size} tracked, ${target}).`);
  } else {
    for (const fileName of pending) {
      console.log(`> ${fileName}`);
      try {
        await sql.begin(async (tx) => {
          await tx.unsafe(readFileSync(join(DIR, fileName), "utf8"));
          await tx`INSERT INTO _migrations (name) VALUES (${fileName})`;
        });
      } catch (error) {
        // The message only: the deploy log is public, and a database error object can echo row values.
        console.error(`${fileName} failed and was rolled back: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
        break;
      }
    }
    if (!process.exitCode) console.log(`Applied ${pending.length} migration(s) (${target}).`);
  }
} finally {
  await sql.end();
}
