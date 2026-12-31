import { sql } from "drizzle-orm";
import { schema } from "../db/client";

// Where the opening time went, as sums: over the openings that told it, and over the slow ones among them.
export type PageSpeedSplit = {
  splitOpened: number;
  splitMs: number;
  serverMs: number;
  networkMs: number;
  codeMs: number;
  slowSplitOpened: number;
  slowMs: number;
  slowServerMs: number;
  slowNetworkMs: number;
  slowCodeMs: number;
};
// The same for one opening on average, as the Slow pages screen shows it.
export type AverageSplit = { opened: number; serverMs: number; networkMs: number; codeMs: number; otherMs: number };

export const NO_SPLIT: PageSpeedSplit = { splitOpened: 0, splitMs: 0, serverMs: 0, networkMs: 0, codeMs: 0, slowSplitOpened: 0, slowMs: 0, slowServerMs: 0, slowNetworkMs: 0, slowCodeMs: 0 };
const SPLIT_FIELDS = Object.keys(NO_SPLIT) as (keyof PageSpeedSplit)[];

const speed = schema.pageSpeed;
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

// Parts that are missing or add up to more than the time itself are dropped; the timing beside them is still kept.
export function readSplit(parts: unknown, opened: number, totalMs: number, slow: number): PageSpeedSplit {
  if (!parts || typeof parts !== "object") return NO_SPLIT;
  const { server_ms: serverMs, network_ms: networkMs, code_ms: codeMs, slow_ms: slowMs, slow_server_ms: slowServerMs, slow_network_ms: slowNetworkMs, slow_code_ms: slowCodeMs } = parts as Record<string, unknown>;
  if (!isCount(serverMs) || !isCount(networkMs) || !isCount(codeMs) || !isCount(slowMs) || !isCount(slowServerMs) || !isCount(slowNetworkMs) || !isCount(slowCodeMs)) return NO_SPLIT;
  if (serverMs + networkMs + codeMs > totalMs || slowMs > totalMs || slowServerMs + slowNetworkMs + slowCodeMs > slowMs) return NO_SPLIT;
  return { splitOpened: opened, splitMs: totalMs, serverMs, networkMs, codeMs, slowSplitOpened: slow, slowMs, slowServerMs, slowNetworkMs, slowCodeMs };
}

export function addSplits(first: PageSpeedSplit, second: PageSpeedSplit): PageSpeedSplit {
  const sum = { ...first };
  for (const field of SPLIT_FIELDS) sum[field] += second[field];
  return sum;
}

export const addSentSplit = Object.fromEntries(
  SPLIT_FIELDS.map((field) => [field, sql`${speed[field]} + ${sql.raw(`excluded.${speed[field].name}`)}`]),
);

const averageOf = (sum: (typeof speed)[keyof PageSpeedSplit], opened: (typeof speed)[keyof PageSpeedSplit]) =>
  sql<number>`coalesce(round(sum(${sum}) / nullif(sum(${opened}), 0)), 0)::int`;

export const splitAverages = {
  splitOpened: sql<number>`sum(${speed.splitOpened})::int`,
  splitMs: averageOf(speed.splitMs, speed.splitOpened),
  serverMs: averageOf(speed.serverMs, speed.splitOpened),
  networkMs: averageOf(speed.networkMs, speed.splitOpened),
  codeMs: averageOf(speed.codeMs, speed.splitOpened),
  slowSplitOpened: sql<number>`sum(${speed.slowSplitOpened})::int`,
  slowMs: averageOf(speed.slowMs, speed.slowSplitOpened),
  slowServerMs: averageOf(speed.slowServerMs, speed.slowSplitOpened),
  slowNetworkMs: averageOf(speed.slowNetworkMs, speed.slowSplitOpened),
  slowCodeMs: averageOf(speed.slowCodeMs, speed.slowSplitOpened),
};

const describeSplit = (opened: number, wholeMs: number, serverMs: number, networkMs: number, codeMs: number): AverageSplit | null =>
  opened ? { opened, serverMs, networkMs, codeMs, otherMs: Math.max(0, wholeMs - serverMs - networkMs - codeMs) } : null;

// Folds the ten columns of a group into the two splits the screen reads. Null where no opening told it.
export function foldSplit<Row extends PageSpeedSplit>(row: Row) {
  const { splitOpened, splitMs, serverMs, networkMs, codeMs, slowSplitOpened, slowMs, slowServerMs, slowNetworkMs, slowCodeMs, ...timing } = row;
  return {
    ...timing,
    split: describeSplit(splitOpened, splitMs, serverMs, networkMs, codeMs),
    slowSplit: describeSplit(slowSplitOpened, slowMs, slowServerMs, slowNetworkMs, slowCodeMs),
  };
}
