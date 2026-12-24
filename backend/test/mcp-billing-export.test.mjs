// Vendor bills, charges and account owners as an Excel file. The cells must equal the page's own figures, and each list
// needs its page's own permission. The real app on a real Postgres; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { inflateRawSync } from "node:zlib";
import { startLiveHub } from "./support/mcp-live-hub.mjs";

const NOW = "2026-01-01T00:00:00.000Z";

function readSheet(bytes) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let entry = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    const nameLength = bytes.readUInt16LE(entry + 28);
    if (/sheet1\.xml$/.test(bytes.subarray(entry + 46, entry + 46 + nameLength).toString())) {
      const local = bytes.readUInt32LE(entry + 42);
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
      const packed = bytes.subarray(start, start + bytes.readUInt32LE(entry + 20));
      const xml = (bytes.readUInt16LE(entry + 10) === 8 ? inflateRawSync(packed) : packed).toString("utf8");
      const rows = [...xml.matchAll(/<row [^>]*>(.*?)<\/row>/gs)].map((row) => Object.fromEntries([...row[1].matchAll(/<c r="([A-Z]+)\d+"[^>]*>.*?(?:<v>|<t[^>]*>)(.*?)<\/(?:v|t)>/gs)].map((cell) => [cell[1], cell[2]])));
      const [header, ...records] = rows;
      return records.map((record) => Object.fromEntries(Object.entries(header).map(([column, name]) => [name, record[column] ?? ""])));
    }
    entry += 46 + nameLength + bytes.readUInt16LE(entry + 30) + bytes.readUInt16LE(entry + 32);
  }
  throw new Error("no sheet in the file");
}

