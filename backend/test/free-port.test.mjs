// Every throwaway Postgres takes its port from findFreePort. On Linux, Postgres still reports ready when an outgoing
// connection holds its 127.0.0.1 port (it listens on ::1 alone), and the test then fails with ECONNREFUSED.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { findFreePort } from "./support/free-port.mjs";

const TESTS = new URL("./", import.meta.url);
const LOWEST_OUTGOING_PORT = 32_768;

test("every test database takes its port from findFreePort", () => {
  const files = fs.readdirSync(TESTS, { recursive: true }).filter((name) => name.endsWith(".mjs") && name !== "free-port.test.mjs");
  const withDatabase = files.filter((name) => fs.readFileSync(new URL(name, TESTS), "utf8").includes("new EmbeddedPostgres("));
  assert.ok(withDatabase.length >= 8, "found the tests that start a database");
  const ownPort = withDatabase.filter((name) => !/\bport = await findFreePort\(\)/.test(fs.readFileSync(new URL(name, TESTS), "utf8")));
  assert.deepEqual(ownPort, []);
});

test("findFreePort stays below the ports handed out for outgoing connections", async () => {
  for (let i = 0; i < 50; i++) assert.ok((await findFreePort()) < LOWEST_OUTGOING_PORT);
});
