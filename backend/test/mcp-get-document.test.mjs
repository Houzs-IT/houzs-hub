import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ticketFiles, ticketFileList, parseTicketFileId } from "../src/services/mcp/get-document.ts";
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

test("get_document lists the files (no bytes); fileId names the ticket and the attachment", () => {
  const files = [{ id: 7, name: "screen.png", mimeType: "image/png", size: 2048 }];
  assert.deepEqual(ticketFileList("HC-0042", files), [{ fileId: "HC-0042:7", name: "screen.png", mimeType: "image/png", sizeKB: 2 }]);
  assert.deepEqual(parseTicketFileId("hc-0042:7"), { code: "HC-0042", attachmentId: 7 });
  assert.equal(parseTicketFileId("7"), null);
  assert.equal(parseTicketFileId("HC-0042:../7"), null);
});

test("get_document: IT staff only (same as fetch); reads the ticket as the person before any file", () => {
  const sw = { main: true };
  const write = { toolAction: {}, permission: {}, actions: [] };
  assert.equal(toolAllowed("get_document", ["it"], sw, write), true);
  assert.equal(toolAllowed("get_document", [], sw, write), false);
  const src = readFileSync(new URL("../src/routes/mcp/connector/tools.ts", import.meta.url), "utf8");
  const doc = src.slice(src.indexOf('case "get_document"'), src.indexOf('case "get_file"'));
  assert.match(doc, /if \(!readResult\.ok\) return failed/);
  assert.doesNotMatch(doc, /innerGet\(/, "get_document never fetches file bytes");
  const file = src.slice(src.indexOf('case "get_file"'), src.indexOf('case "fetch"'));
  assert.match(file, /ticketFileReply\(/);
  assert.match(file, /readTicket: \(code\) => readValue\(c, token, `\/api\/v1\/dev\/tickets\//, "the ticket is read as the person");
  assert.match(file, /innerGet\(c, token, `\/api\/v1\/dev\/attachments\//, "the bytes are read as the person");
  assert.equal(toolAllowed("get_file", ["it"], sw, write), true);
  assert.equal(toolAllowed("get_file", [], sw, write), false);
});
