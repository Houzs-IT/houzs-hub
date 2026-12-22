// Plain WebP only as the image item: Claude does not accept SVG image content, so the annotated page is HTML / CSS.
// RBAC: a page or button this person may not use gets no picture, only the note.
import { HELP_SHOTS, HELP_SHOTS_CAPTURED_AT, type Box, type Shot } from "./howto/help-shots-data.ts";
import { HOWTO_GUIDES, screenForPath, whereIs } from "./howto/index.ts";
import { SCREENS } from "./howto/screens.ts";
import { canOpenPage, gatePasses, hubLink, NO_PERMISSION_NOTE, type HowtoUser } from "./howto/types.ts";
import { fileUri, safeFileName, toBase64, type ImageItem, type ResourceItem } from "./file-parts.ts";

export { HELP_SHOTS_CAPTURED_AT };
export const TEST_DATA_NOTE = "This screenshot uses made-up test data, so names and numbers differ from yours, but the layout and the buttons are the same.";

export type ShotHit = { page: string; label: string; shot: Shot; box: Box };

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

export function boxOn(page: string, label: string): ShotHit | null {
  const shot = Object.prototype.hasOwnProperty.call(HELP_SHOTS, page) ? HELP_SHOTS[page] : null;
  if (!shot) return null;
  const key = Object.keys(shot.boxes).find((k) => norm(k) === norm(label));
  return key ? { page, label: key, shot, box: shot.boxes[key] } : null;
}

function candidatePages(page: string): string[] {
  const path = page.split("?")[0];
  const withQuery = Object.keys(HELP_SHOTS).filter((k) => k.startsWith(`${path}?`) && k !== page);
  return [...new Set([page, path, ...withQuery])];
}

export function resolveShot(args: { path?: string; guide_id?: string; step?: number; label?: string }): ShotHit | { error: string } {
  const label = (args.label ?? "").trim();
  if (args.guide_id) {
    const guide = HOWTO_GUIDES.find((x) => x.id === args.guide_id);
    if (!guide) return { error: `No guide "${args.guide_id}". Use how_to to find the guide id.` };
    const steps = guide.steps.filter((s) => s.page && s.highlight);
    const want = args.step && args.step > 0 ? guide.steps[args.step - 1] : steps[0];
    if (!want?.page || !(label || want.highlight)) return { error: `That step of "${guide.id}" has no button to show. Use its link instead.` };
    for (const pageKey of candidatePages(want.page)) {
      const matchedBox = boxOn(pageKey, label || want.highlight!);
      if (matchedBox) return matchedBox;
    }
    return { error: `"${label || want.highlight}" is not on the captured screenshot of ${want.page} (it may be below the fold or need a record open). Use the step's link instead: it outlines the button on the real page.` };
  }
  if (args.path) {
    const raw = args.path.replace(/^https?:\/\/[^/]+/i, "");
    const screen = screenForPath(raw);
    const pages = [...new Set([raw, ...(screen ? candidatePages(screen.path) : []), ...candidatePages(raw)])];
    for (const pageKey of pages) {
      if (!Object.prototype.hasOwnProperty.call(HELP_SHOTS, pageKey)) continue;
      const matchedBox = label ? boxOn(pageKey, label) : ((firstLabel) => (firstLabel ? boxOn(pageKey, firstLabel) : null))(Object.keys(HELP_SHOTS[pageKey].boxes)[0]);
      if (matchedBox) return matchedBox;
    }
    return { error: `No screenshot of ${label ? `"${label}" on ` : ""}${raw.split("?")[0]} yet. Use the page link instead.` };
  }
  if (!label) return { error: "Give a guide_id (+ step), a path (+ label) or a label." };
  for (const match of whereIs(label)) {
    for (const pageKey of candidatePages(match.screen.path)) {
      const matchedBox = boxOn(pageKey, match.action?.label ?? label);
      if (matchedBox) return matchedBox;
    }
  }
  for (const pageKey of Object.keys(HELP_SHOTS)) {
    const matchedBox = boxOn(pageKey, label);
    if (matchedBox) return matchedBox;
  }
  return { error: `"${label}" is not on any captured screenshot. Use where_is for the page and its link.` };
}

export function mayUse(matchedBox: ShotHit, user: HowtoUser): boolean {
  if (!canOpenPage(matchedBox.page, user)) return false;
  const screen = SCREENS.find((s) => s.path === screenForPath(matchedBox.page)?.path);
  const action = screen?.actions.find((a) => norm(a.label) === norm(matchedBox.label));
  return !action?.need || gatePasses(action.need, user);
}

