// Meeting files are uploaded by people in any company and opened by people in others, so the type is decided here from the bytes.
const SAFE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"]);
export const DOWNLOAD_TYPE = "application/octet-stream";

const startsWithText = (bytes: Uint8Array, offset: number, text: string) =>
  bytes.length >= offset + text.length && [...text].every((character, i) => bytes[offset + i] === character.charCodeAt(0));

export function detectFileType(head: Uint8Array): string {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head[0] === 0x89 && startsWithText(head, 1, "PNG\r\n\x1a\n")) return "image/png";
  if (startsWithText(head, 0, "GIF87a") || startsWithText(head, 0, "GIF89a")) return "image/gif";
  if (startsWithText(head, 0, "RIFF") && startsWithText(head, 8, "WEBP")) return "image/webp";
  if (startsWithText(head, 0, "%PDF-")) return "application/pdf";
  return DOWNLOAD_TYPE;
}

export const safeFileType = (mimeType: string | null | undefined): string => {
  const normalized = String(mimeType ?? "").split(";")[0].trim().toLowerCase();
  return SAFE_TYPES.has(normalized) ? normalized : DOWNLOAD_TYPE;
};

export function fileDownloadHeaders(fileName: string, mimeType: string | null | undefined): Record<string, string> {
  const asciiName = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "") || "file";
  return {
    "Content-Type": safeFileType(mimeType),
    "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "private, no-store",
  };
}
