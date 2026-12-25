import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findWordStart } from "../../frontend/src/lib/word-start.ts";

const screenRoot = fileURLToPath(new URL("../../frontend/src", import.meta.url));
const listSources = (folder) =>
  readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return listSources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });

test("no screen source uses a regex lookbehind, which stops older iPhones opening the page", () => {
  const offenders = listSources(screenRoot).filter((path) => /\(\?<[=!]/.test(readFileSync(path, "utf8")));
  assert.deepEqual(offenders, []);
});

test("a search word is found where it starts as a whole word", () => {
  assert.equal(findWordStart("printer offline", "offline"), 8);
  assert.equal(findWordStart("Offline printer", "offline"), 0);
  assert.equal(findWordStart("offline2 offline", "offline"), 9);
  assert.equal(findWordStart("preprinter", "printer"), -1);
  assert.equal(findWordStart("fix (a) now", "(a)"), 4);
});
