// WhichPersonBlock (DesignSystem/WhichPersonBlock.swift): people he may mean, faces first; a tap names one. Props: the
// `which_person` block (`people`, each `name` and `line`).
// Inputs: people
import { esc, face } from "../parts.js";

export function render({ people }) {
  return `<div class="a-jfaces">${people.map((p) => `<button type="button">${face(p.name)}<b>${esc(p.name)}</b><small>${esc(p.line)}</small></button>`).join("")}</div>`;
}
