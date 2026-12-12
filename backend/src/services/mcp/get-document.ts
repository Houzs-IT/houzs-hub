// get_document (owner 2026-12-12): a ticket by its code, with its data and every attachment
// attached to the reply - images as MCP image content, anything else as an embedded resource.

export const FILE_EMBED_MAX_BYTES = 15 * 1024 * 1024;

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
  return files.map((f) => ({ fileId: ticketFileId(code, f), name: f.name, mimeType: f.mimeType, sizeKB: Math.round(f.size / 1024) }));
}

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export type FileItem = { type: "image"; data: string; mimeType: string } | { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };

export function fileItem(uri: string, mimeType: string, bytes: Uint8Array): FileItem {
  return mimeType.startsWith("image/") ? { type: "image", data: toBase64(bytes), mimeType } : { type: "resource", resource: { uri, mimeType, blob: toBase64(bytes) } };
}
