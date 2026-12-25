// What staff read is words: every action the AI connector can propose is walked, and its action name, field labels, card
// and refusals must carry no address, code name, status number, raw data or permission key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { describeClosing, readCardRows } from "../src/services/mcp/card-frame.ts";
import { proposeChange } from "../src/services/mcp/write-actions.ts";
import { checkChanges, paramNames, switchRefusal, WRITE_CATALOG } from "../src/services/mcp/write-catalog.ts";
import { hasActionName, labelField, nameAction } from "../src/services/mcp/staff-words.ts";
import { PERMISSIONS } from "../src/services/perms.ts";
import { deps, fakeHub, memStore, switchesOn } from "./support/mcp-action-harness.mjs";

const OPEN = WRITE_CATALOG.filter((entry) => entry.tier !== "excluded");
const CODES = /\/api\/|\b(GET|POST|PUT|PATCH|DELETE) \/|HTTP \d|\bnull\b|\bundefined\b|\[object|\{"|\d{4}-\d{2}-\d{2}T\d{2}|\b[a-z]+_[a-z_]+\b|\b[a-z]+[A-Z][a-z]+\b/;
const KEYS = PERMISSIONS.map((permission) => permission.key).filter((key) => key.includes("_"));

const assertWords = (text, where) => {
  // Text somebody typed stands between quotes and is shown as typed.
  const own = text.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/https:\/\/\S+/g, "");
  assert.doesNotMatch(own, CODES, `${where}: ${text}`);
  for (const key of KEYS) assert.ok(!own.includes(key), `${where}: ${key} in ${text}`);
};

test("every open action has a name, and every field it takes has a label", () => {
  for (const entry of OPEN) {
    assert.ok(hasActionName(entry.id), `${entry.id} has no name`);
    assertWords(nameAction(entry.id), entry.id);
    const rowFields = Object.values(entry.body ?? {}).flatMap((spec) => Object.keys(spec.row ?? {}));
    for (const field of [...Object.keys(entry.body ?? {}), ...rowFields, ...(entry.read?.watch ?? [])]) assertWords(labelField(field), `${entry.id}.${field}`);
  }
});

const SAMPLE = { text: "Sample words", int: 1, number: 1, bool: true, date: "2027-01-05", datetime: "2027-01-05T02:00:00.000Z" };
const sampleOf = (spec) => {
  if (spec.options) return spec.options.find(Boolean);
  if (spec.row) return [Object.fromEntries(Object.entries(spec.row).map(([key, rowSpec]) => [key, sampleOf(rowSpec)]))];
  if (spec.each) return [sampleOf(spec.each)];
  if (spec.pattern) return ["https://zztest.example/a", "#0b8043", "1234", "ZZ"].find((sample) => spec.pattern.test(sample));
  return SAMPLE[spec.type];
};

test("every open action makes a card or a refusal in words", async () => {
  const perms = PERMISSIONS.map((permission) => permission.key);
  let cards = 0;
  for (const entry of OPEN) {
    const names = paramNames(entry.path);
    const target = Object.fromEntries(names.map((name) => [name, name === "code" ? "ZZ-0042" : name === "act" ? "end" : entry.entity === "meeting" ? "40" : entry.entity === "invoice" ? "8" : "1"]));
    const body = Object.fromEntries(Object.entries(entry.body ?? {}).map(([key, spec]) => [key, sampleOf(spec)]));
    for (const changes of [body, {}, { zz_unknown: 1 }]) {
      const out = await proposeChange(deps(memStore(switchesOn({ high: true })), fakeHub(perms)), entry.id, names.length ? target : undefined, changes);
      // The unknown field is the test's own, so only its refusal frame is read.
      assertWords((out.ok ? out.summary : out.text).replace("Zz unknown", ""), entry.id);
      if (out.ok) cards += 1;
    }
    const noPermission = await proposeChange(deps(memStore(switchesOn({ high: true })), fakeHub([])), entry.id, names.length ? target : undefined, {});
    if (!noPermission.ok) assertWords(noPermission.text, entry.id);
  }
  assert.ok(cards >= 20, `only ${cards} cards were made, so the walk proves little`);
});

test("every refusal to use a switched-off or closed action is in words", () => {
  const offs = [{ main: false, high: false, modules: {} }, { main: true, high: false, modules: {} }, { ...switchesOn({ high: false }) }];
  for (const entry of WRITE_CATALOG) for (const switches of offs) assertWords(switchRefusal(entry, switches) ?? "", entry.id);
});

test("a field problem names the field by its label", () => {
  for (const entry of OPEN) {
    for (const key of Object.keys(entry.body ?? {})) {
      const checked = checkChanges(entry, { [key]: { wrong: true } });
      if (!checked.ok) assertWords(checked.message, `${entry.id}.${key}`);
    }
  }
});

test("a decided card keeps its rows and drops the heading and the call for a yes", () => {
  const card = 'Change charge "ZZTEST Cloud"\nAsked by: "ZZTEST Alice"\nAmount: RM 20.00 → RM 25.00';
  assert.equal(readCardRows(`${card}\n${describeClosing(true, 24)}`), 'Asked by: "ZZTEST Alice"\nAmount: RM 20.00 → RM 25.00');
  assert.equal(readCardRows("A card from before this format"), "A card from before this format");
});
