#!/usr/bin/env node
// Dry run unless --apply. Without --triage every ticket lands open and unassigned; reporter_external_id stays "sheet:<name>" until bind-reporters.mjs runs.
import { readFileSync } from "node:fs";
import { connect } from "./db.mjs";

const argv = process.argv.slice(2);
const triageAt = argv.indexOf("--triage");
const triageFile = triageAt >= 0 ? argv[triageAt + 1] : null;
const file = argv.find((arg, argIndex) => !arg.startsWith("--") && (triageAt < 0 || argIndex !== triageAt + 1));
const apply = argv.includes("--apply");
if (!file || (triageAt >= 0 && !triageFile)) {
  console.error("Usage: node scripts/import-sheet.mjs <file.tsv> [--triage <triage.tsv>] [--apply]");
  process.exit(1);
}

// Sheets quotes a cell holding newline, tab or quote; a cell that merely starts with a quote is plain.
function parseTsv(text) {
  const rows = [];
  let row = [];
  let i = 0;
  const textLength = text.length;
  while (i <= textLength) {
    let cell = "";
    let quoted = false;
    if (text[i] === '"') {
      let j = i + 1;
      let buf = "";
      for (;;) {
        if (j >= textLength) break;
        if (text[j] === '"') {
          if (text[j + 1] === '"') { buf += '"'; j += 2; continue; }
          if (j + 1 >= textLength || "\t\r\n".includes(text[j + 1])) { quoted = true; cell = buf; i = j + 1; }
          break;
        }
        buf += text[j++];
      }
    }
    if (!quoted) {
      let j = i;
      while (j < textLength && !"\t\r\n".includes(text[j])) j++;
      cell = text.slice(i, j);
      i = j;
    }
    row.push(cell);
    if (text[i] === "\t") { i++; continue; }
    if (text[i] === "\r") i++;
    i++;
    if (row.some((c) => c.trim())) rows.push(row);
    row = [];
  }
  return rows;
}

const SYSTEMS = { hookka: "HK", "houzs century": "HC", "2990s": "2990", conts: "CONTS" };
const TYPES = { bugs: "bug", bug: "bug", development: "development" };
const PRIORITIES = ["urgent", "high", "medium", "low"];
const PROGRESS = { "": "open", "on going": "in_progress", "on hold": "on_hold", testing: "testing", "on pr": "testing", done: "closed" };

