// Which part of a phone card each column of one table row becomes. A card says at most four
// things (who or what, then three facts); the rest sits under "Show all details".
export type CardSlot = "title" | "fact" | "action" | "more" | "none" | "note";

export interface CardCell {
  heading: string;
  isEmpty: boolean;
  hasControls: boolean;
  isNote: boolean;
}

export const CARD_FACTS = 3;

export function pickCardSlots(cells: CardCell[], factLimit: number): CardSlot[] {
  const titleIndex = cells.findIndex((cell) => cell.heading && !cell.isEmpty);
  let factCount = 0;
  return cells.map((cell, index) => {
    if (cell.isNote) return "note";
    if (index === titleIndex) return "title";
    if (!cell.heading) return cell.hasControls ? "action" : "none";
    if (cell.isEmpty) return "none";
    if (factCount >= factLimit) return "more";
    factCount += 1;
    return "fact";
  });
}
