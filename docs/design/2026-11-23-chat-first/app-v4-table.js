// The table this dated page was drawn with: values in rows under each group's label, its total last.
import { esc } from "../system/parts.js";

document.head.insertAdjacentHTML(
  "beforeend",
  `<style>
.xtable{width:100%;border-collapse:collapse;font-size:14.5px;font-variant-numeric:tabular-nums}
.xtable th{text-align:left;font-size:12.5px;font-weight:600;color:var(--muted);padding:0 0 5px}
.xtable td{padding:4px 0}.xtable td:last-child,.xtable th:last-child{text-align:right}
.xtable .xtot td{font-weight:650;padding-top:8px}
.xtable th.xg{padding-top:10px}
.xnote{color:var(--muted);font-size:13px}
</style>`
);

export const TableBlock = ({ groups, total, unit }) =>
  `<table class="xtable">${groups.map((g, i) => `<tr><th${i ? ' class="xg"' : ""}>${esc(g.label)}</th><th>${i ? "" : esc(unit ?? "")}</th></tr>${g.rows.map(([name, value, note]) => `<tr><td>${esc(name)}${note ? ` <span class="xnote">· ${esc(note)}</span>` : ""}</td><td>${esc(value)}</td></tr>`).join("")}`).join("")}<tr class="xtot"><td>Total</td><td>${esc(total)}</td></tr></table>`;
