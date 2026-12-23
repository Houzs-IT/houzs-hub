// get_invoice_pdf and get_meeting_file: the file is read as the person through the hub page's own route, so that
// route's permission check decides; bad ids never reach a route, and nothing is written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileNameFromDisposition, invoicePdfRequest, meetingFileRequest, RECORD_FILE_TOOLS, runRecordFileTool } from "../src/services/mcp/record-files.ts";
import { classifyPath } from "../src/services/mcp/access.ts";
import { TOOL_NEEDS, toolAllowed } from "../src/services/mcp/visibility.ts";
import { catalogEntry } from "../src/services/mcp/write-catalog.ts";

const PDF_BYTES = new TextEncoder().encode("%PDF-1.4 ZZTEST invoice");

function fakeRoutes(answers) {
  const calls = [];
  const readFile = async (path) => {
    calls.push(path);
    const answer = answers[path];
    if (!answer) return Response.json({ error: "File not found" }, { status: 404 });
    return answer();
  };
  return { calls, readFile };
}

const pdfReply = (name) => () =>
  new Response(PDF_BYTES, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}"`, "Content-Length": String(PDF_BYTES.length) } });

test("ids are whole numbers only and always name a readable, unblocked route", () => {
  assert.equal(invoicePdfRequest(12).path, "/api/v1/dev/billing/invoices/12/file");
  assert.equal(meetingFileRequest("7", 3).path, "/api/v1/meetings/meetings/7/files/3");
  for (const badId of ["", "1/../2", "1;2", "-1", "1.5", "../attachments/4", null, undefined, "9".repeat(13)]) {
    assert.equal(invoicePdfRequest(badId), null, `invoice ${String(badId)}`);
    assert.equal(meetingFileRequest(badId, 1), null, `meeting ${String(badId)}`);
    assert.equal(meetingFileRequest(1, badId), null, `file ${String(badId)}`);
  }
  assert.ok(classifyPath(invoicePdfRequest(12).path).ok);
  assert.ok(classifyPath(meetingFileRequest(7, 3).path).ok);
});

test("a bad id is refused before any route is read", async () => {
  const routes = fakeRoutes({});
  const reply = await runRecordFileTool("get_invoice_pdf", { invoice_id: "../1" }, routes.readFile);
  assert.equal(reply.ok, false);
  assert.equal(reply.status, 400);
  assert.deepEqual(routes.calls, []);
});

test("get_invoice_pdf returns the PDF itself, named as the route names it", async () => {
  const routes = fakeRoutes({ "/api/v1/dev/billing/invoices/12/file": pdfReply("ZZTEST-vendor-invoice.pdf") });
  const reply = await runRecordFileTool("get_invoice_pdf", { invoice_id: 12 }, routes.readFile);
  assert.equal(reply.ok, true);
  assert.equal(reply.meta.fileName, "ZZTEST-vendor-invoice.pdf");
  assert.equal(reply.item.type, "resource");
  assert.equal(reply.item.resource.mimeType, "application/pdf");
  assert.deepEqual(routes.calls, ["/api/v1/dev/billing/invoices/12/file"]);
});

test("without billing permission the route's own 403 is passed on and no bytes are sent", async () => {
  const routes = fakeRoutes({ "/api/v1/dev/billing/invoices/12/file": () => Response.json({ error: "Forbidden" }, { status: 403 }) });
  const reply = await runRecordFileTool("get_invoice_pdf", { invoice_id: 12 }, routes.readFile);
  assert.equal(reply.ok, false);
  assert.equal(reply.status, 403);
  assert.equal(reply.message, "Forbidden");
});

test("a meeting the person is not in answers not found (the route scopes it), never the file", async () => {
  const routes = fakeRoutes({});
  const reply = await runRecordFileTool("get_meeting_file", { meeting_id: 7, file_id: 3 }, routes.readFile);
  assert.equal(reply.ok, false);
  assert.equal(reply.status, 404);
  assert.deepEqual(routes.calls, ["/api/v1/meetings/meetings/7/files/3"]);
});

test("a meeting file keeps its UTF-8 name and type; over 100 MB is refused before reading", async () => {
  const meetingPath = "/api/v1/meetings/meetings/7/files/3";
  const routes = fakeRoutes({
    [meetingPath]: () => new Response(new TextEncoder().encode("ZZTEST notes"), { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment; filename=\"_.bin\"; filename*=UTF-8''ZZTEST%20minutes.bin" } }),
  });
  const reply = await runRecordFileTool("get_meeting_file", { meeting_id: 7, file_id: 3 }, routes.readFile);
  assert.equal(reply.ok, true);
  assert.equal(reply.meta.fileName, "ZZTEST-minutes.bin");
  const huge = fakeRoutes({ [meetingPath]: () => new Response("x", { headers: { "Content-Length": String(200 * 1024 * 1024) } }) });
  const tooBig = await runRecordFileTool("get_meeting_file", { meeting_id: 7, file_id: 3 }, huge.readFile);
  assert.equal(tooBig.status, 413);
  assert.equal(fileNameFromDisposition(null, "fallback.pdf"), "fallback.pdf");
});

test("tool rules: invoice PDF needs billing; meeting files are left to the route; both read-only", () => {
  const sw = { main: true };
  const write = {};
  assert.equal(toolAllowed("get_invoice_pdf", ["billing_view"], sw, write), true);
  assert.equal(toolAllowed("get_invoice_pdf", ["billing_edit"], sw, write), true);
  assert.equal(toolAllowed("get_invoice_pdf", ["it"], sw, write), false);
  assert.equal(TOOL_NEEDS.get_meeting_file, null);
  for (const tool of RECORD_FILE_TOOLS) assert.deepEqual(tool.annotations, { readOnlyHint: true, openWorldHint: false });
});

test("the connector reads these files as the person (innerGet with the token), never through the attachment bypass", () => {
  const src = readFileSync(new URL("../src/routes/mcp/connector/tools.ts", import.meta.url), "utf8");
  const handler = src.slice(src.indexOf('case "get_invoice_pdf"'), src.indexOf('case "audit_trail"'));
  assert.match(handler, /runRecordFileTool\(name, args, \(path\) => innerGet\(c, token, path\)\)/);
  assert.doesNotMatch(handler, /innerGet\([^)]*true\)/, "no fileRead mark: these routes are not on the blocked list");
});

test("the uploads stay closed on purpose, with a plain reason", () => {
  assert.equal(catalogEntry("meetings_files").tier, "excluded");
  assert.match(catalogEntry("meetings_files").reason, /never uploads/);
  assert.equal(catalogEntry("users_create").tier, "excluded");
  assert.match(catalogEntry("users_create").reason, /password/);
});
