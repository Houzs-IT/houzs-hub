#!/usr/bin/env node
// Dry run unless --apply. A row whose Account name already exists is skipped, so a re-run adds only new rows.
import { readFileSync } from "node:fs";
import { connect } from "./db.mjs";

const argv = process.argv.slice(2);
const file = argv.find((arg) => !arg.startsWith("--"));
const apply = argv.includes("--apply");
if (!file) {
  console.error("Usage: node scripts/import-accounts.mjs <file.tsv> [--apply]");
  process.exit(1);
}

const COLUMNS = {
  Account: "name",
  Company: "companies",
  Vendor: "vendor",
  "Main owner": "main_owner",
  "Who has control": "control",
  "it@ access": "it_access",
  "Moved to it@?": "status",
  "Bills go to": "bills_to",
  "Register rows": "register_ids",
  "Next step": "next_step",
};
const STATUS = { yes: "yes", moved: "yes", partly: "partly", "not yet": "not_yet", "can't move": "cant_move", "cant move": "cant_move" };

const lines = readFileSync(file, "utf8").replace(/^﻿/, "").split(/\r?\n/).filter((line) => line.trim());
const header = lines.shift().split("\t").map((title) => title.trim());
const missing = Object.keys(COLUMNS).filter((title) => !header.includes(title));
if (missing.length) {
  console.error(`Header is missing: ${missing.join(", ")}`);
  process.exit(1);
}

const rows = [];
for (const [lineIndex, line] of lines.entries()) {
  const cells = line.split("\t");
  const row = {};
  for (const [title, column] of Object.entries(COLUMNS)) row[column] = (cells[header.indexOf(title)] ?? "").trim();
  if (!row.name) continue;
  const status = STATUS[row.status.toLowerCase()];
  if (!status) {
    console.error(`Line ${lineIndex + 2}: unknown "Moved to it@?" value "${row.status}"`);
    process.exit(1);
  }
  rows.push({ ...row, status });
}

const { sql, target } = connect();
try {
  const existing = new Set((await sql`SELECT name FROM accounts`).map((r) => r.name));
  const fresh = rows.filter((r) => !existing.has(r.name));
  for (const account of fresh) console.log(`+ ${account.name} [${account.status}]`);
  console.log(`${fresh.length} to add, ${rows.length - fresh.length} already there (${target}).`);
  if (!apply) {
    console.log("Dry run. Add --apply to write.");
  } else if (fresh.length) {
    const now = new Date().toISOString();
    await sql`INSERT INTO accounts ${sql(fresh.map((r) => ({ ...r, created_at: now, updated_at: now, updated_by: "Import from sheet" })))}`;
    console.log(`Imported ${fresh.length} account(s).`);
  }
} finally {
  await sql.end();
}
