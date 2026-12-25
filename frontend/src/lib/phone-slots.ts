// Which part of a phone card each column of one table row becomes. A card says at most four
// things (who or what, then three facts); the rest sits under "Show all details".
export type CardSlot = "title" | "fact" | "action" | "more" | "none";

export interface CardCell {
  heading: string;
  isEmpty: boolean;
  hasControls: boolean;
}

export const CARD_FACTS = 3;

export function pickCardSlots(cells: CardCell[]): CardSlot[] {
  const titleIndex = cells.findIndex((cell) => cell.heading && !cell.isEmpty);
  let factCount = 0;
  return cells.map((cell, index) => {
    if (index === titleIndex) return "title";
    if (!cell.heading) return cell.hasControls ? "action" : "none";
    if (cell.isEmpty) return "none";
    if (factCount >= CARD_FACTS) return "more";
    factCount += 1;
    return "fact";
  });
}
