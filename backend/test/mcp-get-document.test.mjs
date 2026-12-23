import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { filesNote, fillFromStorage, mimeFor, parseTicketFileId, sizeFromHeaders, ticketFileList, ticketFileReply, ticketFiles } from "../src/services/mcp/get-document.ts";
import { pickColumns, TICKET_EXPORT_COLUMNS, unknownFields } from "../src/services/mcp/daily-tools.ts";
import { toolAllowed } from "../src/services/mcp/visibility.ts";

test("get_document: the ticket's own files and every comment's files, in order, each saying where it came from", () => {
  const body = { ticket: { code: "HC-0042" }, events: [
    { id: 1, kind: "created", attachments: [{ id: 7, filename: "screen.png", mime: "image/png", size: 2048 }] },
    { id: 2, kind: "comment" },
    { id: 3, kind: "comment", authorName: "ZZTEST Reporter", createdAt: "2026-12-12T10:13:18.343Z", attachments: [{ id: 9, filename: "log.pdf", mime: "application/pdf", size: 10 }, { id: "x" }] },
  ] };
  assert.deepEqual(ticketFiles(body), [
    { id: 7, name: "screen.png", mimeType: "image/png", size: 2048, from: "ticket" },
    { id: 9, name: "log.pdf", mimeType: "application/pdf", size: 10, from: "comment by ZZTEST Reporter at 2026-12-12T10:13:18.343Z" },
  ]);
  assert.deepEqual(ticketFiles(null), []);
});

test("get_document lists the files (no bytes); fileId names the ticket and the attachment", () => {
  const files = [{ id: 7, name: "screen.png", mimeType: "image/png", size: 2048, from: "ticket" }];
  assert.deepEqual(ticketFileList("HC-0042", files), [{ fileId: "HC-0042:7", name: "screen.png", mimeType: "image/png", sizeKB: 2, from: "ticket" }]);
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
  assert.doesNotMatch(doc, /innerGet\(/, "get_document reads files only through storedSize");
  assert.match(doc, /storedSize\(c, token, attachmentId\)/);
  const probe = src.slice(src.indexOf("async function storedSize"), src.indexOf("async function storedSize") + 400);
  assert.match(probe, /Range: "bytes=0-0"/, "one byte of a file, never the whole of it");
  const file = src.slice(src.indexOf('case "get_file"'), src.indexOf('case "fetch"'));
  assert.match(file, /ticketFileReply\(/);
  assert.match(file, /readTicket: \(code\) => readValue\(c, token, `\/api\/v1\/dev\/tickets\//, "the ticket is read as the person");
  assert.match(file, /innerGet\(c, token, `\/api\/v1\/dev\/attachments\//, "the bytes are read as the person");
  assert.equal(toolAllowed("get_file", ["it"], sw, write), true);
  assert.equal(toolAllowed("get_file", [], sw, write), false);
});

// Live test 11: CONTS-0118 said an Excel was attached and the list was empty.
const CONTS_LIKE = { ticket: { code: "ZZ-0118", description: "I have consolidated the requests from your Excel file" }, events: [
  { id: 1, kind: "created", attachments: [] },
  { id: 2, kind: "comment", body: "i have attach in excel with screenshort", attachments: [] },
] };

test("live test 11: no file reached the hub but the text mentions one: 'attachment missing', not a bare empty list", async () => {
  const listed = await fillFromStorage("ZZ-0118", ticketFiles(CONTS_LIKE), async () => assert.fail("nothing to check"));
  assert.deepEqual(listed, []);
  assert.match(filesNote(listed, CONTS_LIKE), /^Attachment missing: .*no file reached the hub/);
  assert.equal(filesNote([], { events: [{ kind: "created", body: "printer jam" }] }), undefined, "no mention, no note");
});

test("live test 11: ticket AND comment files are listed and fetchable; a file gone from storage says 'attachment missing'", async () => {
  const body = { events: [
    { id: 1, kind: "created", attachments: [{ id: 7, filename: "screen.png", mime: "image/png", size: 2048 }] },
    { id: 2, kind: "comment", authorName: "ZZTEST Reporter", attachments: [{ id: 9, filename: "requests.xlsx", mime: "", size: null }, { id: 11, filename: "gone.pdf", mime: "application/pdf", size: 5 }] },
  ] };
  const stored = { 7: { status: 206, size: 2048 }, 9: { status: 206, size: 51_200 }, 11: { status: 404, size: null } };
  const listed = await fillFromStorage("ZZ-0042", ticketFiles(body), async (id) => stored[id]);
  assert.deepEqual(listed.map((file) => [file.fileId, file.from.split(" ")[0], file.mimeType, file.sizeKB, file.missing ?? false]), [
    ["ZZ-0042:7", "ticket", "image/png", 2, false],
    ["ZZ-0042:9", "comment", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 50, false],
    ["ZZ-0042:11", "comment", "application/pdf", 1, true],
  ]);
  assert.match(filesNote(listed, body), /^Attachment missing: gone\.pdf is recorded/);

  const xlsx = new Uint8Array([0x50, 0x4b, 3, 4]);
  const ticket = { ok: true, value: body };
  const fetched = await ticketFileReply({ readTicket: async () => ticket, readAttachment: async () => ({ status: 200, bytes: xlsx }), statAttachment: async () => ({ status: 206, size: 4 }) }, "ZZ-0042:9", 1);
  assert.equal(fetched.ok, true, fetched.message);
  assert.equal(fetched.item.type, "resource", "the file itself, not a link");
  assert.equal(fetched.item.resource.mimeType, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(fetched.meta.size, 4, "size filled from the bytes");
  const gone = await ticketFileReply({ readTicket: async () => ticket, readAttachment: async () => ({ status: 404, bytes: null }), statAttachment: async () => assert.fail("size is known") }, "ZZ-0042:11", 1);
  assert.equal(gone.ok, false);
  assert.match(gone.message, /^Attachment missing: gone\.pdf/);
});

test("live test 13: mime and size are filled, never null", () => {
  assert.equal(mimeFor(null, "a.xlsx"), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(mimeFor("application/octet-stream", "photo.JPG"), "image/jpeg");
  assert.equal(mimeFor("", "notes"), "application/octet-stream");
  assert.equal(mimeFor("Image/PNG", "x.bin"), "image/png");
  assert.equal(sizeFromHeaders(new Headers({ "Content-Range": "bytes 0-0/12345", "Content-Length": "1" })), 12345);
  assert.equal(sizeFromHeaders(new Headers({ "Content-Length": "77" })), 77);
  assert.equal(sizeFromHeaders(new Headers()), null);
});

test("live test 13: export_excel says which requested fields were not found", () => {
  assert.deepEqual(unknownFields(TICKET_EXPORT_COLUMNS, ["code", "Title", "sla", " department "]), ["sla", "department"]);
  assert.deepEqual(unknownFields(TICKET_EXPORT_COLUMNS, undefined), []);
  assert.deepEqual(pickColumns(TICKET_EXPORT_COLUMNS, ["code", "sla"]).map((column) => column.key), ["code"]);
  const src = readFileSync(new URL("../src/routes/mcp/connector/tools.ts", import.meta.url), "utf8");
  const exportCase = src.slice(src.indexOf('case "export_excel"'), src.indexOf('case "export_excel"') + 4000);
  assert.match(exportCase, /fieldsNotFound: notFound/);
});
