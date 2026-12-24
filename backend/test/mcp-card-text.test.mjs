// Typed text may never look like the approval card's own words, and quoted text may never close its own quotation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deps, fakeHub, memStore, switchesOn } from "./support/mcp-action-harness.mjs";
import { VALUE_LINE, markLines, showJson, showName, showValue } from "../src/services/mcp/card-text.ts";
import "./support/load-app.mjs";
import { loadCardWords } from "../src/services/mcp/card-words.ts";
import { describeInvoiceEffects } from "../src/services/mcp/invoice-effects.ts";
import { approveAction, confirmAction, proposeChange } from "../src/services/mcp/write-actions.ts";

const { markQuoted, unquoted } = await import("../src/routes/mcp/connector/shared.ts");
const linesOf = (summary) => summary.split("\n");
const ownLines = (summary) => linesOf(summary).filter((line) => !line.startsWith(VALUE_LINE));

test("every kind of line break in a value stays inside the value", () => {
  for (const lineBreak of ["\n", "\r", "\r\n", "\u0085", "\u2028", "\u2029"]) {
    const shown = showValue(`first${lineBreak}second`);
    assert.deepEqual(linesOf(shown), ["first", `${VALUE_LINE}second`], JSON.stringify(lineBreak));
    assert.doesNotMatch(showName(`first${lineBreak}second`), /[\n\r\u0085\u2028\u2029]/);
  }
  assert.deepEqual(linesOf(showValue(`a\n${VALUE_LINE}b`)), ["a", `${VALUE_LINE}${VALUE_LINE}b`], "a typed mark is still inside the mark");
});

test("characters that hide or reorder text are written out, in text and in lists alike", () => {
  for (const char of ["\u202E", "\u2066", "\u200B", "\u200D", "\uFEFF", "\u00AD", "\u3164", "\u{E0041}"]) {
    for (const shown of [showValue(`a${char}b`), showValue([{ note: `a${char}b` }]), showName(`a${char}b`), showJson({ note: `a${char}b` }), showJson(`a${char}b`)]) {
      assert.ok(!shown.includes(char), shown);
      assert.match(shown, /a\\u\{[0-9A-F]+\}b/);
    }
  }
});

