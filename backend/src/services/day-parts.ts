// The working day in five parts, cut around the shift the same way as Hookka ERP's own "When is it slow" page,
// so a morning means the same hours in every system. A slot is a half hour after midnight, Malaysia time.
export type DayPart = { key: string; label: string; hours: string; fromSlot: number; toSlot: number };

export const DAY_PARTS: readonly DayPart[] = [
  { key: "start", label: "Start of work", hours: "07:30 - 09:00", fromSlot: 15, toSlot: 18 },
  { key: "morning", label: "Morning", hours: "09:00 - 13:00", fromSlot: 18, toSlot: 26 },
  { key: "afternoon", label: "Afternoon", hours: "13:00 - 17:30", fromSlot: 26, toSlot: 35 },
  { key: "end", label: "End of work", hours: "17:30 - 19:00", fromSlot: 35, toSlot: 38 },
  { key: "night", label: "Evening and night", hours: "Before 07:30 and after 19:00", fromSlot: 38, toSlot: 15 },
];

export const SLOT_MINUTES = 30;

export const partOfSlot = (slot: number): DayPart => DAY_PARTS.find((part) => slot >= part.fromSlot && slot < part.toSlot) ?? DAY_PARTS[DAY_PARTS.length - 1];
