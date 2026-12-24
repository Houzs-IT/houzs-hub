// The owner removed the daily limit on confirmed AI actions. The real proposal store on a real Postgres (embedded-postgres),
// with a stand-in hub: past the old 30 and 10, every action still waits for its own yes, or its own Approve.
import "./support/load-app.mjs";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findFreePort } from "./support/free-port.mjs";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";
import { approveAction, confirmAction, listWriteActions, mcpActionStore, proposeChange } from "../src/services/mcp/write-actions.ts";
import { mcpDbFrom } from "../src/services/mcp/db.ts";
import { callSlots, slotRefusal } from "../src/services/mcp/daily-tools.ts";
import { takeSlots } from "../src/services/mcp/store.ts";
import { deps, fakeHub, switchesOn } from "./support/mcp-action-harness.mjs";

const MIGRATIONS = new URL("../src/db/migrations/", import.meta.url);
const OLD_NORMAL_LIMIT = 30;
const OLD_HIGH_LIMIT = 10;
const OLD_TOOL_CALL_LIMIT = 3000;
const CALLS_A_MINUTE = 60;

test("list_write_actions says there is no daily limit", () => {
  assert.deepEqual(listWriteActions(["it"], switchesOn(), undefined, {}).limits, { perDay: "no limit", confirmMinutes: 10 });
});

describe("no daily limit, against a real database", () => {
  let database;
  let databaseDir;
  let sql;
  let store;

  before(async () => {
    databaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "zztest-no-limit-"));
    const port = await findFreePort();
    database = new EmbeddedPostgres({ databaseDir, port, user: "postgres", password: "postgres", persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {} });
    await database.initialise();
    await database.start();
    sql = postgres(`postgres://postgres:postgres@127.0.0.1:${port}/postgres`, { max: 4 });
    for (const name of fs.readdirSync(MIGRATIONS).filter((fileName) => fileName.endsWith(".sql")).sort()) {
      await sql.unsafe(fs.readFileSync(new URL(name, MIGRATIONS), "utf8"));
    }
    store = { ...mcpActionStore(mcpDbFrom(sql)), switches: async () => switchesOn({ high: true }) };
  });

  after(async () => {
    await sql?.end();
    await database?.stop();
    if (databaseDir) fs.rmSync(databaseDir, { recursive: true, force: true });
  });

  test("35 normal actions in one day all run, each only after its own confirm", async () => {
    const hub = fakeHub();
    for (let count = 1; count <= OLD_NORMAL_LIMIT + 5; count++) {
      const proposal = await proposeChange(deps(store, hub), "tickets_comment_add", "ZZ-0042", { body: `ZZTEST ${count}`, visibility: "internal" });
      assert.equal(proposal.ok, true, proposal.text);
      assert.equal(hub.writes.length, count - 1, "proposing writes nothing");
      const outcome = await confirmAction(deps(store, hub), proposal.confirmationId);
      assert.equal(outcome.ok, true, outcome.text);
      assert.equal(hub.writes.length, count);
      assert.equal((await confirmAction(deps(store, hub), proposal.confirmationId)).details.alreadyDone, true, "one yes is good for one action");
      assert.equal(hub.writes.length, count);
    }
  });

  test("tool calls past the old 3,000 in one day still run, and the 61st in one minute still waits", async () => {
    const db = mcpDbFrom(sql);
    const morning = Date.parse("2026-12-14T01:00:00Z");
    const takeCall = (minute) => {
      const at = morning + minute * 60_000;
      return takeSlots(db, callSlots(7, at), at);
    };
    const minutes = OLD_TOOL_CALL_LIMIT / CALLS_A_MINUTE + 2;
    for (let minute = 0; minute < minutes; minute++) {
      const answers = await Promise.all(Array.from({ length: CALLS_A_MINUTE }, () => takeCall(minute)));
      assert.deepEqual([...new Set(answers)], [-1], `minute ${minute}`);
    }
    assert.match(slotRefusal(await takeCall(minutes - 1)), /wait a minute/);
    assert.equal(await takeCall(minutes), -1, "the next minute is open again");
  });

  test("13 high-risk actions in one day all run, each only after its own Approve", async () => {
    const hub = fakeHub(["it", "delete_tickets"]);
    for (let count = 1; count <= OLD_HIGH_LIMIT + 3; count++) {
      const proposal = await proposeChange(deps(store, hub), "meetings_cancel", "40", {});
      assert.equal(proposal.ok, true, proposal.text);
      assert.equal((await approveAction(deps(store, hub, { tokenId: "" }), proposal.confirmationId)).ok, false, "no Approve before the yes in chat");
      assert.equal((await confirmAction(deps(store, hub), proposal.confirmationId)).status, 202);
      assert.equal(hub.writes.length, count - 1, "the chat never carries it out");
      const outcome = await approveAction(deps(store, hub, { tokenId: "" }), proposal.confirmationId);
      assert.equal(outcome.ok, true, outcome.text);
      assert.equal(hub.writes.length, count);
    }
  });

  test("two confirms of one proposal at the same moment run it once", async () => {
    const hub = fakeHub();
    for (let round = 0; round < 10; round++) {
      const proposal = await proposeChange(deps(store, hub), "tickets_comment_add", "ZZ-0042", { body: `ZZTEST race ${round}`, visibility: "internal" });
      const outcomes = await Promise.all([1, 2, 3].map(() => confirmAction(deps(store, hub), proposal.confirmationId)));
      assert.equal(outcomes.filter((outcome) => outcome.ok && !outcome.details.alreadyDone).length, 1);
      assert.equal(hub.writes.length, round + 1);
    }
  });

  test("a confirm after 10 minutes, or by someone else, claims nothing", async () => {
    const hub = fakeHub();
    const proposal = await proposeChange(deps(store, hub), "tickets_comment_add", "ZZ-0042", { body: "ZZTEST late", visibility: "internal" });
    const nowIso = new Date(deps(store, hub).now()).toISOString();
    const lateIso = new Date(deps(store, hub).now() + 10 * 60_000 + 1).toISOString();
    const { tokenId, userId } = deps(store, hub);
    assert.equal((await store.claim(proposal.confirmationId, userId, { by: "connector", tokenId }, lateIso)).ok, false);
    assert.equal((await store.claim(proposal.confirmationId, userId + 1, { by: "connector", tokenId }, nowIso)).ok, false);
    assert.equal((await store.claim(proposal.confirmationId, userId, { by: "app" }, nowIso)).ok, false);
    assert.equal((await store.claim(proposal.confirmationId, userId, { by: "connector", tokenId: "zztest-other-token" }, nowIso)).ok, false);
    assert.equal(hub.writes.length, 0);
  });

  test("the connector can never claim a high-risk proposal, waiting or not", async () => {
    const hub = fakeHub(["it", "delete_tickets"]);
    const { tokenId, userId, now } = deps(store, hub);
    const nowIso = new Date(now()).toISOString();
    const proposal = await proposeChange(deps(store, hub), "meetings_cancel", "40", {});
    assert.equal((await store.claim(proposal.confirmationId, userId, { by: "connector", tokenId }, nowIso)).ok, false);
    assert.equal((await confirmAction(deps(store, hub), proposal.confirmationId)).status, 202);
    assert.equal((await store.claim(proposal.confirmationId, userId, { by: "connector", tokenId }, nowIso)).ok, false);
    assert.equal((await store.claim(proposal.confirmationId, userId, { by: "app" }, nowIso)).ok, true);
  });
});
