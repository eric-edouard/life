// ItemsBlock (Items/ItemsBlock.swift): things that wait, as rows. Props: the `items` block, its `life:` refs; a ref
// resolved to its thread item (as `read_life_conversation` sends it) is drawn as that item's row. `rows` draws a list an answer
// itself carries instead (each `face` as HTML, `title`, `line`, and `person` for a face that opens a profile).
import { esc } from "../parts.js";
import { render as itemRow } from "./ItemRow.js";

const rowOf = (row) =>
  `<div class="fr"><span class="disc"${row.person ? ` data-person="${esc(row.person)}"` : ""}>${row.face}</span><span class="tx"><b>${esc(row.title)}</b><small>${row.line}</small></span></div>`;

export function render(items) {
  if (items.rows) {
    return `<div class="fc">${items.rows.map(rowOf).join("")}</div>`;
  }
  const resolved = items.filter((item) => item && typeof item === "object");
  return resolved
    .map((item) => itemRow({ isOpen: resolved.length === 1 && item.state === "needs_you", ...item }))
    .join("");
}
