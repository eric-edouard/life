// CardNotification (new: the phone's notification is the system's, CardNotification in Kit only reads it): a card's
// push as the lock screen shows it, its title, who asks and when, the draft whole or the question, then its answers:
// the recommended one first, and Later. Props: the card as `read_pending_owner_requests` sends it.
import { uiCopy } from "../ui-copy.js";
import { dayOf, esc, whoOf } from "../parts.js";

export function render(card) {
  const options = card.options ?? [];
  const main = card.recommended == null
    ? options.find((o) => o.role === "start") ?? options[0]
    : options.find((o) => o.id === card.recommended);
  const eligible = main && !main.takes && !main.signsIn && !main.ends && main.label !== uiCopy.later &&
    !(main.id === "start" && ["new matter", "your move"].includes(card.group)) &&
    (!main.outgoing || (card.draft && !card.confirm?.length));
  const draft = card.draft;
  const words = draft ? [
    `To ${draft.to}${draft.channel ? ` on ${draft.channel}` : ""}`,
    draft.from && `From ${draft.from}`, draft.cc && `Cc ${draft.cc}`,
    draft.subject, draft.text, draft.file && `File ${draft.file.name ?? draft.file}`,
    draft.quoted && `${draft.reaction ?? "Reply"} to ${draft.quoted.sender}: ${draft.quoted.text}`,
    !draft.quoted && draft.reaction, draft.mentions?.map((m) => m.name).join(", "),
  ].filter(Boolean).join("\n") : card.question ?? "";
  const who = [esc(whoOf(card) ?? card.asker), dayOf(card.deadline)].filter(Boolean).join(" · ");
  return `<div class="nbox"><div class="nban" role="button" tabindex="0"><div class="nh"><span class="nai">L</span><span>Life</span>now</div><b>${esc(card.title)}</b>${who ? `<small>${who}</small>` : ""}<p>${esc(words)}</p></div><div class="nacts">${eligible ? `<button type="button">${esc(main.label)}</button>` : ""}<button type="button">${uiCopy.later}</button></div></div>`;
}
