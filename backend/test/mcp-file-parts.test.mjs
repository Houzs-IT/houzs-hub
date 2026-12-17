import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PDFDocument, PDFName } from "pdf-lib";
import { FILE_MAX_BYTES, filePart, fileUri, PART_MAX_BYTES, partArg, safeFileName } from "../src/services/mcp/file-parts.ts";
import { ticketFileReply } from "../src/services/mcp/get-document.ts";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const input = (bytes, fileName, mimeType, part = 1) => ({ bytes, fileName, mimeType, uriKind: "attachment", uriId: "HC-0042:7", part, callFor: (next) => `get_file {id: "HC-0042:7", part: ${next}}` });
const fromBase64 = (b64) => new Uint8Array(Buffer.from(b64, "base64"));
const SAFE = /^[A-Za-z0-9._-]+$/;

async function bigPdf(pageCount, bytesPerPage) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    const page = doc.addPage([200, 200]);
    page.drawText(`page ${i + 1}`, { x: 20, y: 100 });
    page.node.set(PDFName.of("Filler"), doc.context.register(doc.context.stream(randomBytes(bytesPerPage))));
  }
  return doc.save();
}

const ticketWith = (files) => ({ ok: true, value: { events: [{ attachments: files.map((f) => ({ id: f.id, filename: f.name, mime: f.mime, size: f.size })) }] } });

test("a small image comes back as an image item, with no URL anywhere in the reply", async () => {
  const sent = await filePart(input(PNG, "screen.png", "image/png"));
  assert.equal(sent.ok, true);
  assert.deepEqual(sent.item, { type: "image", data: Buffer.from(PNG).toString("base64"), mimeType: "image/png" });
  assert.equal(sent.meta.parts, 1);
  const reply = await ticketFileReply(
    { readTicket: async () => ticketWith([{ id: 7, name: "screen.png", mime: "image/png", size: PNG.length }]), readAttachment: async () => ({ status: 200, bytes: PNG }) },
    "HC-0042:7",
    undefined,
  );
  assert.equal(reply.ok, true);
  assert.equal(reply.item.type, "image");
  assert.doesNotMatch(JSON.stringify([reply.meta, reply.item]), /https?:|\/api\/|downloadUrl|expires/i);
});

test("a small PDF and a small xlsx come back as a resource with a blob", async () => {
  const pdfBytes = await bigPdf(2, 10);
  const pdf = await filePart(input(pdfBytes, "report.pdf", "application/pdf"));
  assert.equal(pdf.item.type, "resource");
  assert.equal(pdf.item.resource.mimeType, "application/pdf");
  assert.equal(pdf.item.resource.uri, "houzs-hub-file://attachment/HC-0042-7/report.pdf");
  assert.equal((await PDFDocument.load(fromBase64(pdf.item.resource.blob))).getPageCount(), 2);
  const xlsxBytes = new TextEncoder().encode("PK fake xlsx");
  const xlsx = await filePart(input(xlsxBytes, "hub-tickets-2026-12-13.xlsx", XLSX));
  assert.equal(xlsx.item.type, "resource");
  assert.deepEqual(fromBase64(xlsx.item.resource.blob), xlsxBytes);
});

test("a big PDF splits by pages into parts that each open on their own", async () => {
  const pdfBytes = await bigPdf(8, 3 * 1024 * 1024);
  assert.ok(pdfBytes.byteLength > PART_MAX_BYTES);
  const first = await filePart(input(pdfBytes, "Big Scan.pdf", "application/pdf"));
  assert.equal(first.ok, true);
  assert.ok(first.meta.parts >= 3, String(first.meta.parts));
  let pages = 0;
  for (let part = 1; part <= first.meta.parts; part++) {
    const sent = await filePart(input(pdfBytes, "Big Scan.pdf", "application/pdf", part));
    assert.equal(sent.ok, true);
    assert.equal(sent.item.resource.mimeType, "application/pdf");
    assert.match(sent.meta.partName, /^Big-Scan-pages-\d+-\d+-of-8\.pdf$/);
    assert.match(sent.item.resource.uri, /^houzs-hub-file:\/\/attachment\/HC-0042-7\/Big-Scan-pages-\d+-\d+-of-8\.pdf$/);
    const blob = fromBase64(sent.item.resource.blob);
    assert.ok(blob.byteLength <= PART_MAX_BYTES, `part ${part} is ${blob.byteLength} bytes`);
    pages += (await PDFDocument.load(blob)).getPageCount();
    if (part < first.meta.parts) assert.match(sent.meta.next, new RegExp(`part: ${part + 1}`));
  }
  assert.equal(pages, 8);
});

