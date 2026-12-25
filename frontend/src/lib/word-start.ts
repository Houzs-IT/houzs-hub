// Where the query first appears as a whole word. No lookbehind: iOS before 16.4 cannot read it.
export function findWordStart(text: string, query: string): number {
  const escapedQuery = query.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const match = new RegExp(`(^|[^\\p{L}\\p{N}_])${escapedQuery}(?![\\p{L}\\p{N}_])`, "iu").exec(text);
  return match ? match.index + match[1].length : -1;
}
