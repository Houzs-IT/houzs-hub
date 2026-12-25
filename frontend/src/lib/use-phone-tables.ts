import { useEffect } from "react";
import { CARD_FACTS, pickCardSlots, type CardCell } from "./phone-slots";

const PHONE = "(max-width: 767px)";
const TOGGLE = "[data-details-toggle]";

// "Show all details" is a button in a cell of its own, so a keyboard and a screen reader reach it.
function placeToggle(row: HTMLTableRowElement, hasMore: boolean) {
  const present = row.querySelector<HTMLTableCellElement>(TOGGLE);
  if (!hasMore) return present?.remove();
  const toggleCell = present ?? row.appendChild(document.createElement("td"));
  if (present) return;
  toggleCell.dataset.detailsToggle = "";
  toggleCell.dataset.slot = "toggle";
  const button = toggleCell.appendChild(document.createElement("button"));
  button.type = "button";
  button.textContent = "Show all details";
  button.setAttribute("aria-expanded", "false");
}

function labelRow(row: HTMLTableRowElement, headings: string[], factLimit: number) {
  const cells = Array.from(row.cells).filter((cell) => !cell.matches(TOGGLE));
  if (cells.length === 1) return;
  let column = 0;
  const labels = cells.map((cell) => {
    const heading = headings[column] ?? "";
    column += cell.colSpan;
    return cell.colSpan > 1 ? "" : heading;
  });
  const slots = pickCardSlots(
    cells.map((cell, index): CardCell => ({
      heading: labels[index],
      isEmpty: ["", "-"].includes(cell.textContent?.trim() ?? "") && !cell.querySelector("input, select, button, a, img, svg"),
      hasControls: !!cell.querySelector("button, a, input, select"),
      isNote: cell.colSpan > 1 && index > 0,
    })),
    factLimit,
  );
  cells.forEach((cell, index) => {
    cell.dataset.slot = slots[index];
    cell.dataset.label = labels[index];
  });
  placeToggle(row, slots.includes("more"));
}

function labelTables(root: HTMLElement) {
  for (const table of root.querySelectorAll("table")) {
    const headRow = table.tHead?.rows[table.tHead.rows.length - 1];
    if (!headRow || headRow.cells.length < 4) continue;
    const headings = Array.from(headRow.cells, (cell) => cell.textContent?.trim() ?? "");
    const factLimit = table.closest("[data-all-facts]") ? headings.length : CARD_FACTS;
    table.toggleAttribute("data-cards", true);
    for (const body of table.tBodies) for (const row of body.rows) labelRow(row, headings, factLimit);
  }
}

function toggleDetails(event: MouseEvent) {
  const button = event.target instanceof Element ? event.target.closest(`${TOGGLE} button`) : null;
  const row = button?.closest("tr");
  if (!button || !row) return;
  event.stopPropagation();
  const isOpen = row.toggleAttribute("data-open");
  button.textContent = isOpen ? "Hide details" : "Show all details";
  button.setAttribute("aria-expanded", String(isOpen));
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
        for (const toggleCell of document.querySelectorAll(TOGGLE)) toggleCell.remove();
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
