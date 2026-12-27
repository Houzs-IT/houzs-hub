// The systems the database checks start with, as the migrations leave them. A throwaway Postgres; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

test("known systems get their database address, and the three unwatched ones are added once", async () => {
  const rows = await hub.sql`SELECT name, system_code, check_url, db_check_url FROM health_targets ORDER BY sort`;
  const addressOf = (name) => rows.find((row) => row.name === name)?.db_check_url;
  assert.equal(addressOf("Hookka ERP"), "https://erp.hookka.com/api/pg-ping");
  assert.equal(addressOf("Houzs Connect"), "https://chat.houzscentury.com/api/health/db");
  assert.equal(addressOf("IT Hub"), null);
  assert.deepEqual(rows.slice(-3).map((row) => [row.name, row.system_code, row.db_check_url]), [
    ["Houzs HRMS", "HR", "https://api.hrms.houzscentury.com/health/db"],
    ["2990s POS", "2990", "https://api.2990shome.com/health/db"],
    ["Carres POS", "CPOS", "https://api.carresofficial.com/health/db"],
  ]);
  await assert.rejects(hub.sql`UPDATE health_targets SET db_check_url = 'http://zztest.example'`, /check constraint/);
});
