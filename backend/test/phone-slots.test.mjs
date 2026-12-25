import assert from "node:assert/strict";
import test from "node:test";
import { pickCardSlots } from "../../frontend/src/lib/phone-slots.ts";

const cell = (heading, extra = {}) => ({ heading, isEmpty: false, hasControls: false, ...extra });

test("a card says who or what and three facts, the rest waits under details", () => {
  const slots = pickCardSlots([cell("Vendor"), cell("Card"), cell("Amount"), cell("Date"), cell("Note"), cell("", { hasControls: true })]);
  assert.deepEqual(slots, ["title", "fact", "fact", "fact", "more", "action"]);
});

test("an empty column is left out and does not use up a fact", () => {
  const slots = pickCardSlots([cell("Vendor"), cell("Card", { isEmpty: true }), cell("Amount"), cell("")]);
  assert.deepEqual(slots, ["title", "none", "fact", "none"]);
});