export const redBoxOf = (matchedBox: ShotHit) => ({ x: matchedBox.box[0], y: matchedBox.box[1], width: matchedBox.box[2], height: matchedBox.box[3], screenshotWidth: matchedBox.shot.w, screenshotHeight: matchedBox.shot.h });

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// No SVG and no script: the box is positioned in percent so it scales with the picture.
export function annotatedHtml(matchedBox: ShotHit, webpBase64: string, caption: string): string {
  const [boxX, boxY, boxWidth, boxHeight] = matchedBox.box;
  const pad = 6;
  const pct = (value: number, total: number) => `${((value / total) * 100).toFixed(3)}%`;
  const left = pct(Math.max(0, boxX - pad), matchedBox.shot.w);
  const top = pct(Math.max(0, boxY - pad), matchedBox.shot.h);
  const width = pct(Math.min(matchedBox.shot.w, boxWidth + pad * 2), matchedBox.shot.w);
  const height = pct(Math.min(matchedBox.shot.h, boxHeight + pad * 2), matchedBox.shot.h);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(caption)}</title>
<style>body{margin:0;background:#111;color:#fff;font:16px system-ui,Segoe UI,sans-serif;display:flex;flex-direction:column;align-items:center}
.wrap{position:relative;max-width:100%;width:${matchedBox.shot.w}px}.wrap img{display:block;width:100%;height:auto}
.box{position:absolute;left:${left};top:${top};width:${width};height:${height};border:4px solid #e11d48;border-radius:8px;box-sizing:border-box;box-shadow:0 0 0 9999px rgba(0,0,0,.25)}
.cap{width:${matchedBox.shot.w}px;max-width:100%;box-sizing:border-box;padding:12px 16px;background:#1f2937}.note{opacity:.75;font-size:13px;margin-top:4px}</style></head>
<body><div class="wrap"><img alt="${esc(caption)}" src="data:image/webp;base64,${webpBase64}"><div class="box"></div></div>
<div class="cap">${esc(caption)}<div class="note">${esc(TEST_DATA_NOTE)}</div></div></body></html>`;
}

// The screenshot's demo ticket (?selected=) means nothing on the real hub.
export function livePage(page: string): string {
  const [path, query = ""] = page.split("?");
  const queryParams = new URLSearchParams(query);
  queryParams.delete("selected");
  const rest = queryParams.toString();
  return rest ? `${path}?${rest}` : path;
}

export const annotatedFileName = (matchedBox: ShotHit): string => safeFileName(`${matchedBox.label}-annotated.html`);

export function showMeText(matchedBox: ShotHit, origin: string, hasAnnotated: boolean) {
  return {
    caption: `Press "${matchedBox.label}" (inside the red box)`,
    press: matchedBox.label,
    page: matchedBox.page,
    redBox: redBoxOf(matchedBox),
    redBoxNote: `The button is inside the red box at x ${matchedBox.box[0]}, y ${matchedBox.box[1]} (${matchedBox.box[2]} × ${matchedBox.box[3]} px) on the ${matchedBox.shot.w} × ${matchedBox.shot.h} screenshot.`,
    ...(hasAnnotated ? { annotatedFile: annotatedFileName(matchedBox), annotatedNote: "The annotated picture (box and caption drawn on) is attached as an HTML file." } : {}),
    openThePage: hubLink(origin, livePage(matchedBox.page), matchedBox.label) ?? matchedBox.page,
    note: TEST_DATA_NOTE,
    capturedAt: HELP_SHOTS_CAPTURED_AT,
  };
}

export function showMeContent(matchedBox: ShotHit, text: ReturnType<typeof showMeText>, webpBase64: string, annotated: string | null): [{ type: "text"; text: string }, ImageItem, ...ResourceItem[]] {
  const image: ImageItem = { type: "image", data: webpBase64, mimeType: "image/webp" };
  const annotatedItem: ResourceItem[] = annotated
    ? [{ type: "resource", resource: { uri: fileUri("screenshot", matchedBox.page, annotatedFileName(matchedBox)), mimeType: "text/html", blob: toBase64(new TextEncoder().encode(annotated)) } }]
    : [];
  return [{ type: "text", text: JSON.stringify(text) }, image, ...annotatedItem];
}

export const noPermissionText = (matchedBox: ShotHit) => ({ page: matchedBox.page, press: matchedBox.label, canUse: false, note: NO_PERMISSION_NOTE });

export const SHOW_ME_TOOL = {
  name: "show_me",
  title: "Show me where to click (screenshot)",
  description:
    "A screenshot of the hub page (plain WebP image in the reply) with the red-box coordinates of the button to press, the annotated picture (red box and caption drawn on) attached as an HTML file, and the live-page link that outlines the button. No download links. Pass guide_id (+ step) from how_to, or path (+ label) from where_is / explain_screen, or just label. The screenshot uses made-up test data; the layout is the same.",
  inputSchema: {
    type: "object",
    properties: {
      guide_id: { type: "string", description: "A how_to guide id" },
      step: { type: "number", description: "Step number in that guide (default: the first step with a button)" },
      path: { type: "string", description: "Hub page path, e.g. /tickets or /billing?tab=register" },
      label: { type: "string", description: "The button / tab label, e.g. New ticket" },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
} as const;
