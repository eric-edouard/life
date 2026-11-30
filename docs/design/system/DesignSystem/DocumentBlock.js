// DocumentBlock (DesignSystem/DocumentBlock.swift): a paper as it was sent, its key lines as written. Props: the `document`
// block (`kind`, `title`, `lines`, `total`, `from`).
// Inputs: kind, title, lines, total, from
import { esc } from "../parts.js";

export function render({ kind, lines, title, total }) {
  return `<div class="xrc"><span class="xsrc">${esc(kind.charAt(0).toUpperCase() + kind.slice(1))}</span><b>${esc(title)}</b><br>${lines.map(esc).join("<br>")}${total === undefined ? "" : `<br><b>${esc(total)}</b>`}</div>`;
}
