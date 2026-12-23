// A blob: page runs with this site's origin and the signed-in cookie, so only images and PDFs ever open in a tab.
const VIEWABLE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"]);

export function viewableType(mimeType: string | null | undefined): string | null {
  const normalized = String(mimeType ?? "").split(";")[0].trim().toLowerCase();
  return VIEWABLE_TYPES.has(normalized) ? normalized : null;
}
