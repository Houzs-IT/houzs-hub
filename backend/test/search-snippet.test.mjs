import { test } from "node:test";
import assert from "node:assert/strict";
import { cutSnippet } from "../src/services/search-snippet.ts";

test("cuts a long text around the first match, at a word", () => {
  const text = `${"before ".repeat(20)}cannot ATTRACT the remark${" after".repeat(40)}`;
  const snippet = cutSnippet(text, "attract");
  assert.match(snippet, /^\.\.\.before .*cannot ATTRACT the remark after.*\.\.\.$/);
  assert.ok(snippet.indexOf("ATTRACT") < 35);
  assert.ok(snippet.length < 160);
});

test("keeps a short text whole and joins its lines", () => {
  assert.equal(cutSnippet("Printer\n\n  jams daily", "jams"), "Printer jams daily");
});

test("gives nothing without a match, a text or a search", () => {
  assert.equal(cutSnippet("Printer jams", "excel"), null);
  assert.equal(cutSnippet(null, "excel"), null);
  assert.equal(cutSnippet("Printer jams", "  "), null);
});
