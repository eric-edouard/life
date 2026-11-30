// TableBlock (DesignSystem/TableBlock.swift): values in rows, the last column right-aligned, its total last. Props: the
// `table` block (`columns`, `rows`, `total`, `from`).
// Inputs: columns, rows, total, from
import { esc } from "../parts.js";

export function render({ columns, rows, total }) {
  const cells = (tag, row) => row.map((c) => `<${tag}>${esc(c)}</${tag}>`).join("");
  const sum = total === undefined ? "" : `<tr class="xtot"><td>Total</td>${"<td></td>".repeat(Math.max(0, columns.length - 2))}<td>${esc(total)}</td></tr>`;
  return `<table class="xtable"><tr>${cells("th", columns)}</tr>${rows.map((r) => `<tr>${cells("td", r)}</tr>`).join("")}${sum}</table>`;
}
