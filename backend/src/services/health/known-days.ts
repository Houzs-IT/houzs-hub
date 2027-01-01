// Past days whose numbers do not say what they seem to say. The raw numbers stay; the reason is shown beside them, and
// these days do not count towards "keeps going down". No database here.
export type KnownDay = { kind: "hub_fault" | "shared"; words: string };

const HUB_FAULT: KnownDay = { kind: "hub_fault", words: "most likely the hub's own checking fault: the system was in use that day" };
const SHARED: KnownDay = { kind: "shared", words: "one event that several systems had at the same time, not this system alone" };

const KNOWN_DAYS: Record<string, Record<string, KnownDay>> = {
  "2026-12-26": { HC: HUB_FAULT },
  "2026-12-29": { HC: SHARED, HK: SHARED, CONNECT: SHARED },
};

export const findKnownDay = (systemCode: string | null, day: string): KnownDay | null => (systemCode && KNOWN_DAYS[day]?.[systemCode]) || null;
