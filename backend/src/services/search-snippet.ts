const CHARS_BEFORE_MATCH = 24;
const CHARS_AFTER_MATCH = 110;

const escapeRegex = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

// For Postgres ~*. Its \m and \M need a letter beside them, so they would miss a search like "50%".
export const toWordPattern = (searchText: string): string => `(^|\\W)${escapeRegex(searchText)}(\\W|$)`;

function findMatchStart(text: string, needle: string): number {
  const wordStart = text.search(new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegex(needle)}(?![\\p{L}\\p{N}_])`, "iu"));
  return wordStart >= 0 ? wordStart : text.toLowerCase().indexOf(needle.toLowerCase());
}

export function cutSnippet(text: string | null, searchText: string): string | null {
  const flatText = (text ?? "").replace(/\s+/g, " ").trim();
  const needle = searchText.replace(/\s+/g, " ").trim();
  const matchStart = needle ? findMatchStart(flatText, needle) : -1;
  if (matchStart < 0) return null;

  const roughStart = Math.max(0, matchStart - CHARS_BEFORE_MATCH);
  const nextSpace = flatText.indexOf(" ", roughStart);
  const start = roughStart > 0 && nextSpace >= 0 && nextSpace < matchStart ? nextSpace + 1 : roughStart;
  const end = Math.min(flatText.length, matchStart + needle.length + CHARS_AFTER_MATCH);
  return `${start > 0 ? "..." : ""}${flatText.slice(start, end).trimEnd()}${end < flatText.length ? "..." : ""}`;
}