// "07/09/2026 19:26:12" is 7 September, Malaysia time.
function toIso(ts) {
  const match = ts.trim().match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/);
  if (!match) return null;
  const [, day, month, year, hour, minute, second] = match;
  return new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`).toISOString();
}

const [header, ...body] = parseTsv(readFileSync(file, "utf8"));
const columnPosition = Object.fromEntries(header.map((title, columnIndex) => [title.trim().toLowerCase(), columnIndex]));
for (const requiredColumn of ["timestamp", "name", "contact number", "system", "issue title", "description", "type", "priority"]) {
  if (!(requiredColumn in columnPosition)) { console.error(`Missing column "${requiredColumn}". Got: ${header.map((x) => x.trim()).join(" | ")}`); process.exit(1); }
}

const triage = triageFile ? parseTsv(readFileSync(triageFile, "utf8")) : null;
if (triage && triage.length !== body.length) {
  console.error(`Triage has ${triage.length} rows, the Form has ${body.length}. They must line up one to one.`);
  process.exit(1);
}

const { sql, target } = connect();
const users = await sql`SELECT id, lower(name) AS name, lower(username) AS username FROM users`;
const userId = (who) => users.find((u) => u.name === who.toLowerCase() || u.username === who.toLowerCase())?.id;

const importableRows = [];
const rejectedRows = [];
for (const [rowIndex, rowCells] of body.entries()) {
  const get = (columnName) => (rowCells[columnPosition[columnName]] ?? "").trim();
  const tr = triage?.[rowIndex].map((cell) => cell.trim()) ?? [];
  const sheetId = /^(BUG|DEV)-\d+$/i.test(tr[0] ?? "") ? tr.shift() : null;
  const [startAt, endAt] = [tr[5], tr[6]].map((v) => (v ? toIso(v) : null));
  const status = triage ? PROGRESS[(tr[4] ?? "").toLowerCase()] : "open";
  const assigneeId = tr[3] ? userId(tr[3]) : null;
  const at = toIso(get("timestamp"));
  const system = SYSTEMS[get("system").toLowerCase()];
  const type = TYPES[get("type").toLowerCase()];
  const priority = get("priority").toLowerCase();
  const title = get("issue title").slice(0, 200);
  const name = get("name").replace(/\s+/g, " ").slice(0, 120);
  const rejectionReasons = [!at && "timestamp", !system && "system", !type && "type", !PRIORITIES.includes(priority) && "priority", !title && "title", !name && "name"].filter(Boolean);
  if (rowCells.length > header.length) rejectionReasons.push(`${rowCells.length} cells`);
  if (triage && tr[1] !== title) rejectionReasons.push(`triage row ${rowIndex + 1} is "${tr[1]}"`);
  if (triage && tr[0]?.toLowerCase() !== priority) rejectionReasons.push(`triage priority ${tr[0]}`);
  if (!status) rejectionReasons.push(`progress "${tr[4]}"`);
  if (assigneeId === undefined) rejectionReasons.push(`no hub user "${tr[3]}"`);
  if ((tr[5] && !startAt) || (tr[6] && !endAt)) rejectionReasons.push(`start/end time "${tr[5]}" "${tr[6]}"`);
  if (rejectionReasons.length) { rejectedRows.push({ ts: get("timestamp"), title, why: rejectionReasons.join(", ") }); continue; }
  const phone = get("contact number");
  const photos = get("submit photo");
  const description = (get("description") + (photos ? `\n\nPhotos: ${photos}` : "")).slice(0, 10000);
  importableRows.push({
    legacy: sheetId || get("timestamp"),
    at,
    system,
    type,
    priority,
    title,
    description,
    name,
    reporterId: `sheet:${name.toLowerCase()}`,
    phone: /\d/.test(phone) ? phone.slice(0, 40) : null,
    status,
    assigneeId,
    developer: tr[3] || "-",
    occurredAt: toIso(get("date and time issue occurred")),
    startAt,
    endAt,
    note: tr[7] || null,
  });
}
importableRows.sort((a, b) => a.at.localeCompare(b.at));

const tally = (field) => Object.entries(importableRows.reduce((counts, row) => ((counts[row[field]] = (counts[row[field]] ?? 0) + 1), counts), {})).map(([value, count]) => `${value} ${count}`).join(", ");
console.log(`Parsed ${body.length} rows: ${importableRows.length} importable, ${rejectedRows.length} rejected.`);
console.log(`System: ${tally("system")} | Type: ${tally("type")} | Priority: ${tally("priority")} | Status: ${tally("status")} | Developer: ${tally("developer")}`);
if (importableRows.length) console.log(`Dates (UTC): ${importableRows[0].at} to ${importableRows.at(-1).at}`);
for (const rejected of rejectedRows) console.log(`  REJECTED ${rejected.ts} "${rejected.title}": ${rejected.why}`);

try {
  const existing = new Set((await sql`SELECT system_code || '|' || legacy_code AS legacy_key FROM tickets WHERE legacy_code IS NOT NULL`).map((row) => row.legacy_key));
  const todo = importableRows.filter((importRow) => !existing.has(`${importRow.system}|${importRow.legacy}`));
  console.log(`Target ${target}: ${importableRows.length - todo.length} already imported, ${todo.length} to add.`);
  for (const importRow of todo) console.log(`  ${importRow.legacy}  ${importRow.system} ${importRow.type.padEnd(11)} ${importRow.priority.padEnd(6)} ${importRow.status.padEnd(11)} ${importRow.developer.padEnd(7)} ${importRow.name.padEnd(14)} ${importRow.title.slice(0, 70)}`);

  if (!apply) { console.log("\nDry run. Add --apply to write."); process.exit(0); }

  // One transaction: a failure part-way burns no ticket numbers and leaves no half rows.
  const codes = await sql.begin(async (tx) => {
    const importedCodes = [];
    for (const importRow of todo) {
      const [{ next }] = await tx`UPDATE ticket_sequences SET next_n = next_n + 1 WHERE system_code = ${importRow.system} RETURNING next_n AS next`;
      const code = `${importRow.system}-${String(next - 1).padStart(4, "0")}`;
      const closedAt = importRow.status === "closed" ? importRow.endAt ?? importRow.at : null;
      const [{ id }] = await tx`
        INSERT INTO tickets (code, legacy_code, system_code, type, priority, status, title, description,
          occurred_at, reporter_external_id, reporter_name, reporter_phone, assignee_id, picked_up_at, resolved_at, closed_at,
          last_public_activity_at, last_public_actor, reporter_seen_at, created_at, updated_at)
        VALUES (${code}, ${importRow.legacy}, ${importRow.system}, ${importRow.type}, ${importRow.priority}, ${importRow.status}, ${importRow.title}, ${importRow.description},
          ${importRow.occurredAt}, ${importRow.reporterId}, ${importRow.name}, ${importRow.phone}, ${importRow.assigneeId}, ${importRow.startAt}, ${closedAt}, ${closedAt},
          ${importRow.at}, 'reporter', ${importRow.at}, ${importRow.at}, ${importRow.at})
        RETURNING id`;
      await tx`
        INSERT INTO ticket_events (ticket_id, kind, visibility, author_kind, author_name, created_at)
        VALUES (${id}, 'created', 'public', 'reporter', ${importRow.name}, ${importRow.at})`;
      if (importRow.note) {
        await tx`
          INSERT INTO ticket_events (ticket_id, kind, visibility, author_kind, author_name, body, created_at)
          VALUES (${id}, 'comment', 'internal', 'system', 'Sheet import', ${importRow.note}, ${importRow.startAt ?? importRow.at})`;
      }
      importedCodes.push(code);
    }
    return importedCodes;
  });
  console.log(codes.length ? `\nImported ${codes.length}: ${codes[0]} to ${codes.at(-1)}.` : "\nNothing to import.");
} finally {
  await sql.end();
}
