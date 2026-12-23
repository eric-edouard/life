// The paper this dated page was drawn with, its key lines as written.
import { esc } from "../system/parts.js";

document.head.insertAdjacentHTML(
  "beforeend",
  `<style>
.xrc{color-scheme:light;border-radius:var(--block-radius);background:var(--paper);color:var(--fg);padding:12px 14px;font-size:var(--text-heading);line-height:1.5;font-family:var(--font-mono)}
.xrc b{font-family:var(--sans);font-size:13px}.xsrc{float:right;margin-left:8px;font-family:var(--sans);font-size:11px;font-weight:650;color:var(--muted)}
</style>`
);

export function DocumentBlock({ kind, lines, title, total }) {
  return `<div class="xrc"><span class="xsrc">${esc(kind.charAt(0).toUpperCase() + kind.slice(1))}</span><b>${esc(title)}</b><br>${lines.map(esc).join("<br>")}${total === undefined ? "" : `<br><b>${esc(total)}</b>`}</div>`;
}
