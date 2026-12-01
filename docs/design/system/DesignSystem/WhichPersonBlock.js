// WhichPersonBlock (DesignSystem/WhichPersonBlock.swift): people he may mean, faces first; a tap names one. Props: the
// `which_person` block (`people`, each `name` and `line`, or its own `face` as App v4 draws it, and `attrs` for the page's
// own hooks on the button).
import { esc, face } from "../parts.js";

export function render({ people, picked }) {
  return `<div class="a-jfaces">${people.map((p) => `<button type="button"${picked == null ? "" : ` disabled aria-pressed="${picked === (p.ref ?? p.name)}"`}${p.attrs ? ` ${p.attrs}` : ""}>${p.face === undefined ? face(p.name) : `<span class="disc">${p.face}</span>`}<b>${esc(p.name)}</b><small>${esc(p.line)}</small></button>`).join("")}</div>`;
}
