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

test("one-off proof of the cause, removed by the next commit", { skip: process.platform !== "linux" }, async (t) => {
  const { default: net } = await import("node:net");
  const { default: os } = await import("node:os");
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const { default: postgres } = await import("postgres");
  const server = net.createServer(() => {});
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const outgoing = net.connect(server.address().port, "127.0.0.1");
  await new Promise((resolve) => outgoing.once("connect", resolve));
  const port = outgoing.localPort;
  const messages = [];
  const database = new EmbeddedPostgres({ databaseDir: fs.mkdtempSync(`${os.tmpdir()}/zztest-port-`), port, user: "postgres", password: "postgres", persistent: false, onLog: (message) => messages.push(message) });
  await database.initialise();
  await database.start();
  const sql = postgres(`postgres://postgres:postgres@127.0.0.1:${port}/postgres`, { max: 1 });
  const code = await sql`SELECT 1`.then(() => "connected", (error) => error.code);
  t.diagnostic(`PORTPROOF start said ready, then: ${code}`);
  for (const line of messages.join("").split("\n").filter((text) => /bind|listening|ready/.test(text))) t.diagnostic(`PORTPROOF ${line}`);
  await sql.end({ timeout: 1 });
  await database.stop();
  outgoing.destroy();
  server.close();
  assert.equal(code, "ECONNREFUSED");
});
