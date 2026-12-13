// get_document lists a ticket's attachments; get_file returns one of them as the file itself.
import { FILE_MAX_BYTES, filePart, partArg, safeFileName, type FileItem } from "./file-parts.ts";

// size is null when the hub did not record it; the list fills it from the stored file (fillFromStorage).
export type TicketFile = { id: number; name: string; mimeType: string; size: number | null; from: string };

const OCTET = "application/octet-stream";
const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  mp4: "video/mp4",
  mov: "video/quicktime",
  zip: "application/zip",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  csv: "text/csv",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  json: "application/json",
};

// A browser that does not know a type uploads it as "" or octet-stream; the name usually does.
export function mimeFor(recorded: unknown, fileName: string): string {
  const mime = String(recorded ?? "").trim().toLowerCase();
  if (mime && mime !== OCTET) return mime;
  return MIME_BY_EXTENSION[fileName.toLowerCase().split(".").pop() ?? ""] ?? OCTET;
}

// Files on the ticket itself and on every comment, each saying where it came from.
export function ticketFiles(body: unknown): TicketFile[] {
  const events = (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) return [];
  const out: TicketFile[] = [];
  for (const e of events as Record<string, unknown>[]) {
    if (!Array.isArray(e?.attachments)) continue;
    const author = String(e.authorName ?? e.author_name ?? "").trim();
    const at = String(e.createdAt ?? e.created_at ?? "");
    const from = e.kind === "created" ? "ticket" : `${String(e.kind ?? "comment")}${author ? ` by ${author}` : ""}${at ? ` at ${at}` : ""}`;
    for (const a of e.attachments as Record<string, unknown>[]) {
      const id = Number(a.id);
      if (!Number.isInteger(id)) continue;
      const name = String(a.filename ?? `attachment-${id}`);
      const size = a.size === null || a.size === undefined || a.size === "" ? null : Number(a.size);
      out.push({ id, name, mimeType: mimeFor(a.mime, name), size: Number.isFinite(size) ? size : null, from });
    }
  }
  return out;
}

export type StoredCheck = { status: number; size: number | null };
export type ListedFile = { fileId: string; name: string; mimeType: string; sizeKB: number | null; from: string; missing?: true };

// How many stored files one get_document checks; past it, sizes stay as the hub recorded them.
export const STORAGE_CHECK_MAX = 30;

// Each listed file is looked up in storage (one byte of it): a gone file says "attachment missing", a missing size is filled.
export async function fillFromStorage(code: string, files: TicketFile[], check: (attachmentId: number) => Promise<StoredCheck>): Promise<ListedFile[]> {
  return Promise.all(
    files.map(async (file, index) => {
      let size = file.size;
      let missing = false;
      if (index < STORAGE_CHECK_MAX) {
        const stored = await check(file.id).catch((): StoredCheck => ({ status: 0, size: null }));
        if (stored.status === 404) missing = true;
        else if (stored.size !== null && (size === null || size === 0)) size = stored.size;
      }
      const listed: ListedFile = { fileId: ticketFileId(code, file), name: safeFileName(file.name), mimeType: file.mimeType, sizeKB: size === null ? null : Math.max(size > 0 ? 1 : 0, Math.round(size / 1024)), from: file.from };
      return missing ? { ...listed, missing: true as const } : listed;
    }),
  );
}

// Total size from a one-byte ranged read ("bytes 0-0/12345"), else Content-Length.
export function sizeFromHeaders(headers: Headers): number | null {
  const total = /\/(\d+)$/.exec(headers.get("Content-Range") ?? "");
  if (total) return Number(total[1]);
  const length = headers.get("Content-Length");
  return length === null ? null : Number(length);
}

const MENTIONS_FILE = /\battach|\bexcel\b|\.xlsx?\b|\bscreenshot|\bscreen shot|\bscreenshort|\blampir|附件|截图/i;

// Says plainly when the files are not all there, instead of a bare empty list.
export function filesNote(listed: ListedFile[], body: unknown): string | undefined {
  const missing = listed.filter((file) => file.missing);
  if (missing.length) return `Attachment missing: ${missing.map((file) => file.name).join(", ")} ${missing.length === 1 ? "is" : "are"} recorded on this ticket but the file is no longer in the hub's storage. The others can be fetched with get_file.`;
  if (listed.length) return "Attachments on the ticket and on its comments are listed, not attached. Call get_file {id: fileId} for the one the person wants.";
  const events = (body as { events?: unknown; ticket?: Record<string, unknown> } | null) ?? {};
  const texts = [String(events.ticket?.description ?? ""), ...(Array.isArray(events.events) ? (events.events as Record<string, unknown>[]).map((e) => String(e.body ?? "")) : [])];
  if (texts.some((t) => MENTIONS_FILE.test(t))) {
    return "Attachment missing: the text mentions a file, but no file reached the hub with this ticket or any of its comments (nothing was uploaded). Ask the reporter to attach it again.";
  }
  return undefined;
}

