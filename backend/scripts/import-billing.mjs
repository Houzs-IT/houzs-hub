#!/usr/bin/env node
// Dry run unless --apply. Run import-accounts.mjs first so charges link by sheet ID; "Key last 4" is never imported.
import { readFileSync } from "node:fs";
import { connect } from "./db.mjs";

const argv = process.argv.slice(2);
const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const registerFile = arg("--register");
const cardsFile = arg("--cards");
const apply = argv.includes("--apply");
if (!registerFile && !cardsFile) {
  console.error("Usage: node scripts/import-billing.mjs [--register <register.tsv>] [--cards <cards.tsv>] [--apply]");
  process.exit(1);
}

function readTsv(file, required) {
  const lines = readFileSync(file, "utf8").replace(/^﻿/, "").split(/\r?\n/).filter((line) => line.trim());
  const header = lines.shift().split("\t").map((title) => title.trim());
  const missing = required.filter((title) => !header.includes(title));
  if (missing.length) {
    console.error(`${file}: header is missing ${missing.join(", ")}`);
    process.exit(1);
  }
  return lines.map((line) => {
    const cells = line.split("\t");
    return Object.fromEntries(header.map((title, i) => [title, (cells[i] ?? "").trim()]));
  });
}

const STATUS = { confirmed: "confirmed", "to confirm": "to_confirm", "to fill in": "to_fill_in", "not active": "not_active", cancelled: "cancelled" };
const BILLED = { monthly: "monthly", yearly: "yearly", "": "" };

function day(dateText) {
  if (!dateText) return null;
  const isoMatch = dateText.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const parsedDate = new Date(dateText);
  return Number.isNaN(parsedDate.getTime()) ? null : parsedDate.toISOString().slice(0, 10);
}

const charges = registerFile
  ? readTsv(registerFile, ["ID", "Company", "System", "Vendor", "Service type", "What it is used for", "Plan", "Latest bill (USD)", "Billed", "Card", "Status", "Last checked", "Key / setting name", "Notes"])
      .filter((registerRow) => registerRow.ID && registerRow.Vendor)
      .map((registerRow, rowIndex) => {
        const status = STATUS[registerRow.Status.toLowerCase()];
        const billed = BILLED[registerRow.Billed.toLowerCase()];
        const amount = registerRow["Latest bill (USD)"] === "" ? null : Number(registerRow["Latest bill (USD)"]);
        if (!status || billed === undefined || (amount !== null && !Number.isFinite(amount))) {
          console.error(`Register line ${rowIndex + 2} (${registerRow.ID}): unreadable Status, Billed or amount`);
          process.exit(1);
        }
        return {
          register_id: registerRow.ID,
          company: registerRow.Company,
          system: registerRow.System,
          vendor: registerRow.Vendor,
          service_type: registerRow["Service type"],
          used_for: registerRow["What it is used for"],
          plan: registerRow.Plan,
          amount: amount === null ? null : amount.toFixed(2),
          currency: "USD",
          billed,
          card: registerRow.Card,
          status,
          checked_on: day(registerRow["Last checked"]),
          key_name: registerRow["Key / setting name"],
          notes: registerRow.Notes,
        };
      })
  : [];

const cards = cardsFile
  ? readTsv(cardsFile, ["Card nickname", "Last 4 digits", "Bank", "Card holder", "Company that pays it", "Statement day", "Notes"])
      .filter((cardRow) => cardRow["Card nickname"] && !/^example/i.test(cardRow["Card nickname"]))
      .map((cardRow) => {
        if (!/^(\d{4})?$/.test(cardRow["Last 4 digits"])) {
          console.error(`Card ${cardRow["Card nickname"]}: "Last 4 digits" must be 4 digits`);
          process.exit(1);
        }
        const statementDay = Number(cardRow["Statement day"]);
        return {
          nickname: cardRow["Card nickname"],
          last4: cardRow["Last 4 digits"],
          bank: cardRow.Bank,
          holder: cardRow["Card holder"],
          company: cardRow["Company that pays it"],
          statement_day: Number.isInteger(statementDay) && statementDay >= 1 && statementDay <= 31 ? statementDay : null,
          notes: cardRow.Notes,
        };
      })
  : [];

const { sql, target } = connect();
try {
  const haveCharges = new Set((await sql`SELECT register_id FROM charges WHERE register_id <> ''`).map((r) => r.register_id));
  const haveCards = new Set((await sql`SELECT nickname FROM cards`).map((r) => r.nickname));
  // An account's register_ids is a comma list such as "H03, S04".
  const accountFor = new Map();
  for (const account of await sql`SELECT id, register_ids FROM accounts`) {
    for (const id of account.register_ids.split(",").map((part) => part.trim()).filter(Boolean)) accountFor.set(id, account.id);
  }
  const newCards = cards.filter((card) => !haveCards.has(card.nickname));
  const newCharges = charges.filter((charge) => !haveCharges.has(charge.register_id)).map((charge) => ({ ...charge, account_id: accountFor.get(charge.register_id) ?? null }));
  for (const card of newCards) console.log(`+ card ${card.nickname}`);
  for (const charge of newCharges) console.log(`+ ${charge.register_id} ${charge.vendor} [${charge.status}]${charge.account_id ? "" : " (no account linked)"}`);
  console.log(`${newCards.length} card(s) and ${newCharges.length} charge(s) to add (${target}).`);
  if (!apply) {
    console.log("Dry run. Add --apply to write.");
  } else {
    const now = new Date().toISOString();
    const stamp = { created_at: now, updated_at: now, updated_by: "Import from sheet" };
    await sql.begin(async (tx) => {
      if (newCards.length) await tx`INSERT INTO cards ${tx(newCards.map((card) => ({ ...card, ...stamp })))}`;
      if (newCharges.length) await tx`INSERT INTO charges ${tx(newCharges.map((charge) => ({ ...charge, ...stamp })))}`;
    });
    console.log("Imported.");
  }
} finally {
  await sql.end();
}