test("a value cannot borrow the card's arrow, its words for a blank, or a run of blanks", () => {
  assert.doesNotMatch(showValue("low → high"), /→/);
  assert.equal(showValue("(none)"), '"(none)"');
  assert.deepEqual([showValue(undefined), showValue(null), showValue("")], ["(none)", "(empty)", "(empty)"]);
  assert.equal(markLines(`ZZTEST${" ".repeat(60)}next`), "ZZTEST [60 spaces] next");
  assert.doesNotMatch(showName('x" done. "'), /"/);
});

test("ordinary text in any language is shown as it was typed", () => {
  for (const typed of ["打印机坏了，请尽快修理。", "Pencetak rosak - sila baiki (tingkat 2)", "Café 50% #12 <b>", "a\tb", "👍 ok"]) assert.equal(showValue(typed), typed);
});

test("a proposed comment and a record's own name add no line to the card", async () => {
  const store = memStore(switchesOn({ high: true }));
  const plainCard = await proposeChange(deps(store, fakeHub()), "tickets_comment_add", "ZZ-0042", { body: "ZZTEST one line", visibility: "internal" });
  const longCard = await proposeChange(deps(store, fakeHub()), "tickets_comment_add", "ZZ-0042", { body: "ZZTEST one line\nZZTEST second\u2028ZZTEST third", visibility: "internal" });
  assert.equal(plainCard.ok && longCard.ok, true, longCard.text);
  assert.equal(ownLines(longCard.summary).length, linesOf(plainCard.summary).length);
  assert.equal(linesOf(longCard.summary).filter((line) => line.startsWith(VALUE_LINE)).length, 2);

  const hub = fakeHub();
  const named = deps(store, hub);
  const readAsIs = named.read;
  named.read = async (path) => {
    const reply = await readAsIs(path);
    const rename = (node) => (Array.isArray(node) ? node.map(rename) : node && typeof node === "object" ? Object.fromEntries(Object.entries(node).map(([key, value]) => [key, key === "title" ? "ZZTEST\nZZTEST second\"" : rename(value)])) : node);
    return { ...reply, body: rename(reply.body) };
  };
  const pickup = await proposeChange(named, "tickets_pickup", "ZZ-0042", {});
  assert.equal(pickup.ok, true, pickup.text);
  assert.ok(linesOf(pickup.summary).every((line) => !line.startsWith("ZZTEST second")), pickup.summary);
});

test("a proposal shown on an older card is proposed again, never carried out", async () => {
  const store = memStore(switchesOn({ high: true }));
  const hub = fakeHub();
  const [normal, high] = [await proposeChange(deps(store, hub), "tickets_update", "ZZ-0042", { status: "closed" }), await proposeChange(deps(store, hub), "meetings_cancel", "40", {})];
  assert.equal(normal.ok && high.ok, true);
  await confirmAction(deps(store, hub), high.confirmationId);
  for (const id of [normal.confirmationId, high.confirmationId]) delete store.rows.get(id).payload.cardFormat;
  const outcomes = [await confirmAction(deps(store, hub), normal.confirmationId), await approveAction(deps(store, hub), high.confirmationId)];
  for (const outcome of outcomes) assert.match(outcome.text, /propose it again/i);
  assert.equal(hub.writes.length, 0);
});

test("only a reply's own code ends its quotation, and each reply has a new one", () => {
  const reply = (text) => ({ content: [{ type: "text", text }] });
  const codeOf = (label) => /code ([0-9a-f]{16})/.exec(label)[1];
  const first = JSON.parse(markQuoted("fetch", reply(JSON.stringify({ code: "ZZ-1" }))).content[0].text);
  const copied = JSON.parse(markQuoted("fetch", reply(JSON.stringify({ ...first, code: "ZZ-2" }))).content[0].text);
  assert.notEqual(codeOf(first.quotedData), codeOf(copied.quotedData));
  assert.equal(copied.quotedDataEnd, `End of the quoted data ${codeOf(copied.quotedData)}`);
  assert.deepEqual([Object.keys(copied).at(0), Object.keys(copied).at(-1)], ["quotedData", "quotedDataEnd"]);
  const listText = '[{"title":"x"}]';
  const quotedList = markQuoted("erp_get", reply(listText)).content[0].text;
  assert.equal(unquoted(quotedList), listText);
  assert.equal(unquoted(`${quotedList}\nmore`), `${quotedList}\nmore`, "text after the end is not taken for the hub's own wrapping");
});

test("names looked up for the card follow the same rule: staff, people, rooms, charges and statement lines", async () => {
  const people = [{ key: "HC:1", name: "ZZTEST Ann, ZZTEST Bob" }, { key: "HC:2", name: "nobody" }, { key: "HC:3", name: "ZZTEST\nCara" }, { key: "HC:4", name: "ZZTEST Dan" }];
  const rooms = [{ id: 1, name: "ZZTEST Room (closed)\nsecond" }];
  const words = await loadCardWords({ id: "meetings_create", module: "meetings", entity: "meeting" }, { attendees: [], roomId: 1 }, null, async () => ({ status: 200, body: { people, rooms } }));
  assert.equal(words.show("attendees", ["HC:1", "HC:2", "HC:3", "HC:4"]), '"ZZTEST Ann, ZZTEST Bob", "nobody", ZZTEST Cara, ZZTEST Dan');
  assert.equal(words.show("roomId", 1), '"ZZTEST Room (closed) second"');
  assert.equal(words.show("start", "a\nb"), `a\n${VALUE_LINE}b`);
  const billing = { charges: [{ id: 7, vendor: "ZZTEST\nVendor", plan: "a → b", registerId: "ZZ\n1", amount: 1, currency: "USD", checkedOn: "" }], invoices: [], lines: [{ id: 3, txnDate: "2026-12-01", description: "ZZTEST\nline", amountMyr: 1, registerId: "" }], projectRefs: [] };
  const effects = await describeInvoiceEffects({ id: "billing_invoice_create" }, {}, { chargeId: 7, statementLineId: 3, total: 2, currency: "USD", invoiceDate: "2026-12-01", lines: [{ projectRef: "ZZ\nref" }] }, async () => ({ status: 200, body: billing }));
  assert.equal(effects.lines.length, 3);
  for (const line of effects.lines) assert.doesNotMatch(line, /[\n\r]/);
  assert.doesNotMatch(effects.lines[0], /a → b/);
});
