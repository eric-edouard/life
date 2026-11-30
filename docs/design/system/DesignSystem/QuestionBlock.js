// QuestionBlock (DesignSystem/QuestionBlock.swift): Life's question's likely answers, each sent as his words on a tap.
// A `which`, `offer` or `confirm` question is one row whose recommended answer is cream and last; a `value` question its
// short pills; an `options` question a card per option with its line, Life's pick marked; a `person` question faces
// first, one tap naming who (WhichPersonBlock). An answer that starts work carries a small lit mark.
// Props: the `question` block (`kind`, `answers` as strings or `{text, rec?, work?, sub?, best?, face?}`, `recommended`).
// Inputs: answers, attrs, kind, recommended
import { esc } from "../parts.js";
import { render as whichPersonBlock } from "./WhichPersonBlock.js";

/** `mv(x)`: an answer that starts work carries a small lit mark. */
const mark = (a) => (a.work ? '<span class="xmv" aria-hidden="true"></span>' : "");

const answerOf = (a) => (typeof a === "string" ? { text: a } : a);

const optionOf = (a, attrs) =>
  `<button type="button"${attrs}><span class="xrd"></span><span><b>${mark(a)}${esc(a.text)}${a.best ? '<span class="xbest">Life’s pick</span>' : ""}</b><small>${esc(a.sub ?? "")}</small></span></button>`;

export function render({ answers = [], attrs = "", kind = "confirm", recommended }) {
  const list = answers
    .map(answerOf)
    .map((a) => (a.text === recommended ? { ...a, rec: true } : a));
  if (!list.length) {
    return "";
  }
  if (kind === "person") {
    return whichPersonBlock({
      people: list.map((a, i) => ({
        attrs: `${attrs} data-i="${i}"`,
        face: a.face,
        line: a.sub,
        name: a.text,
      })),
    });
  }
  if (kind === "value") {
    return `<div class="answers xsgm">${list.map((a, i) => `<button type="button"${attrs} data-i="${i}">${esc(a.text)}</button>`).join("")}</div>`;
  }
  if (kind === "options") {
    return `<div class="answers xopts">${list.map((a, i) => optionOf(a, `${attrs} data-i="${i}"`)).join("")}</div>`;
  }
  // The recommended answer last: the others in the order Life gave them.
  const order = [...list.filter((a) => !a.rec), ...list.filter((a) => a.rec)];
  return `<div class="answers xyn">${order.map((a) => `<button type="button"${attrs} data-i="${list.indexOf(a)}"${a.rec ? ' class="rec"' : ""}>${mark(a)}${esc(a.text)}</button>`).join("")}</div>`;
}
