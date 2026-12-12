import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ticketFiles, planEmbeds, fileItem, EMBED_FILES_MAX, EMBED_TOTAL_MAX_BYTES } from "../src/services/mcp/get-document.ts";
import { toolAllowed } from "../src/services/mcp/visibility.ts";

test("get_document: every event's attachments, in order", () => {
  const body = { ticket: { code: "HC-0042" }, events: [
    { id: 1, attachments: [{ id: 7, filename: "screen.png", mime: "image/png", size: 2048 }] },
    { id: 2 },
    { id: 3, attachments: [{ id: 9, filename: "log.pdf", mime: "application/pdf", size: 10 }, { id: "x" }] },
  ] };
  assert.deepEqual(ticketFiles(body), [
    { id: 7, name: "screen.png", mimeType: "image/png", size: 2048 },
    { id: 9, name: "log.pdf", mimeType: "application/pdf", size: 10 },
  ]);
  assert.deepEqual(ticketFiles(null), []);
});

test("get_document: at most 10 files / 15 MB attached, the rest as links", () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ id: i, size: 100 }));
  assert.equal(planEmbeds(many).embed.length, EMBED_FILES_MAX);
  const big = planEmbeds([{ id: 1, size: EMBED_TOTAL_MAX_BYTES + 1 }, { id: 2, size: 5 }]);
  assert.deepEqual(big.embed.map((f) => f.id), [2]);
  assert.deepEqual(big.linkOnly.map((f) => f.id), [1]);
});

test("get_document: image -> image content; PDF / other -> embedded resource", () => {
  const b = new TextEncoder().encode("%PDF-1.7");
  assert.deepEqual(fileItem("u", "image/png", new Uint8Array([1, 2, 3])), { type: "image", data: "AQID", mimeType: "image/png" });
  const r = fileItem("u", "application/pdf", b);
  assert.equal(r.type, "resource");
  assert.ok(r.resource.blob.startsWith("JVBERi0"));
});

test("get_document: IT staff only (same as fetch); reads the ticket as the person before any file", () => {
  const sw = { main: true };
  const write = { toolAction: {}, permission: {}, actions: [] };
  assert.equal(toolAllowed("get_document", ["it"], sw, write), true);
  assert.equal(toolAllowed("get_document", [], sw, write), false);
  const src = readFileSync(new URL("../src/routes/mcp/connector/tools.ts", import.meta.url), "utf8");
  const block = src.slice(src.indexOf('case "get_document"'), src.indexOf('case "fetch"'));
  assert.ok(block.indexOf("readValue(c, token, `/api/v1/dev/tickets/") < block.indexOf("innerGet(c, token, `/api/v1/dev/attachments/"));
  assert.match(block, /if \(!readResult\.ok\) return failed/);
});
