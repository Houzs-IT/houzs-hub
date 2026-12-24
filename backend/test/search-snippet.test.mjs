import { test } from "node:test";
import assert from "node:assert/strict";
import { cutSnippet, toWordPattern } from "../src/services/search-snippet.ts";

test("cuts a long text around the first match, at a word", () => {
  const text = `${"before ".repeat(20)}cannot ATTRACT the remark${" after".repeat(40)}`;
  const snippet = cutSnippet(text, "attract");
  assert.match(snippet, /^\.\.\.before .*cannot ATTRACT the remark after.*\.\.\.$/);
  assert.ok(snippet.indexOf("ATTRACT") < 35);
  assert.ok(snippet.length < 160);
});

test("cuts around the whole word before a part of a longer word", () => {
  const text = `Delivered ${"before ".repeat(20)}make it red please`;
  assert.match(cutSnippet(text, "red"), /^\.\.\..*make it red please$/);
  assert.equal(cutSnippet("Delivered late", "red"), "Delivered late");
});

test("a word search treats symbols as plain text", () => {
  const isWordIn = (text, searchText) => new RegExp(toWordPattern(searchText), "i").test(text);
  assert.equal(isWordIn("make it RED word", "red"), true);
  assert.equal(isWordIn("coloured", "red"), false);
  assert.equal(isWordIn("50% off", "50%"), true);
  assert.equal(isWordIn("total (RM) wrong", "(rm)"), true);
  assert.equal(isWordIn("abc", "a.c"), false);
});

test("keeps a short text whole and joins its lines", () => {
  assert.equal(cutSnippet("Printer\n\n  jams daily", "jams"), "Printer jams daily");
});

test("gives nothing without a match, a text or a search", () => {
  assert.equal(cutSnippet("Printer jams", "excel"), null);
  assert.equal(cutSnippet(null, "excel"), null);
  assert.equal(cutSnippet("Printer jams", "  "), null);
});
