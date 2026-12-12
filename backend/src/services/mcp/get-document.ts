// get_document (owner 2026-12-12): a ticket by its code, with its data and every attachment
// attached to the reply - images as MCP image content, anything else as an embedded resource.

export const EMBED_FILES_MAX = 10;
export const EMBED_TOTAL_MAX_BYTES = 15 * 1024 * 1024;

export type TicketFile = { id: number; name: string; mimeType: string; size: number };

/** The attachments of GET /api/v1/dev/tickets/:code (each event's list), oldest first. */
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

/** Embed in order while under both caps; the rest are links only. */
export function planEmbeds<T extends { size: number }>(files: T[]): { embed: T[]; linkOnly: T[] } {
  const embed: T[] = [];
  const linkOnly: T[] = [];
  let total = 0;
  for (const f of files) {
    if (embed.length < EMBED_FILES_MAX && f.size > 0 && total + f.size <= EMBED_TOTAL_MAX_BYTES) {
      embed.push(f);
      total += f.size;
    } else linkOnly.push(f);
  }
  return { embed, linkOnly };
}

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export type FileItem = { type: "image"; data: string; mimeType: string } | { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };

/** Images as `image` content; anything else (PDF, Excel, Word, video) as an embedded resource. */
export function fileItem(uri: string, mimeType: string, bytes: Uint8Array): FileItem {
  return mimeType.startsWith("image/") ? { type: "image", data: toBase64(bytes), mimeType } : { type: "resource", resource: { uri, mimeType, blob: toBase64(bytes) } };
}
