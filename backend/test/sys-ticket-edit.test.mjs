import { test } from "node:test";
import assert from "node:assert/strict";
import "./support/load-app.mjs";

const { editRefusal } = await import("../src/services/tickets.ts");

test("the reporter may edit an open request that IT has not picked up", () => {
  assert.equal(editRefusal({ status: "open", assigneeId: null }), null);
});

test("an open request with an assignee is refused: IT has picked it up", () => {
  assert.match(editRefusal({ status: "open", assigneeId: 4 }) ?? "", /IT has this request now/);
});

test("every status other than open is refused, whether or not it has an assignee", () => {
  for (const status of ["in_progress", "on_hold", "testing", "waiting_reporter", "resolved", "closed"]) {
    assert.match(editRefusal({ status, assigneeId: null }) ?? "", /IT has this request now/, status);
    assert.match(editRefusal({ status, assigneeId: 4 }) ?? "", /IT has this request now/, status);
  }
});
