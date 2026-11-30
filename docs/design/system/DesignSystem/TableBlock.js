// TableBlock (DesignSystem/TableBlock.swift): values in rows, the last column right-aligned, its total last. Props: the
// `table` block (`columns`, `rows`, `total`, `from`), or its groups (`groups`: each `label`, `rows` of `[name, value,
// note?]`, the first a header over `unit`) as App v4 draws a bead order.
import { uiCopy } from "../ui-copy.js";
import { esc } from "../parts.js";

const grouped = ({ groups, total, unit }) =>
  `<table class="xtable">${groups.map((g, i) => `<tr><th${i ? ' class="xg"' : ""}>${esc(g.label)}</th><th>${i ? "" : esc(unit ?? "")}</th></tr>${g.rows.map(([name, value, note]) => `<tr><td>${esc(name)}${note ? ` <span class="xnote">· ${esc(note)}</span>` : ""}</td><td>${esc(value)}</td></tr>`).join("")}`).join("")}<tr class="xtot"><td>${uiCopy.total}</td><td>${esc(total)}</td></tr></table>`;

export function render(props) {
  if (props.groups) {
    return grouped(props);
  }
  const { columns, rows, total } = props;
  const cells = (tag, row) => row.map((c) => `<${tag}>${esc(c)}</${tag}>`).join("");
  const sum = total === undefined ? "" : columns.length === 1 ? `<tr class="xtot"><td>${uiCopy.total} ${esc(total)}</td></tr>` : `<tr class="xtot"><td>${uiCopy.total}</td>${"<td></td>".repeat(Math.max(0, columns.length - 2))}<td>${esc(total)}</td></tr>`;
  return `<table class="xtable"><tr>${cells("th", columns)}</tr>${rows.map((r) => `<tr>${cells("td", r)}</tr>`).join("")}${sum}</table>`;
}
