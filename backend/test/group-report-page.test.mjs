// Every address the Group report page asks for has to be one the server answers.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startLiveHub } from "./support/mcp-live-hub.mjs";

const page = readFileSync(new URL("../../frontend/src/pages/ai-connector/GroupReportPage.tsx", import.meta.url), "utf8");
const base = /fetch(?:Noted)?\(`([^`$]*)\$\{path\}`/.exec(page)?.[1];
const calls = [...page.matchAll(/\bcall<.*?>\(\s*(["`])(.*?)\1(?:,\s*\{\s*method:\s*"(\w+)")?/g)].map(([, , path, method]) => ({ path: path.replace(/\$\{[^}]*\}/g, "zz"), method: method ?? "GET" }));

const hub = await startLiveHub();
after(() => hub.stop());

test("the Group report page asks only for addresses the server has", async () => {
  assert.ok(base, "the page's helper builds its address from one base");
  assert.ok(calls.length >= 4, "the page's calls were found");
  for (const { path, method } of calls) {
    const answer = await hub.byHand("admin", method, `${base}${path}`, method === "GET" ? undefined : {});
    assert.notEqual(answer.body?.error, "Not found", `${method} ${base}${path}`);
    if (method === "GET") assert.equal(answer.status, 200, `${method} ${base}${path}`);
  }
});
