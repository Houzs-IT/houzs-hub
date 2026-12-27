import assert from "node:assert/strict";
import test from "node:test";
import { fetchNoted, forgetPage, hasFailedReads, watchRequests } from "../../frontend/src/lib/load-failures.ts";

const answerWith = (status) => {
  globalThis.fetch = async () => new Response("", { status });
};

test("a read the server did not answer is remembered until the same read works", async () => {
  const realFetch = globalThis.fetch;
  try {
    answerWith(500);
    await fetchNoted("/api/things?page=1");
    assert.equal(hasFailedReads(""), true);
    answerWith(200);
    await fetchNoted("/api/things?page=2");
    assert.equal(hasFailedReads(""), false);
    globalThis.fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    await assert.rejects(fetchNoted("/api/things"));
    assert.equal(hasFailedReads(""), true);
  } finally {
    globalThis.fetch = realFetch;
    forgetPage("");
  }
});

test("background checks, saves and refusals are not remembered", async () => {
  const realFetch = globalThis.fetch;
  try {
    answerWith(500);
    await fetchNoted("/api/bell", { background: true });
    await fetchNoted("/api/things", { method: "POST" });
    answerWith(403);
    await fetchNoted("/api/things");
    assert.equal(hasFailedReads(""), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a read is waiting until its body is read, fails, or is left unread", async () => {
  const realFetch = globalThis.fetch;
  let started = 0, ended = 0;
  watchRequests(() => { started += 1; return () => { ended += 1; }; });
  const passTurn = () => new Promise((resolve) => setTimeout(resolve, 5));
  try {
    let sendBody;
    globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) { sendBody = () => { controller.enqueue(new TextEncoder().encode('{"rows":[1]}')); controller.close(); }; } }));
    const reading = (await fetchNoted("/api/things")).json();
    await passTurn();
    assert.deepEqual([started, ended], [1, 0]);
    sendBody();
    assert.deepEqual(await reading, { rows: [1] });
    assert.equal(ended, 1);

    globalThis.fetch = async () => new Response("not json");
    await assert.rejects((await fetchNoted("/api/things")).json(), SyntaxError);
    await fetchNoted("/api/things");
    await passTurn();
    globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
    await assert.rejects(fetchNoted("/api/things"), TypeError);
    assert.deepEqual([started, ended], [4, 4]);

    globalThis.fetch = async () => new Response("");
    await fetchNoted("/api/bell", { background: true });
    await fetchNoted("/api/things", { method: "POST" });
    assert.equal(started, 4);
  } finally {
    globalThis.fetch = realFetch;
    watchRequests(() => () => {});
    forgetPage("");
  }
});
