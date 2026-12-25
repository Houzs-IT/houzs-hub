// An invoice linked to a charge also changes that charge. The card must say so before anyone approves it, and what it
// says must be what happens. The real app on a real Postgres, through the connector's own endpoint; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { make } from "./support/mcp-drill-specs.mjs";

describe("what an invoice does to its charge", () => {
  let hub;
  let number = 0;
  before(async () => {
    hub = await startLiveHub();
  });
  after(async () => {
    await hub?.stop();
  });
  const makeCharge = async () => {
    const { id } = await make.charge(hub.sql);
    await hub.sql`UPDATE charges SET register_id = ${`ZZ${id}`}, vendor = 'ZZTEST Vendor', service_type = 'seats', amount = 100, currency = 'MYR', checked_on = '2026-10-01' WHERE id = ${id}`;
    return id;
  };
  const readCharge = async (id) => ({ ...(await hub.sql`SELECT amount, currency, checked_on FROM charges WHERE id = ${id}`)[0] });
  const invoice = (chargeId, extra = {}) => ({
    invoiceNo: `ZZTEST-FX-${++number}`, invoiceDate: "2026-12-02", vendor: "ZZTEST Vendor", currency: "MYR", total: 1250.5, chargeId, lines: [{ description: "ZZTEST seat", amount: 1250.5, kind: "charge", projectRef: "" }], ...extra,
  });
  const propose = async (body) => {
    const card = await hub.propose("admin", "billing_invoice_create", undefined, body);
    assert.equal(card.ok, true, card.text);
    return card.value;
  };
  const sayYes = async (confirmationId) => {
    await hub.confirm("admin", confirmationId);
    return hub.approve("admin", confirmationId);
  };

  test("the newest invoice: the card shows the charge before and after, and that is what happens", async () => {
    const chargeId = await makeCharge();
    const card = await propose(invoice(chargeId));
    assert.ok(card.summary.includes(`the charge "ZZTEST Vendor seats" ("ZZ${chargeId}", number ${chargeId})`), card.summary);
    assert.match(card.summary, /Also changes the charge .*amount RM 100\.00 → RM 1,250\.50, checked on 1 Oct 2026 → 2 Dec 2026/);
    assert.equal((await sayYes(card.confirmationId)).status, 200);
    assert.deepEqual(await readCharge(chargeId), { amount: "1250.50", currency: "MYR", checked_on: "2026-12-02" });
  });

  test("a total with a fraction of a cent: the card shows the cents that are saved", async () => {
    const chargeId = await makeCharge();
    const card = await propose(invoice(chargeId, { total: 1.005, lines: [] }));
    const shown = /→ RM ([\d.]+), checked/.exec(card.summary)[1];
    assert.equal((await sayYes(card.confirmationId)).status, 200);
    assert.equal((await readCharge(chargeId)).amount, shown);
  });

  test("an older invoice: the card says the charge stays, and it does", async () => {
    const chargeId = await makeCharge();
    await sayYes((await propose(invoice(chargeId))).confirmationId);
    const card = await propose(invoice(chargeId, { invoiceDate: "2026-11-02", total: 7, lines: [{ description: "ZZTEST", amount: 7, kind: "charge", projectRef: "" }] }));
    assert.match(card.summary, /stays RM 1,250\.50: a newer invoice is on file/);
    assert.doesNotMatch(card.summary, /Also changes the charge/);
    assert.equal((await sayYes(card.confirmationId)).status, 200);
    assert.equal((await readCharge(chargeId)).amount, "1250.50");
  });

  test("two invoices of one day: the later one counts, on a new invoice and on a change to the first", async () => {
    const chargeId = await makeCharge();
    await sayYes((await propose(invoice(chargeId))).confirmationId);
    const second = invoice(chargeId, { total: 9, lines: [{ description: "ZZTEST", amount: 9, kind: "charge", projectRef: "" }] });
    const card = await propose(second);
    assert.match(card.summary, /RM 1,250\.50 → RM 9\.00/);
    assert.equal((await sayYes(card.confirmationId)).status, 200);
    const [first] = await hub.sql`SELECT id, invoice_no FROM invoices WHERE charge_id = ${chargeId} ORDER BY id LIMIT 1`;
    const change = await hub.propose("admin", "billing_invoice_update", String(first.id), { ...invoice(chargeId), invoiceNo: first.invoice_no, billTo: "", notes: "ZZTEST", periodFrom: null, periodTo: null, statementLineId: null });
    assert.equal(change.ok, true, change.text);
    assert.match(change.value.summary, /stays RM 9\.00/);
    assert.equal((await sayYes(change.value.confirmationId)).status, 200);
    assert.equal((await readCharge(chargeId)).amount, "9.00");
  });

  test("the statement line and the new project IDs are named", async () => {
    const chargeId = await makeCharge();
    const at = new Date().toISOString();
    const [line] = await hub.sql`INSERT INTO statement_lines (txn_date, description, amount_myr, created_at, updated_at) VALUES ('2026-12-03', 'ZZTEST CARD', 1250.5, ${at}, ${at}) RETURNING id`;
    const card = await propose(invoice(chargeId, { statementLineId: line.id, lines: [{ description: "ZZTEST", amount: 1250.5, kind: "charge", projectRef: "zztest-ref" }] }));
    assert.match(card.summary, /matches the card statement line of 3 Dec 2026, "ZZTEST CARD", RM 1,250\.50 to that charge/);
    assert.match(card.summary, /adds the project ID "zztest-ref" under that charge/);
    assert.equal((await sayYes(card.confirmationId)).status, 200);
    assert.equal((await hub.sql`SELECT register_id FROM statement_lines WHERE id = ${line.id}`)[0].register_id, `ZZ${chargeId}`);
    assert.equal((await hub.sql`SELECT charge_id FROM project_refs WHERE ref = 'zztest-ref'`)[0].charge_id, chargeId);
  });

  test("a charge changed after the card was shown stops the approval", async () => {
    const chargeId = await makeCharge();
    const card = await propose(invoice(chargeId));
    await hub.confirm("admin", card.confirmationId);
    await hub.sql`UPDATE charges SET amount = 555 WHERE id = ${chargeId}`;
    const reply = await hub.approve("admin", card.confirmationId);
    assert.equal(reply.status, 409);
    assert.match(reply.body.error, /linked charge was changed by someone/);
    assert.equal((await readCharge(chargeId)).amount, "555.00");
  });

  test("an invoice with no charge says nothing about one", async () => {
    assert.doesNotMatch((await propose(invoice(null))).summary, /the charge/);
  });
});
