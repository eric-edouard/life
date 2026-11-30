// AskCard (DesignSystem/AskCard.swift): an ask unfolded, alone. Its header is the row's face, title and line,
// larger (a draft's header is its chat's head instead); then why Life asks, what he needs in hand, the plan, and its
// answers: the recommended one wide and cream, the rest and Later small under it. Props: the card as `read_inbox`
// sends it, plus `state`: `ask` (default), `answered`, `skipped` (folded back to its row) or `later`.
// Inputs: context, deadline, draft, edits, head, needs, options, plan, recommended, state, title
// States: state.ask, state.answered, state.skipped, state.later
import { render as draftBlock } from "./DraftBlock.js";
import { dayOf, esc, face, MARK, markOf, tick, whoOf } from "../parts.js";

const money = (n) => `${n.value.toLocaleString("en-GB")} ${esc(n.currency)}`;
const kv = (label, value, cls = "") => `<div class="kv"><span>${esc(label)}</span><b${cls ? ` class="${cls}"` : ""}>${value}</b></div>`;

const needOf = (n) => {
  switch (n.kind) {
    case "amount":
      return `<div class="amt">${money(n)}</div>`;
    case "account":
      return [n.holder && kv("To", esc(n.holder)), n.bank && kv("Bank", esc(n.bank)), kv("Account", esc(n.number), "mono")].filter(Boolean).join("");
    case "text":
      return kv(n.label ?? "Reference", esc(n.text));
    case "event":
      return `<b>${esc(n.title)}</b>${kv("When", esc(new Date(n.start).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })))}${n.place ? kv("Where", esc(n.place)) : ""}`;
    case "link":
      return `<a class="ext" href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.vendor ?? new URL(n.url).host)}${MARK.open}</a>`;
    default:
      return kv(n.kind, esc(n.what ?? n.name ?? n.label ?? ""));
  }
};

const needsOf = (needs = []) =>
  needs.length ? `<div class="box${needs.some((n) => n.kind === "event") ? " ev" : ""}">${[...needs].sort((a, b) => (b.kind === "amount") - (a.kind === "amount")).map(needOf).join("")}</div>` : "";

const planOf = (plan) =>
  plan?.length ? `<div class="sec">After your yes</div>${plan.map((s) => `<div class="stp"><span class="o"></span><span>${esc(s.text)}${s.when ? `<small>${esc(s.when)}</small>` : ""}</span></div>`).join("")}` : "";

const answersOf = (card) => {
  const options = card.options ?? [];
  const best = options.find((o) => o.id === card.recommended) ?? options[0];
  const rest = options.filter((o) => o !== best);
  return `<div class="answers inl">${best ? `<button type="button" class="prim">${esc(best.label)}${best.outgoing && card.draft ? ` ${MARK.up}` : ""}</button>` : ""}<div class="two"><button type="button" class="sec lt">Later</button>${rest.map((o) => `<button type="button" class="sec">${esc(o.label)}</button>`).join("")}</div></div>`;
};

const lineOf = (card, state) => {
  if (state === "answered") {
    return `${tick}Done`;
  }
  if (state === "later") {
    return "Later · tomorrow 9:00 · <button type=\"button\">Undo</button>";
  }
  return [esc(whoOf(card) ?? ""), dayOf(card.deadline)].filter(Boolean).join(" · ");
};

export function render(card) {
  const { state = "ask" } = card;
  const who = whoOf(card);
  if (state === "skipped") {
    return `<div class="fr pvc">${face(who, markOf(card))}<span class="tx"><b>${esc(card.title)}</b><small>${lineOf(card, "ask")}</small></span></div>`;
  }
  const isOpen = state === "ask";
  const hero = `<div class="hero">${face(who, markOf(card))}<div><div class="htitle">${esc(card.title)}</div><div class="hline">${lineOf(card, state)}</div></div></div>`;
  const why = card.context ? `<div class="why">${esc(card.context)}</div>` : "";
  const body = card.draft
    ? draftBlock({ ...card.draft, why: card.context }) + (card.edits?.length ? `<div class="qes">${card.edits.map((e) => `<button type="button" class="qe">${esc(e)}</button>`).join("")}</div>` : "")
    : why + needsOf(card.needs) + planOf(card.plan);
  return `<article class="s-card"><div class="pg expanded ask">${card.draft && isOpen ? "" : hero}${isOpen ? body + answersOf(card) : ""}</div></article>`;
}
