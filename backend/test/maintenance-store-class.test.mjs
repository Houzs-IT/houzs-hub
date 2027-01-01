// The store class has to be live before anything uses it, and a tag that was released can never change.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadAppRoutes } from "./support/load-app.mjs";

const wranglerConfig = fs.readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
const migrations = [...wranglerConfig.matchAll(/\[\[migrations\]\]\ntag = "([^"]+)"\nnew_sqlite_classes = \["([^"]+)"\]/g)].map(([, tag, className]) => [tag, className]);
const bindings = [...wranglerConfig.matchAll(/\[\[durable_objects\.bindings\]\]\nname = "([^"]+)"\nclass_name = "([^"]+)"/g)].map(([, name, className]) => [name, className]);

test("each store class has its own migration tag, oldest first", () => {
  assert.deepEqual(migrations, [["v1", "LiveRoom"], ["v2", "MaintenanceSwitch"]]);
});

test("every store class the Worker binds is exported by it", async () => {
  await loadAppRoutes();
  const worker = await import("../src/index.ts");
  assert.deepEqual(bindings, [["LIVE", "LiveRoom"], ["MAINTENANCE", "MaintenanceSwitch"]]);
  for (const [, className] of bindings) assert.equal(typeof worker[className], "function", className);
});
