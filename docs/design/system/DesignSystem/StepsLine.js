// StepsLine (DesignSystem/StepsLine.swift): one quiet line while Life works, "Thinking…" first, then each step
// as it passes, its verb muted ("Looking at your calendar"). It never says what a read found. Props: `verb`, `what`.
// Inputs: verb, what
import { esc } from "../parts.js";

export function render({ verb, what = "" } = {}) {
  return `<div class="a-line">${verb ? `<span class="v">${esc(verb)}</span> ${esc(what)}` : '<span class="v">Thinking…</span>'}</div>`;
}
