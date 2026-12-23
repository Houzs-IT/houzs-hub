const CHARS_BEFORE_MATCH = 24;
const CHARS_AFTER_MATCH = 110;

export function cutSnippet(text: string | null, searchText: string): string | null {
  const flatText = (text ?? "").replace(/\s+/g, " ").trim();
  const needle = searchText.replace(/\s+/g, " ").trim().toLowerCase();
  const matchStart = needle ? flatText.toLowerCase().indexOf(needle) : -1;
  if (matchStart < 0) return null;

  const roughStart = Math.max(0, matchStart - CHARS_BEFORE_MATCH);
  const nextSpace = flatText.indexOf(" ", roughStart);
  const start = roughStart > 0 && nextSpace >= 0 && nextSpace < matchStart ? nextSpace + 1 : roughStart;
  const end = Math.min(flatText.length, matchStart + needle.length + CHARS_AFTER_MATCH);
  return `${start > 0 ? "..." : ""}${flatText.slice(start, end).trimEnd()}${end < flatText.length ? "..." : ""}`;
}
