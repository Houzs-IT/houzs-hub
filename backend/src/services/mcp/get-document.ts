// get_document lists a ticket's attachments; get_file returns one of them as the file itself.
import { FILE_MAX_BYTES, filePart, partArg, safeFileName, type FileItem } from "./file-parts.ts";

export type TicketFile = { id: number; name: string; mimeType: string; size: number };

export function ticketFiles(body: unknown): TicketFile[] {
  const events = (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) return [];
  const out: TicketFile[] = [];
  for (const e of events as { attachments?: unknown }[]) {
    if (!Array.isArray(e?.attachments)) continue;
    for (const a of e.attachments as Record<string, unknown>[]) {
      const id = Number(a.id);
      if (!Number.isInteger(id)) continue;
      out.push({ id, name: String(a.filename ?? `attachment-${id}`), mimeType: String(a.mime ?? "application/octet-stream"), size: Number(a.size) || 0 });
    }
  }
  return out;
}

export function ticketFileId(code: string, file: TicketFile): string {
  return `${code}:${file.id}`;
}

export function parseTicketFileId(raw: unknown): { code: string; attachmentId: number } | null {
  const match = /^([A-Z]{1,6}-\d{1,8}):(\d{1,12})$/.exec(String(raw ?? "").trim().toUpperCase());
  return match ? { code: match[1], attachmentId: Number(match[2]) } : null;
}

export function ticketFileList(code: string, files: TicketFile[]): { fileId: string; name: string; mimeType: string; sizeKB: number }[] {
  return files.map((f) => ({ fileId: ticketFileId(code, f), name: safeFileName(f.name), mimeType: f.mimeType, sizeKB: Math.round(f.size / 1024) }));
}

export type TicketRead = { ok: true; value: unknown } | { ok: false; status: number; message: string; note: string };
export type TicketFileDeps = {
  readTicket: (code: string) => Promise<TicketRead>;
  readAttachment: (attachmentId: number) => Promise<{ status: number; bytes: Uint8Array | null }>;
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
  if (file.size > FILE_MAX_BYTES) {
    return { ok: false, status: 413, message: `${safeFileName(file.name)} is ${(file.size / 1024 / 1024).toFixed(1)} MB, over the ${FILE_MAX_BYTES / 1024 / 1024} MB the connector can send. It is not sent.`, note: "too big" };
  }
  const attachment = await deps.readAttachment(file.id);
  if (attachment.status !== 200 || !attachment.bytes) return { ok: false, status: attachment.status === 200 ? 500 : attachment.status, message: `The file could not be read (HTTP ${attachment.status}).`, note: "file read failed" };
  const fileId = ticketFileId(ref.code, file);
  const sent = await filePart({ bytes: attachment.bytes, fileName: file.name, mimeType: file.mimeType, uriKind: "attachment", uriId: fileId, part, callFor: (next) => `get_file {id: "${fileId}", part: ${next}}` });
  if (!sent.ok) return { ...sent, note: sent.status === 413 ? "too big" : "bad part" };
  return { ok: true, meta: { ...sent.meta, fileId }, item: sent.item, note: sent.note };
}
