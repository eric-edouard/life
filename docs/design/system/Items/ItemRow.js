// ItemRow (Items/ItemRow.swift): one ask of his thread, folded as a row (its face, title and line), unfolded with its
// card under it. Props: a thread item as `read_thread` sends it (`{ref, state, later, card}`, `state` one of
// ITEM_STATES, or the phone's own `queued`), plus `isOpen`, and `progress` (0 to 1) while under way. A page that has its
// own way of drawing a face or a line passes them instead: `mark` (the face's HTML), `title`, `line`, and `attrs` for its
// own hooks on the row.
// Inputs: attrs, card, closed, isOpen, later, line, mark, progress, ref, state, title
// States: state.needs_you, state.later, state.waiting_on_someone, state.settled, state.outdated, state.queued, state.under_way
import { render as askCard } from "../DesignSystem/AskCard.js";
import { dayOf, esc, face, MARK, markOf, pie, tick, whoOf } from "../parts.js";

const FOLD = MARK.fold.replace("<svg", '<svg class="fold" width="18" height="18"');

const lineOf = ({ card, closed, later, progress, state }) => {
  const who = whoOf(card);
  switch (state) {
    case "later":
      return `Later${later ? ` · ${esc(new Date(later).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" }))}` : ""} · <span class="undo">Undo</span>`;
    case "under_way":
      return `${pie(progress)}Under way`;
    case "waiting_on_someone":
      return [who ? `Waiting on ${esc(who)}` : "Waiting for a reply", dayOf(card?.at)].filter(Boolean).join(" · ");
    case "settled":
      return tick + (card?.draft ? `Sent to ${esc(card.draft.to)}` : "Done");
    case "outdated":
      return esc(closed?.withdrawn?.why ?? "Out of date");
    case "queued":
      return "Goes when you’re back";
    default:
      return [esc(who ?? ""), dayOf(card?.deadline)].filter(Boolean).join(" · ");
  }
};

const ASK_STATE = { later: "later", settled: "answered" };

export function render(item) {
  const { attrs, card, isOpen = false, line, mark, state, title } = item;
  // A page's own row (`mark` or `line` given) draws only the row: the page keeps its card's body.
  const own = mark !== undefined || line !== undefined;
  const row = `<button type="button" class="a-dec${state === "outdated" ? " outdated" : ""}"${attrs ? ` ${attrs}` : ""} aria-expanded="${isOpen}">${own ? mark : face(whoOf(card), markOf(card))}<span><b>${esc(own ? title : (card?.title ?? item.ref))}</b><small>${own ? line : lineOf(item)}</small></span>${FOLD}</button>`;
  return isOpen && card && !own
    ? `${row}<div class="a-unf">${askCard({ ...card, state: ASK_STATE[state] ?? "ask" })}</div>`
    : row;
}
