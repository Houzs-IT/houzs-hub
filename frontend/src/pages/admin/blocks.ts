// Each 15-minute block keeps its worst item (highest rank), so 288 five-minute checks fit one strip.
export const BLOCKS = 96;
const BLOCK_MS = 15 * 60_000;

export type Block<T> = { from: number; worst: T | null; count: number };

export function toBlocks<T>(items: T[], at: (item: T) => string, rank: (item: T) => number, now = Date.now()): Block<T>[] {
  const start = now - BLOCKS * BLOCK_MS;
  const blocks: Block<T>[] = Array.from({ length: BLOCKS }, (_, blockIndex) => ({ from: start + blockIndex * BLOCK_MS, worst: null, count: 0 }));
  for (const item of items) {
    const blockIndex = Math.floor((Date.parse(at(item)) - start) / BLOCK_MS);
    const block = blocks[blockIndex];
    if (!block) continue;
    block.count += 1;
    if (!block.worst || rank(item) > rank(block.worst)) block.worst = item;
  }
  return blocks;
}
