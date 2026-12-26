// What one health check keeps of an answer: the version a system reports, and the start of a failing answer.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import "./support/load-app.mjs";

const { checkOne, answerHubHealth } = await import("../src/services/health/index.ts");

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const checkAnswer = (response) => {
  globalThis.fetch = async () => response;
  return checkOne("https://zztest.example/health", null);
};

test("a failing answer keeps the start of its text, without tags, scripts or extra spaces", async () => {
  const page = "<html><head><style>body { color: red }</style></head><body><h1>Not   found</h1>\n<p>error code: 1042</p><script>var zz = 1</script></body></html>";
  const outcome = await checkAnswer(new Response(page, { status: 404, headers: { "content-type": "text/html" } }));
  assert.equal(outcome.ok, 0);
  assert.equal(outcome.error, "Answered 404: Not found error code: 1042");
});

test("the kept text is cut at 180 characters, and an empty answer keeps only the status", async () => {
  const long = await checkAnswer(new Response("z".repeat(50_000), { status: 500 }));
  assert.equal(long.error, `Answered 500: ${"z".repeat(180)}`);
  assert.equal((await checkAnswer(new Response(null, { status: 502 }))).error, "Answered 502");
});

test("an answer that says it is not OK keeps its own words", async () => {
  const outcome = await checkAnswer(Response.json({ ok: false, reason: "queue stuck" }));
  assert.equal(outcome.error, 'Says it is not OK: {"ok":false,"reason":"queue stuck"}');
});

test("the version is read from sha, version, build, commit or buildId", async () => {
  for (const key of ["sha", "version", "build", "commit", "buildId"]) {
    assert.equal((await checkAnswer(Response.json({ ok: true, [key]: "zz-12" }))).version, "zz-12", key);
  }
  assert.equal((await checkAnswer(Response.json({ ok: true, commit: "a".repeat(40) }))).version, "aaaaaaa");
});

test("the hub's own check reads the database and never fetches", async () => {
  globalThis.fetch = async () => assert.fail("fetched");
  const outcome = await checkOne("https://zztest.example/api/health", { execute: async () => [] });
  assert.deepEqual([outcome.ok, outcome.status, outcome.error], [1, 200, null]);

  const answer = await answerHubHealth({ execute: async () => { throw new Error("zztest secret detail"); } });
  assert.equal(answer.status, 503);
  const body = await answer.json();
  assert.deepEqual(Object.keys(body), ["ok", "db_ms"]);
  assert.equal(body.ok, false);
});
