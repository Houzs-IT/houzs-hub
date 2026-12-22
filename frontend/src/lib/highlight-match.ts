const INTERACTIVE = "button, a, [role='button'], [role='tab'], [role='menuitem'], [role='option'], summary, label, input[type='button'], input[type='submit']";
const SCAN = `${INTERACTIVE}, th, h1, h2, h3, h4, legend, span, div, p, li, td, input, textarea, select`;

export const normLabel = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
const tight = (s: string): string => s.replace(/\s+/g, "").toLowerCase();
// A leading icon glyph is part of some buttons' text ("+ Add room", "+Book a room"): ignore it.
const bare = (s: string): string => normLabel(s).replace(/^[^\p{L}\p{N}]+/u, "");

const visible = (el: Element): boolean => {
  if (!(el instanceof HTMLElement)) return false;
  const view = el.ownerDocument.defaultView;
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (node instanceof HTMLElement && node.hidden) return false;
    if (node.getAttribute("aria-hidden") === "true") return false;
    const style = view?.getComputedStyle(node);
    if (style && (style.display === "none" || style.visibility === "hidden")) return false;
  }
  return true;
};

const laidOut = (el: Element): boolean => {
  const rect = el.getBoundingClientRect();
  const width = el.ownerDocument.defaultView?.innerWidth ?? Infinity;
  return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < width;
};

const ownText = (el: Element): string => {
  if (el instanceof HTMLInputElement && (el.type === "button" || el.type === "submit")) return el.value;
  return el.textContent ?? "";
};

const matches = (candidate: string, want: string): boolean => {
  if (!candidate) return false;
  return normLabel(candidate) === normLabel(want) || tight(candidate) === tight(want) || (bare(want) !== "" && bare(candidate) === bare(want));
};

// The deepest text match wins, then its nearest interactive ancestor is returned (a span inside a button gives the button).
export function findHighlightTarget(root: ParentNode, label: string): HTMLElement | null {
  if (!normLabel(label)) return null;
  const shown = Array.from(root.querySelectorAll(SCAN)).filter(visible);
  const all = shown.some(laidOut) ? shown.filter(laidOut) : shown;
  const byAttr = all.find((el) => ["aria-label", "title", "placeholder"].some((a) => matches(el.getAttribute(a) ?? "", label)));
  const byText = all.filter((el) => matches(ownText(el), label));
  const deepest = byText.filter((el) => !byText.some((o) => o !== el && el.contains(o)));
  const first: Element | undefined = deepest.length ? deepest[0] : undefined;
  const pick = deepest.find((el) => el.closest(INTERACTIVE)) ?? first ?? byAttr;
  if (!pick) return null;
  const interactive = pick.closest(INTERACTIVE);
  return (interactive instanceof HTMLElement ? interactive : pick) as HTMLElement;
}

export function withoutHighlight(href: string): string {
  const url = new URL(href);
  url.searchParams.delete("highlight");
  return `${url.pathname}${url.search}${url.hash}`;
}
