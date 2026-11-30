// CardNotification (new: the phone's notification is the system's, CardNotification in Kit only reads it): a card's
// push as the lock screen shows it, its title, who asks and when, the draft whole or the question, then its answers:
// the recommended one first, and Later. Props: the card as `read_inbox` sends it.
import { esc, whoOf } from "../parts.js";

export function render(card) {
  const best = card.options?.find((o) => o.id === card.recommended) ?? card.options?.[0];
  const words = card.draft?.text ?? card.question ?? "";
  const who = whoOf(card);
  return `<div class="nbox"><div class="nban" role="button" tabindex="0"><div class="nh"><span class="nai">L</span><span>Life</span>now</div><b>${esc(card.title)}</b>${who ? `<small>${esc(who)}</small>` : ""}<p>${esc(words)}</p></div><div class="nacts">${best ? `<button type="button">${esc(best.label)}</button>` : ""}<button type="button">Later</button></div></div>`;
}