test("a big binary (and a PDF pdf-lib cannot read) splits into 10 MB byte parts that join back", async () => {
  for (const [name, mimeType] of [["clip.mp4", "video/mp4"], ["broken.pdf", "application/pdf"]]) {
    const original = randomBytes(PART_MAX_BYTES * 2 + 12345);
    const first = await filePart(input(original, name, mimeType));
    assert.equal(first.meta.parts, 3);
    const joined = [];
    for (let part = 1; part <= 3; part++) {
      const sent = await filePart(input(original, name, mimeType, part));
      assert.equal(sent.item.resource.mimeType, "application/octet-stream");
      assert.equal(sent.meta.partName, `${name}.part${part}of3`);
      joined.push(fromBase64(sent.item.resource.blob));
    }
    assert.ok(Buffer.concat(joined).equals(original), name);
    assert.match(first.meta.howToJoin, /copy \/b/);
  }
});

test("a file over 100 MB is refused with its name and size, before or after reading it", async () => {
  const refused = await filePart(input(new Uint8Array(FILE_MAX_BYTES + 1), "huge video.mp4", "video/mp4"));
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 413);
  assert.match(refused.message, /^huge-video\.mp4 is 100\.0 MB/);
  let fetched = false;
  const reply = await ticketFileReply(
    { readTicket: async () => ticketWith([{ id: 7, name: "huge.mp4", mime: "video/mp4", size: FILE_MAX_BYTES + 1 }]), readAttachment: async () => ((fetched = true), { status: 200, bytes: PNG }) },
    "HC-0042:7",
    1,
  );
  assert.equal(reply.ok, false);
  assert.equal(reply.status, 413);
  assert.equal(fetched, false, "never read");
});

test("a bad part number is refused", async () => {
  assert.equal(partArg(undefined), 1);
  assert.equal(partArg("2"), 2);
  for (const bad of [0, -1, 1.5, "x"]) assert.equal(partArg(bad), null, String(bad));
  const outOfRange = await filePart(input(PNG, "screen.png", "image/png", 2));
  assert.equal(outOfRange.ok, false);
  assert.equal(outOfRange.status, 400);
  assert.match(outOfRange.message, /has 1 part; part 2 does not exist/);
  const reply = await ticketFileReply({ readTicket: async () => assert.fail("not read"), readAttachment: async () => assert.fail("not read") }, "HC-0042:7", 0);
  assert.equal(reply.ok, false);
  assert.equal(reply.status, 400);
  const big = await filePart(input(randomBytes(PART_MAX_BYTES + 1), "a.bin", "application/octet-stream", 3));
  assert.match(big.message, /has 2 parts; part 3 does not exist/);
});

test("names and URIs are safe: no %, spaces, slashes or Chinese, never percent-encoded", async () => {
  assert.equal(safeFileName("Qi Qi Chong 中文 %20.pdf"), "Qi-Qi-Chong-20.pdf");
  assert.equal(safeFileName("Qi%20Qi%20Chong.pdf"), "Qi-20Qi-20Chong.pdf");
  assert.equal(safeFileName("  (scan) / [final].jpg "), "scan-final-.jpg");
  assert.equal(safeFileName("中文"), "file");
  assert.equal(safeFileName(""), "file");
  assert.equal(fileUri("attachment", "HC-0042:7", "a b.pdf"), "houzs-hub-file://attachment/HC-0042-7/a-b.pdf");
  const sent = await filePart(input(new TextEncoder().encode("%PDF-1.7"), "Qi Qi Chong 中文 %20.pdf", "application/pdf"));
  assert.equal(sent.meta.fileName, "Qi-Qi-Chong-20.pdf");
  assert.equal(sent.meta.partName, "Qi-Qi-Chong-20.pdf");
  assert.match(sent.item.resource.uri.replace("houzs-hub-file://", ""), /^[A-Za-z0-9._\-/]+$/);
  assert.doesNotMatch(JSON.stringify(sent.meta) + sent.item.resource.uri, /%/);
  const parts = await filePart(input(randomBytes(PART_MAX_BYTES + 1), "Qi Qi (中文).bin", "application/octet-stream", 2));
  assert.equal(parts.meta.partName, "Qi-Qi-.bin.part2of2");
  assert.ok(SAFE.test(parts.meta.partName));
});

test("a 403 on the ticket still fetches nothing", async () => {
  let fetched = false;
  const reply = await ticketFileReply(
    {
      readTicket: async () => ({ ok: false, status: 403, message: "Not available to your role: you do not have permission for this in the hub.", note: "no permission" }),
      readAttachment: async () => ((fetched = true), { status: 200, bytes: PNG }),
    },
    "HC-0042:7",
    1,
  );
  assert.equal(reply.ok, false);
  assert.equal(reply.status, 403);
  assert.equal(fetched, false);
  assert.equal("item" in reply, false);
  const notListed = await ticketFileReply({ readTicket: async () => ticketWith([]), readAttachment: async () => ((fetched = true), { status: 200, bytes: PNG }) }, "HC-0042:99", 1);
  assert.equal(notListed.status, 404);
  assert.equal(fetched, false, "an attachment not on the ticket is never read");
  const attachment403 = await ticketFileReply(
    { readTicket: async () => ticketWith([{ id: 7, name: "a.png", mime: "image/png", size: 3 }]), readAttachment: async () => ({ status: 403, bytes: null }) },
    "HC-0042:7",
    1,
  );
  assert.equal(attachment403.ok, false);
  assert.equal(attachment403.status, 403);
});
