"use client";

import { useEffect } from "react";

/** A header cell's visible words: what a screen reader alone gets (`.sr-only`, an actions column) is left out. */
function visibleText(cell: HTMLTableCellElement): string {
  const copy = cell.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(".sr-only, [aria-hidden='true']").forEach((node) => node.remove());
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** Gives every body cell of each `table[data-stack]` the name of its column (`data-label`), counting spans. */
function label(root: ParentNode) {
  for (const table of root.querySelectorAll<HTMLTableElement>("table[data-stack]")) {
    const head = table.tHead?.rows[table.tHead.rows.length - 1];
    if (!head) continue;
    const names: string[] = [];
    for (const cell of head.cells) for (let i = 0; i < cell.colSpan; i += 1) names.push(visibleText(cell));
    for (const body of table.tBodies) {
      for (const row of body.rows) {
        let column = 0;
        for (const cell of row.cells) {
          // A cell across the whole row ("No posts yet") is a message, not a field.
          const name = cell.colSpan >= names.length ? "" : (names[column] ?? "");
          if (cell.getAttribute("data-label") !== name) cell.setAttribute("data-label", name);
          column += cell.colSpan;
        }
      }
    }
  }
}

/**
 * Phones draw an admin table as one card per row (UI plan phase 1, D-331: `table[data-stack]` in globals.css), the
 * column's name above each value. The names come from the table's own header, so no page repeats them: this one
 * component, in the admin layout, labels every stacked table now and whenever the page changes.
 */
export function TableLabels() {
  useEffect(() => {
    const root = document.querySelector("[data-admin-shell]");
    if (!root) return;
    let frame = 0;
    const run = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => label(root));
    };
    label(root);
    const observer = new MutationObserver(run);
    observer.observe(root, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return null;
}
