// StepsLine (DesignSystem/StepsLine.swift): one quiet line while Life works, "Thinking…" first, then each step
// as it passes, its verb muted ("Looking at your calendar"). It never says what a read found. Props: `verb`, `what`.
import { uiCopy } from "../ui-copy.js";
import { esc } from "../parts.js";

export function render({ verb, what = "" } = {}) {
  return `<div class="a-line">${verb ? `<span class="spin sm" aria-hidden="true"></span> <span class="v">${esc(verb)}</span> ${esc(what)}` : `<span class="thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span> <span class="v">${uiCopy.thinking}</span>`}</div>`;
}
