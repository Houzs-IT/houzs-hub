import { useEffect } from "react";
import { pickCardSlots, type CardCell } from "./phone-slots";

const PHONE = "(max-width: 767px)";

function labelRow(row: HTMLTableRowElement, headings: string[]) {
  const cells = Array.from(row.cells);
  if (cells.length === 1) return;
  const slots = pickCardSlots(
    cells.map((cell, index): CardCell => ({
      heading: headings[index] ?? "",
      isEmpty: ["", "-"].includes(cell.textContent?.trim() ?? "") && !cell.querySelector("input, select, button, a, img, svg"),
      hasControls: !!cell.querySelector("button, a, input, select"),
    })),
  );
  cells.forEach((cell, index) => {
    cell.dataset.slot = slots[index];
    cell.dataset.label = headings[index] ?? "";
  });
  row.toggleAttribute("data-more", slots.includes("more"));
}

function labelTables(root: HTMLElement) {
  for (const table of root.querySelectorAll("table")) {
    const headRow = table.tHead?.rows[table.tHead.rows.length - 1];
    if (!headRow || headRow.cells.length < 4) continue;
    const headings = Array.from(headRow.cells, (cell) => cell.textContent?.trim() ?? "");
    table.toggleAttribute("data-cards", true);
    for (const body of table.tBodies) for (const row of body.rows) labelRow(row, headings);
  }
}

// The row's ::after is the "Show all details" line, so a tap below the last cell opens it.
function toggleDetails(event: MouseEvent) {
  const row = event.target;
  if (!(row instanceof HTMLTableRowElement) || !row.hasAttribute("data-more")) return;
  event.stopPropagation();
  row.toggleAttribute("data-open");
}

export function usePhoneTables() {
  useEffect(() => {
    const phone = window.matchMedia(PHONE);
    let observer: MutationObserver | null = null;
    const start = () => {
      observer?.disconnect();
      observer = null;
      if (!phone.matches) {
        for (const table of document.querySelectorAll("table[data-cards]")) table.removeAttribute("data-cards");
        return;
      }
      labelTables(document.body);
      observer = new MutationObserver(() => labelTables(document.body));
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    };
    start();
    phone.addEventListener("change", start);
    document.addEventListener("click", toggleDetails, true);
    return () => {
      observer?.disconnect();
      phone.removeEventListener("change", start);
      document.removeEventListener("click", toggleDetails, true);
    };
  }, []);
}
