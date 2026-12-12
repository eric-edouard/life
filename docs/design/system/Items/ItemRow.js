// ItemRow (Items/ItemRow.swift): one ask of his thread, folded as a row (its face, title and line), unfolded with its
// card under it. Props: a thread item as `read_life_conversation` sends it (`{ref, state, later, card}`, `state` one of
// ITEM_STATES, or the phone's own `queued`), plus `isOpen`, and `progress` (0 to 1) while under way. A page that has its
// own way of drawing a face or a line passes them instead: `mark` (the face's HTML), `title`, `line`, and `attrs` for its
// own hooks on the row.
import { uiCopy } from "../ui-copy.js";
import { render as askCard } from "../DesignSystem/AskCard.js";
import { dayOf, esc, face, MARK, markOf, pie, tick, whoOf } from "../parts.js";

const FOLD = MARK.fold.replace("<svg", '<svg class="fold" width="18" height="18"');

const lineOf = ({ at, card, later, progress, state, estimate }) => {
  const who = whoOf(card);
  switch (state) {
    case "later":
      return `${uiCopy.later}${later ? ` · ${dayOf(later, undefined, true)}` : ""}`;
    case "under_way":
      return `${pie(progress)}${esc(estimate ?? uiCopy.underWay)}`;
    case "waiting_on_someone":
      return [who ? `Waiting on ${esc(who)}` : "Waiting for a reply", dayOf(at)].filter(Boolean).join(" · ");
    case "settled":
      return tick + (card?.sent ? (card?.draft?.to ? `Sent to ${esc(card.draft.to)}` : "Sent") : "Done") + (card?.undo ? ' · <button type="button" class="undo">Undo</button>' : "");
    case "outdated":
      return esc(card?.withdrawn?.why ?? "Out of date");
    case "queued":
      return `<span class="queued-clock">${MARK.clock}</span> ${uiCopy.queued}`;
    default:
      return [esc(who ?? ""), dayOf(card?.deadline)].filter(Boolean).join(" · ");
  }
};

export function render(item) {
  const { attrs, card, isOpen = false, line, mark, state, title } = item;
  // A composed prototype row supplies its own body and handles its own tap.
  const own = mark !== undefined || line !== undefined;
  const canFold = own || (card && (state === "needs_you" || state === "under_way"));
  const open = Boolean(canFold && isOpen);
  const task = card?.group === "your move" || card?.options?.some((o) => o.looks) || card?.needs?.some((n) => ["amount", "account", "qr"].includes(n.kind));
  const later = !own && !open && state === "needs_you" && task && item.isCurrent !== false;
  const tag = canFold ? "button" : "div";
  const control = canFold ? ` type="button" aria-expanded="${open}"` : "";
  const row = `<${tag}${control} class="a-dec${state === "outdated" ? " outdated" : ""}"${attrs ? ` ${attrs}` : ""}>${own ? mark : face(whoOf(card), markOf(card))}<span><b>${esc(title ?? card?.title)}</b><small>${own ? line : lineOf(item)}</small></span>${canFold && !later ? FOLD : ""}</${tag}>`;
  if (later) return `<div class="task-row">${row}<button type="button" class="lt">${uiCopy.later}</button></div>`;
  if (!open || own) return row;
  const body = state === "needs_you" ? askCard({ ...card, embedded: true }) : esc(card.question);
  return `${row}<div class="a-unf">${body}</div>`;
}
