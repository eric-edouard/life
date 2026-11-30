// QuestionBlock (DesignSystem/QuestionBlock.swift): Life's question's likely answers on one line, each sent as his
// words on a tap; the recommended one cream, on the right. Props: the `question` block (`answers`, `recommended`).
// Inputs: answers, recommended
import { esc } from "../parts.js";

export function render({ answers, recommended }) {
  const order = [...answers.filter((a) => a !== recommended), ...answers.filter((a) => a === recommended)];
  return `<div class="answers xyn">${order.map((a) => `<button type="button"${a === recommended ? ' class="rec"' : ""}>${esc(a)}</button>`).join("")}</div>`;
}
