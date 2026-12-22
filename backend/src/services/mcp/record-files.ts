import { FILE_MAX_BYTES, filePart, megabytes, partArg, safeFileName, type FileItem } from "./file-parts.ts";

// Files that belong to a record other than a ticket. Each is read as the person through the route the hub page uses,
// so that route's own permission check (billing for invoices, "in the meeting" for meeting files) decides.

const RECORD_ID = /^\d{1,12}$/;
const RO = { readOnlyHint: true, openWorldHint: false };

export type RecordFileRequest = { path: string; uriKind: string; uriId: string; fallbackName: string; callFor: (part: number) => string };
export type RecordFileReply = { ok: true; meta: Record<string, unknown>; item: FileItem; note: string } | { ok: false; status: number; message: string; note: string };

const isRecordId = (raw: unknown): boolean => RECORD_ID.test(String(raw ?? "").trim());

export function invoicePdfRequest(rawInvoiceId: unknown): RecordFileRequest | null {
  if (!isRecordId(rawInvoiceId)) return null;
  const invoiceId = Number(String(rawInvoiceId).trim());
  return {
    path: `/api/v1/dev/billing/invoices/${invoiceId}/file`,
    uriKind: "invoice",
    uriId: String(invoiceId),
    fallbackName: `invoice-${invoiceId}.pdf`,
    callFor: (part) => `get_invoice_pdf {invoice_id: ${invoiceId}, part: ${part}}`,
  };
}

export function meetingFileRequest(rawMeetingId: unknown, rawFileId: unknown): RecordFileRequest | null {
  if (!isRecordId(rawMeetingId) || !isRecordId(rawFileId)) return null;
  const meetingId = Number(String(rawMeetingId).trim());
  const fileId = Number(String(rawFileId).trim());
  return {
    path: `/api/v1/meetings/meetings/${meetingId}/files/${fileId}`,
    uriKind: "meeting-file",
    uriId: `${meetingId}-${fileId}`,
    fallbackName: `meeting-${meetingId}-file-${fileId}`,
    callFor: (part) => `get_meeting_file {meeting_id: ${meetingId}, file_id: ${fileId}, part: ${part}}`,
  };
}

// The UTF-8 name when the route gives one, else the plain quoted one.
export function fileNameFromDisposition(disposition: string | null, fallbackName: string): string {
  const utf8Name = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? "")?.[1];
  if (utf8Name) {
    try {
      return decodeURIComponent(utf8Name);
    } catch {
      return fallbackName;
    }
  }
  return /filename="([^"]*)"/i.exec(disposition ?? "")?.[1] || fallbackName;
}

async function readErrorMessage(fileResponse: Response): Promise<string> {
  const errorBody = (await fileResponse.json().catch(() => null)) as { error?: unknown } | null;
  return typeof errorBody?.error === "string" ? errorBody.error : "";
}

export async function recordFileReply(readFile: (path: string) => Promise<Response>, request: RecordFileRequest | null, rawPart: unknown, badIdMessage: string): Promise<RecordFileReply> {
  if (!request) return { ok: false, status: 400, message: badIdMessage, note: "bad id" };
  const part = partArg(rawPart);
  if (part === null) return { ok: false, status: 400, message: "part is a whole number from 1.", note: "bad part" };
  const fileResponse = await readFile(request.path);
  if (fileResponse.status === 404) {
    await fileResponse.body?.cancel();
    return { ok: false, status: 404, message: "That file was not found, or this person may not open it.", note: "not found" };
  }
  if (fileResponse.status !== 200) {
    const reason = await readErrorMessage(fileResponse);
    return { ok: false, status: fileResponse.status, message: reason || `The file could not be read (HTTP ${fileResponse.status}).`, note: `refused ${fileResponse.status}` };
  }
  const declaredSize = Number(fileResponse.headers.get("Content-Length") ?? "0");
  if (declaredSize > FILE_MAX_BYTES) {
    await fileResponse.body?.cancel();
    return { ok: false, status: 413, message: `The file is ${megabytes(declaredSize)} MB, over the ${megabytes(FILE_MAX_BYTES)} MB the connector can send. Open it in the hub instead.`, note: "too big" };
  }
  const bytes = new Uint8Array(await fileResponse.arrayBuffer());
  const fileName = fileNameFromDisposition(fileResponse.headers.get("Content-Disposition"), request.fallbackName);
  const mimeType = (fileResponse.headers.get("Content-Type") ?? "application/octet-stream").split(";")[0].trim() || "application/octet-stream";
  const sent = await filePart({ bytes, fileName, mimeType, uriKind: request.uriKind, uriId: request.uriId, part, callFor: request.callFor });
  if (!sent.ok) return { ...sent, note: sent.status === 413 ? "too big" : "bad part" };
  return { ok: true, meta: { ...sent.meta, fileName: safeFileName(fileName) }, item: sent.item, note: sent.note };
}

const PART_PROPERTY = { type: "number", description: "Which part of a file over 10 MB, 1..N. Default 1." };

export const RECORD_FILE_TOOLS = [
  {
    name: "get_invoice_pdf",
    title: "A vendor invoice's PDF",
    description: "The PDF stored on one vendor invoice in System billing, as the file itself in the reply. Find the invoice id with erp_get /api/v1/dev/billing (invoices[].id; an invoice with no fileName has no PDF). Over 10 MB it comes in parts by pages. Needs See or Edit system billing.",
    inputSchema: { type: "object", properties: { invoice_id: { type: "number", description: "The invoice id, e.g. 12" }, part: PART_PROPERTY }, required: ["invoice_id"], additionalProperties: false },
    annotations: RO,
  },
  {
    name: "get_meeting_file",
    title: "A file attached to a meeting",
    description: "One file attached to a meeting, as the file itself in the reply. Find the ids with erp_get /api/v1/meetings/meetings/<meeting id> (files[].id). Only people in the meeting can open its files. Over 10 MB it comes in parts.",
    inputSchema: {
      type: "object",
      properties: { meeting_id: { type: "number", description: "The meeting id" }, file_id: { type: "number", description: "The file id from the meeting's files list" }, part: PART_PROPERTY },
      required: ["meeting_id", "file_id"],
      additionalProperties: false,
    },
    annotations: RO,
  },
];

export async function runRecordFileTool(name: string, args: Record<string, unknown>, readFile: (path: string) => Promise<Response>): Promise<RecordFileReply> {
  if (name === "get_invoice_pdf") return recordFileReply(readFile, invoicePdfRequest(args.invoice_id), args.part, "Give an invoice id (a whole number) from erp_get /api/v1/dev/billing.");
  return recordFileReply(readFile, meetingFileRequest(args.meeting_id, args.file_id), args.part, "Give the meeting id and the file id (whole numbers) from the meeting's files list.");
}
