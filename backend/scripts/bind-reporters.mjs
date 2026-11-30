#!/usr/bin/env node
// Rebinds Form-imported tickets (reporter_external_id "sheet:<name>") to real user ids from map.tsv; dry run unless --apply.
import { readFileSync } from "node:fs";
import { connect } from "./db.mjs";

const [system, file] = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const apply = process.argv.includes("--apply");
if (!system || !file) {
  console.error("Usage: node scripts/bind-reporters.mjs <SYSTEM_CODE> <map.tsv> [--apply]");
  process.exit(1);
}

const reporterMap = readFileSync(file, "utf8")
  .split(/\r?\n/)
  .map((line) => line.split("\t").map((cell) => cell.trim()))
  .filter(([name, id]) => name && id)
  .map(([name, id, display]) => ({ key: `sheet:${name.replace(/\s+/g, " ").toLowerCase()}`, id, display: display || null }));

const { sql, target } = connect();
try {
  const rows = await sql`
    SELECT reporter_external_id AS key, count(*)::int AS ticket_count FROM tickets
    WHERE system_code = ${system} AND reporter_external_id LIKE 'sheet:%' GROUP BY 1 ORDER BY 2 DESC`;
  const mapped = new Map(reporterMap.map((entry) => [entry.key, entry]));
  console.log(`Target ${target}, system ${system}:`);
  for (const row of rows) {
    const entry = mapped.get(row.key);
    console.log(`  ${row.key.padEnd(22)} ${String(row.ticket_count).padStart(3)} tickets  ${entry ? `-> ${entry.id}${entry.display ? ` (${entry.display})` : ""}` : "NOT MAPPED, left as is"}`);
  }
  for (const entry of reporterMap) if (!rows.some((row) => row.key === entry.key)) console.log(`  map line ${entry.key} matches no ticket`);

  if (!apply) { console.log("\nDry run. Add --apply to write."); process.exit(0); }

  const boundCount = await sql.begin(async (tx) => {
    let total = 0;
    for (const entry of reporterMap) {
      const updateResult = await tx`
        UPDATE tickets SET reporter_external_id = ${entry.id}, reporter_name = COALESCE(${entry.display}, reporter_name)
        WHERE system_code = ${system} AND reporter_external_id = ${entry.key}`;
      total += updateResult.count;
    }
    return total;
  });
  console.log(`\nBound ${boundCount} tickets.`);
} finally {
  await sql.end();
}
