// ItemsBlock (Items/ItemsBlock.swift): things that wait, as rows that unfold their card in place. Props: the `items`
// block, its `life:` refs; a ref resolved to its thread item (as `read_thread` sends it) is drawn as that item's row.
// Inputs: items
import { render as itemRow } from "./ItemRow.js";

export function render(items) {
  return items
    .map((item) => itemRow(typeof item === "string" ? { ref: item.replace(/^life:/, ""), state: "needs_you" } : item))
    .join("");
}
