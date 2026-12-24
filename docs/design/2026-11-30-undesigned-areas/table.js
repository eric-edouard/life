// The table these dated pages were drawn with: values in rows, the last column right-aligned, its total last.
import { esc } from "../system/parts.js";

document.head.insertAdjacentHTML(
  "beforeend",
  `<style>
.xtable{width:100%;border-collapse:collapse;font-size:14.5px;font-variant-numeric:tabular-nums}
.xtable th{text-align:left;font-size:12.5px;font-weight:600;color:var(--muted);padding:0 0 5px}
.xtable td{padding:4px 0}.xtable td:last-child,.xtable th:last-child{text-align:right}
.xtable .xtot td{font-weight:650;padding-top:8px}
</style>`
);

export function TableBlock({ columns, rows, total }) {
  const cells = (tag, row) => row.map((c) => `<${tag}>${esc(c)}</${tag}>`).join("");
  const sum = total === undefined ? "" : columns.length === 1 ? `<tr class="xtot"><td>Total ${esc(total)}</td></tr>` : `<tr class="xtot"><td>Total</td>${"<td></td>".repeat(Math.max(0, columns.length - 2))}<td>${esc(total)}</td></tr>`;
  return `<table class="xtable"><tr>${cells("th", columns)}</tr>${rows.map((r) => `<tr>${cells("td", r)}</tr>`).join("")}${sum}</table>`;
}