export function ticketFileId(code: string, file: TicketFile): string {
  return `${code}:${file.id}`;
}

export function parseTicketFileId(raw: unknown): { code: string; attachmentId: number } | null {
  const match = /^([A-Z]{1,6}-\d{1,8}):(\d{1,12})$/.exec(String(raw ?? "").trim().toUpperCase());
  return match ? { code: match[1], attachmentId: Number(match[2]) } : null;
}

export function ticketFileList(code: string, files: TicketFile[]): ListedFile[] {
  return files.map((f) => ({ fileId: ticketFileId(code, f), name: safeFileName(f.name), mimeType: f.mimeType, sizeKB: f.size === null ? null : Math.round(f.size / 1024), from: f.from }));
}

export type TicketRead = { ok: true; value: unknown } | { ok: false; status: number; message: string; note: string };
export type TicketFileDeps = {
  readTicket: (code: string) => Promise<TicketRead>;
  readAttachment: (attachmentId: number) => Promise<{ status: number; bytes: Uint8Array | null }>;
  // The stored size (one ranged byte), asked when the hub's record has none, before any bytes are read.
  statAttachment: (attachmentId: number) => Promise<StoredCheck>;
};
export type TicketFileReply = { ok: true; meta: Record<string, unknown>; item: FileItem; note: string } | { ok: false; status: number; message: string; note: string };

// The ticket is read as the person first; only an attachment listed on a ticket they may open is fetched.
export async function ticketFileReply(deps: TicketFileDeps, rawId: unknown, rawPart: unknown): Promise<TicketFileReply> {
  const ref = parseTicketFileId(rawId);
  if (!ref) return { ok: false, status: 400, message: "Give a fileId from get_document's files list.", note: "bad id" };
  const part = partArg(rawPart);
  if (part === null) return { ok: false, status: 400, message: "part is a whole number from 1.", note: "bad part" };
  const ticketRead = await deps.readTicket(ref.code);
  if (!ticketRead.ok) return ticketRead;
  const file = ticketFiles(ticketRead.value).find((f) => f.id === ref.attachmentId);
  if (!file) return { ok: false, status: 404, message: "That file is not on this ticket (or no longer is). Call get_document again for the current list.", note: "not listed" };
  // A missing or zero size is never taken as "small": the stored size decides whole file vs parts and the 100 MB refusal.
  let size = file.size ?? 0;
  if (size <= 0) {
    const stored = await deps.statAttachment(file.id);
    if (stored.status === 404) {
      return { ok: false, status: 404, message: `Attachment missing: ${safeFileName(file.name)} is recorded on ticket ${ref.code} but the file is no longer in the hub's storage. Ask the person who attached it to attach it again.`, note: "attachment missing" };
    }
    if (stored.size === null) return { ok: false, status: 502, message: "The file's size could not be read.", note: "size unknown" };
    size = stored.size;
  }
  if (size > FILE_MAX_BYTES) {
    return { ok: false, status: 413, message: `${safeFileName(file.name)} is ${(size / 1024 / 1024).toFixed(1)} MB, over the ${FILE_MAX_BYTES / 1024 / 1024} MB the connector can send. It is not sent.`, note: "too big" };
  }
  const attachment = await deps.readAttachment(file.id);
  if (attachment.status === 404) {
    return { ok: false, status: 404, message: `Attachment missing: ${safeFileName(file.name)} is recorded on ticket ${ref.code} but the file is no longer in the hub's storage. Ask the person who attached it to attach it again.`, note: "attachment missing" };
  }
  if (attachment.bytes && attachment.bytes.length > FILE_MAX_BYTES) {
    return { ok: false, status: 413, message: `${safeFileName(file.name)} is ${(attachment.bytes.length / 1024 / 1024).toFixed(1)} MB, over the ${FILE_MAX_BYTES / 1024 / 1024} MB the connector can send. It is not sent.`, note: "too big" };
  }
  if (attachment.status !== 200 || !attachment.bytes) return { ok: false, status: attachment.status === 200 ? 500 : attachment.status, message: `The file could not be read (HTTP ${attachment.status}).`, note: "file read failed" };
  const fileId = ticketFileId(ref.code, file);
  const sent = await filePart({ bytes: attachment.bytes, fileName: file.name, mimeType: file.mimeType, uriKind: "attachment", uriId: fileId, part, callFor: (next) => `get_file {id: "${fileId}", part: ${next}}` });
  if (!sent.ok) return { ...sent, note: sent.status === 413 ? "too big" : "bad part" };
  return { ok: true, meta: { ...sent.meta, fileId }, item: sent.item, note: sent.note };
}
