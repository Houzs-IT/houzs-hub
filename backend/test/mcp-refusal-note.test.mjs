import { test } from "node:test";
import assert from "node:assert/strict";
import { noteRefusal } from "../src/services/mcp/refusal-note.ts";
import { describeOutcome } from "../src/services/mcp/staff-words.ts";

test("a refused lookup keeps the sentence the person was told", () => {
  assert.equal(noteRefusal("", false, 'Give "ticket_id" first.'), 'Give "ticket_id" first.');
  assert.equal(noteRefusal("", false, JSON.stringify({ refused: "This switch is off." })), "This switch is off.");
});

test("typed words, contact details and figures are not kept", () => {
  const kept = noteRefusal("", false, 'No ticket "ZZTEST Printer Ali" for zz@example.test, 012-345 6789, RM 12,345.60.');
  for (const leak of ["Ali", "zz@example", "6789", "12,345"]) assert.ok(!kept.includes(leak), kept);
});

test("a note the tool wrote stays, and an answer gets none", () => {
  assert.equal(noteRefusal("rate limited", false, "Wait a minute."), "rate limited");
  assert.equal(noteRefusal("", true, "All fine."), "");
});

test("the lookups list says why", () => {
  assert.equal(describeOutcome(false, "This switch is off.", 403), "Refused: This switch is off.");
  assert.equal(describeOutcome(false, "blocked path", 400), "Refused");
});
