// SentLine (DesignSystem/SentLine.swift): a sent message's line under its row: "Sent to Lena · Undo until Fri";
// asked to undo, what the other side will see and the choice; then Undoing…, then Deleted. Props: `to`, `phase`
// (`sent`, `final` with no Undo, `confirming`, `undoing`, `undone`), `until`, `line`, what confirming says, `showRow`
// (false when the page already drew the row above) and `hooks` (`{keep, delete}`, the page's own attributes on the choice).
// Inputs: hooks, line, phase, showRow, to, until
// States: phase.sent, phase.final, phase.confirming, phase.undoing, phase.undone
import { esc, tick } from "../parts.js";

export function render({
  hooks = {},
  line,
  phase = "sent",
  showRow = true,
  to,
  until,
}) {
  const sent = `${tick}${to ? `Sent to ${esc(to)}` : "Sent"}`;
  const small = {
    confirming: sent,
    final: sent,
    sent: `${sent} · <button type="button">${until ? `Undo until ${esc(until)}` : "Undo"}</button>`,
    undoing: '<span class="spin sm"></span> Undoing…',
    undone: "Deleted for both of you",
  }[phase];
  const row = showRow
    ? `<div class="fr settled"><span class="tx"><small>${small}</small></span></div>`
    : "";
  return phase === "confirming"
    ? `${row}<div class="ucf"><div>${esc(line ?? `${to ?? "They"} will see “This message was deleted”, and may already have read it.`)}</div><div class="xyn"><button type="button"${hooks.keep ? ` ${hooks.keep}` : ""}>Keep it</button><button type="button" class="rec"${hooks.delete ? ` ${hooks.delete}` : ""}>Delete for both</button></div></div>`
    : row;
}
