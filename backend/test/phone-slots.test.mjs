import assert from "node:assert/strict";
import test from "node:test";
import { pickCardSlots } from "../../frontend/src/lib/phone-slots.ts";

const cell = (heading, extra = {}) => ({ heading, isEmpty: false, hasControls: false, isNote: false, ...extra });

test("a card says who or what and three facts, the rest waits under details", () => {
  const slots = pickCardSlots([cell("Vendor"), cell("Card"), cell("Amount"), cell("Date"), cell("Note"), cell("", { hasControls: true })], 3);
  assert.deepEqual(slots, ["title", "fact", "fact", "fact", "more", "action"]);
});

test("an empty column is left out and does not use up a fact", () => {
  const slots = pickCardSlots([cell("Vendor"), cell("Card", { isEmpty: true }), cell("Amount"), cell("")], 3);
  assert.deepEqual(slots, ["title", "none", "fact", "none"]);
});

test("a note across several columns carries no column name, and a full table hides nothing", () => {
  assert.deepEqual(pickCardSlots([cell("System"), cell("Paid"), cell("", { isNote: true })], 3), ["title", "fact", "note"]);
  const day = [cell("Day"), cell("Mon"), cell("Tue"), cell("Wed"), cell("Thu"), cell("Today")];
  assert.deepEqual(pickCardSlots(day, day.length), ["title", "fact", "fact", "fact", "fact", "fact"]);
});
