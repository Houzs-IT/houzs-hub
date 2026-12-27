// Every action the connector may propose, against everything that can go wrong between the ask and the yes. The real app on
// a real Postgres; a refused action must leave every business table exactly as it was.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { holdsNeeds, HIGH_SWITCH, moduleSwitchKey, WRITE_CATALOG } from "../src/services/mcp/write-catalog.ts";
import { PEOPLE, startLiveHub } from "./support/mcp-live-hub.mjs";
import { DRILLS } from "./support/mcp-drill-specs.mjs";

const OPEN_ACTIONS = WRITE_CATALOG.filter((entry) => entry.tier !== "excluded");
const PLAIN = /Something went wrong|undefined|\[object|SELECT |violates|PostgresError/;

describe("drills: every action, every way it can go wrong", () => {
  let hub;
  before(async () => {
    hub = await startLiveHub();
  });
  after(async () => {
    await hub?.stop();
  });

  test("every action the connector may propose has a drill", () => {
    assert.deepEqual(Object.keys(DRILLS).sort(), OPEN_ACTIONS.map((entry) => entry.id).sort());
  });

  const userNames = async () => JSON.stringify(await hub.sql`SELECT id, name, active, perm_allow FROM users ORDER BY id`);
  const snapshot = async () => (await hub.fingerprint()) + (await userNames());

  async function proposeDrill(entry, person = "admin") {
    const drill = DRILLS[entry.id];
    const record = await drill.make(hub.sql);
    const proposal = await hub.propose(person, entry.id, drill.target(record), drill.changes(record));
    return { drill, record, proposal, id: proposal.value?.confirmationId };
  }

  // The yes in chat, then for a high-risk action the click in the hub. A high-risk yes must change nothing by itself.
  async function sayYes(entry, id, person = "admin") {
    if (entry.tier !== "high") return hub.confirm(person, id);
    const atYes = await snapshot();
    const parked = await hub.confirm(person, id);
    assert.equal(await snapshot(), atYes, "a high-risk yes in chat changes nothing");
    if (!parked.ok) return parked;
    const reply = await hub.approve(person, id);
    return { ok: reply.status === 200, text: reply.body?.message ?? reply.body?.error ?? JSON.stringify(reply.body) };
  }

  async function assertRefused(outcome, atStart, what) {
    assert.equal(outcome.ok, false, `${what}: should be refused, got ${outcome.text.slice(0, 200)}`);
    assert.doesNotMatch(outcome.text, PLAIN, `${what}: the refusal must be plain words`);
    assert.equal(await snapshot(), atStart, `${what}: a refused action changed something`);
  }

  for (const entry of OPEN_ACTIONS) {
    const drill = DRILLS[entry.id];

    test(`${entry.id}: yes carries it out once; a second yes does nothing`, async () => {
      const { proposal, id } = await proposeDrill(entry);
      assert.equal(proposal.ok, true, proposal.text);
      const atStart = await snapshot();
      const outcome = await sayYes(entry, id);
      if (drill.needsSetup) return assertRefused(outcome, atStart, "a service that is not set up here");
      assert.equal(outcome.ok, true, outcome.text);
      const afterYes = await snapshot();
      if (!drill.silent) assert.notEqual(afterYes, atStart, "it said done, so something changed");
      const again = await sayYes(entry, id);
      assert.equal(await snapshot(), afterYes, "a second yes changes nothing");
      if (entry.tier === "high") return assert.equal(again.ok, false);
      assert.equal(again.ok, true, again.text);
      assert.match(again.text, /already carried out and was not done again/);
    });

    test(`${entry.id}: no, cancelled, expired or someone else's yes changes nothing`, async () => {
      for (const what of ["cancelled", "expired", "someone else", "same person, another app"]) {
        const { id } = await proposeDrill(entry);
        const atStart = await snapshot();
        if (what === "cancelled") await hub.cancel("admin", id);
        if (what === "expired") await hub.sql`UPDATE mcp_pending_actions SET expires_at = now() - interval '1 second' WHERE id = ${id}`;
        if (what === "same person, another app") await hub.sql`UPDATE mcp_pending_actions SET token_id = 'tok-zz-other' WHERE id = ${id}`;
        await assertRefused(await hub.confirm(what === "someone else" ? "other" : "admin", id), atStart, what);
      }
    });

    test(`${entry.id}: switched off, or permission taken away, after the ask`, async () => {
      for (const key of ["actions_enabled", moduleSwitchKey(entry.module), ...(entry.tier === "high" ? [HIGH_SWITCH] : [])]) {
        const { id } = await proposeDrill(entry);
        const atStart = await snapshot();
        await hub.setSwitch(key, false);
        const outcome = await sayYes(entry, id);
        const again = await hub.propose("admin", entry.id, drill.unknown, {});
        await hub.setSwitch(key, true);
        await assertRefused(outcome, atStart, `${key} off`);
        assert.equal(again.ok, false);
      }
      if (!entry.needs) return;
      const { id } = await proposeDrill(entry);
      await hub.sql`UPDATE users SET perm_allow = '' WHERE id = ${PEOPLE.admin[0]}`;
      const atStart = await snapshot();
      const outcome = await sayYes(entry, id);
      await assertRefused(outcome, atStart, "permission taken away");
      await hub.sql`UPDATE users SET perm_allow = ${PEOPLE.admin[2]} WHERE id = ${PEOPLE.admin[0]}`;
    });

    test(`${entry.id}: only people who may do it by hand may ask`, async () => {
      for (const person of ["it", "none"]) {
        const perms = PEOPLE[person][2].split(",").filter(Boolean);
        const { proposal } = await proposeDrill(entry, person);
        if (holdsNeeds(perms, entry.needs)) continue;
        assert.equal(proposal.ok, false, `${person} may not propose ${entry.id}`);
        assert.doesNotMatch(proposal.text, PLAIN);
      }
    });

    if (drill.gone) {
      test(`${entry.id}: the record is unknown, gone or changed by someone else`, async () => {
        await assertRefused(await hub.propose("admin", entry.id, drill.unknown ?? "999999", drill.changes({})), await snapshot(), "unknown record");
        for (const what of ["gone", "touched"]) {
          const { record, id } = await proposeDrill(entry);
          await drill[what](hub.sql, record);
          const atStart = await snapshot();
          await assertRefused(await sayYes(entry, id), atStart, what);
        }
      });
    }
  }

  test("nothing went out: every outside call was a test address", () => {
    assert.deepEqual(hub.outsideCalls.filter((url) => !/zztest|\/health|\/login|\/pg-ping$/.test(url)), []);
  });
});
