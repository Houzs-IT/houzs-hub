// What the AI may pass on from people who write in English, Chinese, Malay or a mix: a record's own words are kept whole,
// and a value the hub does not know is refused before the person is asked, never guessed and never quietly dropped.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { PEOPLE, startLiveHub } from "./support/mcp-live-hub.mjs";
import { DRILLS, makeTicket, meetingTime } from "./support/mcp-drill-specs.mjs";


describe("drills: names, wording and values", () => {
  let hub;
  before(async () => {
    hub = await startLiveHub();
  });
  after(async () => {
    await hub?.stop();
  });

  const WORDS = {
    English: "ZZTEST printer offline",
    Chinese: "ZZTEST 打印机坏了，三楼",
    Malay: "ZZTEST pencetak rosak, tolong baiki",
    mixed: "ZZTEST printer 坏了 lah, tak boleh print, urgent!!",
    "quotes and symbols": `ZZTEST "sofa" <b>5'6"</b> & RM1,200 100%`,
  };
  for (const [language, words] of Object.entries(WORDS))
    test(`${language} words are shown on the card and saved exactly`, async () => {
      const proposal = await hub.callTool("it", "propose_ticket", { system: "zz", title: words, description: words, reporterName: words });
      assert.equal(proposal.ok, true, proposal.text);
      assert.ok([words, JSON.stringify(words)].some((shown) => proposal.value.summary.includes(`title: (none) → ${shown}`)), proposal.value.summary);
      const outcome = await hub.confirm("it", proposal.value.confirmationId);
      assert.equal(outcome.ok, true, outcome.text);
      const [row] = await hub.sql`SELECT title, description, reporter_name FROM tickets ORDER BY id DESC LIMIT 1`;
      assert.deepEqual({ ...row }, { title: words, description: words, reporter_name: words });
      const comment = await hub.callTool("it", "propose_ticket_comment", { code: (await makeTicket(hub.sql)).code, body: words });
      assert.equal((await hub.confirm("it", comment.value.confirmationId)).ok, true);
      const [event] = await hub.sql`SELECT body FROM ticket_events ORDER BY id DESC LIMIT 1`;
      assert.equal(event.body, words);
    });

  test("a name two people share is never guessed; the card names the one who was picked", async () => {
    const { code } = await makeTicket(hub.sql);
    for (const name of ["Ben", "ben", "ZZTEST Ben", "阿本", "Siti", "ZZTEST Ben Limm"]) {
      const proposal = await hub.callTool("it", "propose_ticket_update", { code, assignee: name });
      assert.equal(proposal.ok, false, `${name}: ${proposal.text}`);
    }
    const proposal = await hub.callTool("it", "propose_ticket_update", { code, assignee: "ben lim" });
    assert.match(proposal.value.summary, /Assignee: nobody → ZZTEST Ben Lim/);
  });

  test("a hub user who is switched off cannot be given a ticket", async () => {
    await hub.sql`UPDATE users SET active = 0 WHERE id = ${PEOPLE.benOng[0]}`;
    const { code } = await makeTicket(hub.sql);
    const byName = await hub.callTool("it", "propose_ticket_update", { code, assignee: "ZZTEST Ben Ong" });
    const byId = await hub.propose("it", "tickets_update", code, { assignee_id: PEOPLE.benOng[0] });
    await hub.sql`UPDATE users SET active = 1 WHERE id = ${PEOPLE.benOng[0]}`;
    assert.equal(byName.ok, false, byName.text);
    assert.equal(byId.ok, false, byId.text);
  });

  test("an invoice or a card that is already there is refused with the real reason", async () => {
    const invoice = DRILLS.billing_invoice_create.changes();
    assert.equal((await hub.byHand("admin", "POST", "/api/v1/dev/billing/invoices", invoice)).status, 201);
    const byHand = await hub.byHand("admin", "POST", "/api/v1/dev/billing/invoices", invoice);
    assert.deepEqual([byHand.status, byHand.body.error], [409, "This invoice is already added"]);
    assert.match((await hub.propose("admin", "billing_invoice_create", undefined, invoice)).text, /is already added/);
    const card = DRILLS.billing_card_create.changes();
    await hub.byHand("admin", "POST", "/api/v1/dev/billing/cards", card);
    assert.match((await hub.propose("admin", "billing_card_create", undefined, card)).text, /already a card called/);
  });

  // [action, field, a value people might say that the hub does not have]
  const UNKNOWN_VALUES = [
    ["tickets_create", "priority", "紧急"], ["tickets_create", "priority", "tinggi"], ["tickets_create", "type", "masalah"], ["tickets_create", "system_code", "ZZTESTNONE"],
    ["tickets_update", "status", "完成"], ["tickets_update", "status", "siap"], ["tickets_update", "assignee_id", 999999],
    ["tickets_comment_add", "visibility", "公开"], ["tickets_comment_add", "status", "selesai"],
    ["tickets_reorder", "codes", ["ZZ-9999"]], ["tickets_reorder", "codes", []], ["tickets_reorder", "codes", [5]],
    ["accounts_create", "status", "启用"], ["accounts_update", "status", "aktif"],
    ["health_target_create", "checkUrl", "zztest.example"], ["health_target_update", "checkUrl", "http://zztest.example"], ["health_target_update", "sort", -1], ["health_target_create", "systemCode", "ZZTESTNONE"],
    ["billing_charge_create", "billed", "每月"], ["billing_charge_update", "status", "bulanan"], ["billing_charge_update", "systemCode", "ZZTESTNONE"], ["billing_charge_update", "amount", -5],
    ["billing_card_update", "statementDay", 45], ["billing_card_update", "last4", "12"], ["billing_workspace_update", "systemCode", "ZZTESTNONE"],
    ["billing_invoice_create", "lines", [{ description: "ZZTEST", amount: 10, kind: "单" }]], ["billing_invoice_create", "lines", [{ description: "ZZTEST", amount: 3, kind: "charge" }]], ["billing_invoice_create", "lines", { amount: 10 }],
    ["billing_line_update", "amountMyr", 1e12], ["billing_lines_bulk", "lines", [{ description: "ZZTEST" }]], ["billing_lines_bulk", "lines", []],
    ["meetings_create", "videoType", "腾讯会议"], ["meetings_create", "repeat", "每周"], ["meetings_create", "repeat", "mingguan"], ["meetings_create", "videoUrl", "meet.example/zztest"], ["meetings_create", "roomId", 999999],
    ["meetings_create", "attendees", ["ZZTEST Ben Lim"]], ["meetings_create", "end", meetingTime(1)], ["meetings_create", "start", "2026-02-31T10:00:00+08:00"],
    ["meetings_update", "videoType", "teams"], ["meetings_update", "attendees", ["阿本"]],
    ["meetings_link_create", "audience", "semua"], ["meetings_link_create", "days", ["星期一"]], ["meetings_link_create", "rooms", [999999]], ["meetings_link_create", "length", 5], ["meetings_link_create", "hosts", ["Ben"]],
    ["rooms_create", "days", ["Isnin"]], ["rooms_create", "days", [9]], ["rooms_create", "seats", 0], ["rooms_create", "openFrom", 30], ["rooms_create", "color", "红色"],
    ["rooms_create", "closures", [{ from: "明天", to: "明天" }]], ["rooms_update", "closures", { from: "2026-12-31" }], ["rooms_create", "openTo", 3],
    ["billing_charge_update", "accountId", 999999], ["billing_charge_update", "splits", [{ systemCode: "HC", percent: 60 }, { systemCode: "HK", percent: 30 }]], ["billing_charge_update", "splits", [{ systemCode: "HC", percent: 100 }]],
    ["billing_ref_update", "chargeId", 999999], ["billing_invoice_create", "statementLineId", 999999], ["billing_line_create", "txnDate", "2026-02-30"],
  ];
  for (const [actionId, field, value] of UNKNOWN_VALUES)
    test(`${actionId}: ${field} ${JSON.stringify(value)} is refused before the person is asked`, async () => {
      const drill = DRILLS[actionId];
      const record = await drill.make(hub.sql);
      const before = await hub.fingerprint();
      const proposal = await hub.propose("admin", actionId, drill.target(record), { ...drill.changes(record), [field]: value });
      let after = "";
      if (proposal.ok) {
        const yes = await hub.confirm("admin", proposal.value.confirmationId);
        const reply = proposal.value.approval === "in_app" ? await hub.approve("admin", proposal.value.confirmationId) : null;
        after = reply ? JSON.stringify(reply) : `${yes.ok} ${yes.text}`;
      }
      assert.equal(proposal.ok, false, `the person was asked; after the yes: ${after.slice(0, 260)}`);
      assert.equal(await hub.fingerprint(), before);
    });
});
