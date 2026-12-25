import assert from "node:assert/strict";
import test from "node:test";
import { fetchNoted, forgetPage, hasFailedReads } from "../../frontend/src/lib/load-failures.ts";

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