describe("export_excel for System billing", () => {
  let hub;
  const chargeIds = {};
  const addCharge = async (key, extra) => {
    const row = { register_id: `ZZ-${key}`, vendor: `ZZTEST ${key}`, used_for: `for ${key}`, amount: null, currency: "USD", status: "confirmed", created_at: NOW, updated_at: NOW, ...extra };
    [{ id: chargeIds[key] }] = await hub.sql`INSERT INTO charges ${hub.sql(row)} RETURNING id`;
  };
  const addInvoice = (key, day, total, lineId = null) =>
    hub.sql`INSERT INTO invoices ${hub.sql({ vendor: `ZZTEST ${key}`, invoice_no: `ZZ-${day}`, invoice_date: day, total, currency: "USD", charge_id: chargeIds[key] ?? null, statement_line_id: lineId, created_at: NOW, updated_at: NOW })}`;
  before(async () => {
    hub = await startLiveHub();
    for (const table of ["invoice_lines", "invoices", "statement_lines", "charge_splits", "charges", "accounts"]) await hub.sql`DELETE FROM ${hub.sql(table)}`;
    await addCharge("Hosting", { system_code: "HC", amount: 25.5, status: "to_confirm", billed: "credit" });
    await addCharge("Shared", {});
    await addCharge("Metered", { split_by_usage: 1 });
    await hub.sql`INSERT INTO charge_splits (charge_id, system_code, percent) VALUES (${chargeIds.Shared}, 'HC', 70), (${chargeIds.Shared}, 'HK', 30)`;
    const [{ id: lineId }] = await hub.sql`INSERT INTO statement_lines ${hub.sql({ txn_date: "2026-03-05", card: "", description: "ZZTEST", register_id: "ZZ-Hosting", amount_myr: 110.5, notes: "", checked_by_hand: 0, created_at: NOW, updated_at: NOW })} RETURNING id`;
    await addInvoice("Hosting", "2026-03-04", 25.5, lineId);
    await addInvoice("Hosting", "2026-02-28", 24);
    await addInvoice("Unlinked", "2026-03-31", 5);
    await hub.sql`INSERT INTO accounts ${hub.sql({ name: "ZZTEST GitHub", vendor: "ZZTEST Vendor", main_owner: "ZZTEST Owner", status: "not_yet", created_at: NOW, updated_at: NOW })}`;
  });
  after(async () => {
    await hub?.stop();
  });
  const readExport = async (args, person = "admin") => {
    const reply = await hub.callTool(person, "export_excel", args);
    assert.equal(reply.ok, true, reply.text);
    return { summary: reply.value, rows: readSheet(Buffer.from(reply.parts[1].resource.blob, "base64")) };
  };

  test("invoices of one month: totals, the charge and the card line, both days included", async () => {
    const { summary, rows } = await readExport({ list: "invoices", from: "2026-03-01", to: "2026-03-31" });
    assert.equal(summary.rows, 2);
    assert.deepEqual(rows.map((row) => [row["Invoice date"], row.Total, row.Currency, row.Charge, row["Card line (RM)"]]), [["2026-03-31", "5", "USD", "", ""], ["2026-03-04", "25.5", "USD", "ZZ-Hosting", "110.5"]]);
    assert.equal((await readExport({ list: "invoices" })).rows.length, 3);
  });

  test("charges name the system, a shared one its parts, and an unknown bill stays blank instead of 0", async () => {
    const { rows } = await readExport({ list: "charges" });
    const page = (await hub.byHand("admin", "GET", "/api/v1/dev/billing")).body;
    assert.equal(rows.length, page.charges.length);
    const [hosting, shared] = ["ZZ-Hosting", "ZZ-Shared"].map((key) => rows.find((row) => row["Sheet ID"] === key));
    const nameOf = (code) => page.systems.find((system) => system.code === code).name;
    assert.deepEqual([hosting.System, hosting["Latest bill"]], [nameOf("HC"), "25.5"]);
    assert.deepEqual([hosting.Status, hosting.Billed], ["To confirm", "Per credit"], "the words the page shows");
    assert.match(rows.find((row) => row["Sheet ID"] === "ZZ-Metered").System, /^Shared by usage: .*see System billing$/);
    assert.deepEqual([shared.System, shared["Latest bill"]], [`${nameOf("HC")} 70%, ${nameOf("HK")} 30%`, ""]);
  });

  test("accounts, and only the columns asked for", async () => {
    const { rows, summary } = await readExport({ list: "accounts", fields: ["name", "mainOwner", "phone"] });
    assert.deepEqual(rows, [{ Account: "ZZTEST GitHub", "Main owner": "ZZTEST Owner" }]);
    assert.deepEqual(summary.fieldsNotFound, ["phone"]);
  });

  test("status words are the ones on the pages", () => {
    const readWords = (file, name) => {
      const source = fs.readFileSync(new URL(`../../frontend/src/pages/billing/${file}`, import.meta.url), "utf8");
      const block = source.slice(source.indexOf(`const ${name}`));
      return block.slice(0, block.indexOf("};"));
    };
    const source = fs.readFileSync(new URL("../src/services/mcp/billing-lists.ts", import.meta.url), "utf8");
    for (const [ours, file, theirs] of [["STATUS_WORDS", "BillingCharge.tsx", "STATUS"], ["BILLED_WORDS", "BillingCharge.tsx", "BILLED"], ["ACCOUNT_WORDS", "AccountsPage.tsx", "STATUS"]]) {
      const line = source.slice(source.indexOf(`const ${ours}`)).split("\n")[0];
      const pairs = [...line.matchAll(/(\w+): "([^"]+)"/g)];
      assert.ok(pairs.length >= 4, ours);
      for (const [, code, word] of pairs) assert.match(readWords(file, theirs), new RegExp(`${code}: (\\{ label: )?"${word}"`), `${ours} ${code}`);
    }
  });

  test("each list needs its page's own permission, both ways", async () => {
    const setPerms = (perms) => hub.sql`UPDATE users SET perm_allow = ${perms} WHERE id = 904`;
    for (const [perms, open] of [["it", ["tickets"]], ["billing_view", ["charges", "invoices"]], ["accounts_view", ["accounts"]], ["", []]]) {
      await setPerms(perms);
      for (const listName of ["tickets", "charges", "invoices", "accounts"]) {
        const reply = await hub.callTool("none", "export_excel", { list: listName });
        assert.equal(reply.ok, open.includes(listName), `${perms || "nothing"} -> ${listName}: ${reply.text.slice(0, 200)}`);
      }
    }
    await setPerms("");
  });

  test("a filter the list cannot follow is refused instead of giving everything", async () => {
    for (const [args, said] of [[{ list: "charges", from: "2026-03-01" }, /cannot be filtered by from/], [{ list: "invoices", status: "open" }, /cannot be filtered by status/], [{ list: "constructor" }, /Unknown list/], [{ list: "invoices", from: "2026-02-30" }, /YYYY-MM-DD/]]) {
      const reply = await hub.callTool("admin", "export_excel", args);
      assert.equal(reply.ok, false, JSON.stringify(args));
      assert.match(reply.text, said);
    }
  });
});
