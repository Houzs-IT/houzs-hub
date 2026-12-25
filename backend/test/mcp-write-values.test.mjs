// The catalogue copies the hub's own lists of allowed values, so a new status or system must be added in both places.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ACCOUNT_STATUSES, BILLING_SYSTEM_CODES, CHARGE_BILLED, CHARGE_STATUSES, INVOICE_LINE_KINDS } from "../src/db/schema.ts";
import { describeClash } from "../src/services/mcp/write-values.ts";
import { checkChanges, catalogEntry, HUB_LISTS } from "../src/services/mcp/write-catalog.ts";

test("the catalogue's lists are the hub's own", () => {
  assert.deepEqual(HUB_LISTS.accountStatus, ACCOUNT_STATUSES);
  assert.deepEqual(HUB_LISTS.chargeStatus, CHARGE_STATUSES);
  assert.deepEqual(HUB_LISTS.chargeBilled, CHARGE_BILLED);
  assert.deepEqual(HUB_LISTS.billingSystem, BILLING_SYSTEM_CODES);
  assert.deepEqual(HUB_LISTS.invoiceLineKind, INVOICE_LINE_KINDS);
});

test("a wrong value inside a list is named by its place and its field", () => {
  const checked = checkChanges(catalogEntry("billing_lines_bulk"), { lines: [{ txnDate: "2026-12-01", amountMyr: 5 }, { txnDate: "2026-12-01" }] });
  assert.deepEqual(checked, { ok: false, message: "Lines 2: Amount charged is needed." });
});

test("a clash is told in plain words, without the other meeting's title", () => {
  const at = Date.parse("2026-12-14T10:00:00+08:00");
  const text = describeClash({ error: "conflict", conflict: { room: { id: 1, title: "Private", start: at, end: at + 3_600_000 }, people: [{ key: "IT:1" }], rules: [] }, suggestTime: "2026-12-14T03:00:00.000Z", suggestRooms: [{ name: "Room B" }] });
  assert.equal(text, "the room is already booked from 14 Dec 2026 10:00 to 14 Dec 2026 11:00; 1 of the people in it is already in another meeting at that time (Malaysia time). Next free time: 14 Dec 2026 11:00. Free rooms at that time: \"Room B\".");
  assert.equal(describeClash({ error: "Unknown room." }), null);
});
