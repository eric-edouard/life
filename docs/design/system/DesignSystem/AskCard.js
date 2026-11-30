// AskCard (DesignSystem/AskCard.swift): an ask unfolded, alone. Its header is the row's face, title and line,
// larger (a draft's header is its chat's head instead); then why Life asks, what he needs in hand, the plan, and its
// answers: the recommended one wide and cream, the rest and Later small under it. Props: the card as `read_inbox`
// sends it, plus `state`: `ask` (default), `answered`, `skipped` (folded back to its row) or `later`; or, for a page that
// composes a card itself, its `mark`, `title`, `line`, `body`, `answers` and `attrs` (see `pageOf`).
import { uiCopy } from "../ui-copy.js";
import { render as draftBlock } from "./DraftBlock.js";
import { dayOf, esc, face, MARK, markOf, tick, whoOf } from "../parts.js";

const money = (n) => `${n.value.toLocaleString("en-GB")} ${esc(n.currency)}`;
const kv = (label, value, cls = "") => `<div class="kv"><span>${esc(label)}</span><b${cls ? ` class="${cls}"` : ""}>${value}</b></div>`;

const linkOf = (url, label) =>
  /^https?:\/\//i.test(url ?? "") ? `<a class="ext" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)}${MARK.open}</a>` : esc(label);

const remind = (minutes) => {
  if (!minutes) return "at the start";
  if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? "" : "s"} before`;
  return minutes % 60 === 0 ? `${minutes / 60} h before` : `${minutes} min before`;
};

const needOf = (n) => {
  switch (n.kind) {
    case "amount":
      return `<div class="amt">${money(n)}</div>`;
    case "account":
      return [n.holder && kv("To", esc(n.holder)), n.bank && kv("Bank", esc(n.bank)), kv(n.scheme === "iban" ? "IBAN" : "Account", esc(n.number), "mono"), n.bic && kv("BIC", esc(n.bic), "mono")].filter(Boolean).join("");
    case "text":
      return kv(n.label ?? "Reference", esc(n.text));
    case "event":
      return `<b>${esc(n.title)}</b>${kv("When", esc(new Date(n.start).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })))}${n.place ? kv("Where", esc(n.place)) : ""}${n.reminders?.length ? kv("Reminders", esc(n.reminders.map(remind).join(", "))) : ""}`;
    case "link":
      return linkOf(n.url, n.vendor ?? URL.parse(n.url)?.host ?? n.line ?? "");
    case "access":
      return `<ol>${n.steps.map((s) => `<li>${s.status === "done" ? tick : ""}${esc(s.text)}${s.status && !["done", "missing"].includes(s.status) ? " · " + esc(s.status) : ""}</li>`).join("")}</ol>`;
    case "app":
      return linkOf(n.url, n.name);
    case "apify":
      return esc(n.line ?? `${n.what} · ${n.actor} · about $${n.estimateUsd}, at most $${n.maxUsd} · ${JSON.stringify(n.input)}`);
    case "place":
      return [esc(n.name), esc(n.address), ...[[n.appleMapsUrl, "Apple Maps"], [n.googleMapsUrl, "Google Maps"], [n.boltUrl, "Bolt"]].filter(([url]) => url).map(([url, label]) => linkOf(url, label))].filter(Boolean).join(" · ");
    case "qr":
      return esc(n.line ?? `QR code from ${n.source}`);
    default:
      return esc(n.line);
  }
};

const needsOf = (needs = []) =>
  needs.length ? `<div class="box${needs.some((n) => n.kind === "event") ? " ev" : ""}">${[...needs].sort((a, b) => (b.kind === "amount") - (a.kind === "amount")).map(needOf).join("")}</div>` : "";

const planOf = (plan) =>
  plan?.length ? `<div class="sec">After your yes</div>${plan.map((s) => `<div class="stp"><span class="o"></span><span>${esc(s.text)}${s.when ? `<small>${esc(s.when)}</small>` : ""}</span></div>`).join("")}` : "";

const answersOf = (card) => {
  const options = card.options ?? [];
  const best = options.find((o) => o.id === (card.recommended ?? (options.length > 1 ? options[0].id : undefined)));
  const button = (o, cls) => {
    const busy = card.busy === o.id;
    const disabled = card.busy != null || (o.takes && !card.input);
    return `<button type="button" class="${cls}"${disabled ? " disabled" : ""}${busy ? ' aria-busy="true"' : ""}>${busy ? '<span class="spin sm"></span> ' : ""}${esc(card.failed === o.id ? "Not sent" : o.label)}${o.outgoing && card.draft ? ` ${MARK.up}` : ""}</button>`;
  };
  const rest = options.filter((o) => o !== best && o.label !== uiCopy.later && o.icon !== "later" && o.id !== "not-now");
  return `<div class="answers inl">${best ? button(best, "prim") : ""}<div class="two">${best?.label === uiCopy.later ? "" : `<button type="button" class="sec lt">${uiCopy.later}</button>`}${rest.map((o) => button(o, "sec")).join("")}${card.embedded ? `<button type="button" class="sec">${uiCopy.tell}</button>` : ""}</div></div>`;
};

const lineOf = (card, state) => {
  if (state === "answered") {
    return `${tick}Done`;
  }
  if (state === "later") {
    return `${uiCopy.later}${card.later ? ` · ${dayOf(card.later, undefined, true)}` : ""} · <button type="button">Undo</button>`;
  }
  return [esc(whoOf(card) ?? ""), dayOf(card.deadline)].filter(Boolean).join(" · ");
};

/**
 * A card a page composes itself: its face (`mark`, HTML), `title` (none for a draft, whose header is its chat's), `line`
 * (HTML), the `body` it alone knows, its `answers` (HTML) and the page's own `attrs` on the card. `inner` draws only what
 * goes inside the page's `.pg`, which it already has.
 */
const pageOf = ({ answers = "", attrs, body = "", inner = false, line, mark, title }) => {
  const hero =
    title === undefined
      ? ""
      : `<div class="hero">${mark ?? ""}<div><div class="htitle">${esc(title)}</div><div class="hline">${line ?? ""}</div></div></div>`;
  const inside = `${hero}${body}${answers}`;
  return inner
    ? inside
    : `<article class="s-card"><div class="pg expanded ask"${attrs ? ` ${attrs}` : ""}>${inside}</div></article>`;
};

export function render(card) {
  // A page's own card always gives its `body` (the kind-specific part only it knows); a card read from Life has none.
  if (card.body !== undefined) {
    return pageOf(card);
  }
  const { state = "ask" } = card;
  const who = whoOf(card);
  if (state === "skipped") {
    return `<div class="fr pvc">${face(who, markOf(card))}<span class="tx"><b>${esc(card.title)}</b><small>${lineOf(card, "ask")}</small></span></div>`;
  }
  const isOpen = state === "ask";
  const hero = `<div class="hero">${face(who, markOf(card))}<div><div class="htitle">${esc(card.title)}</div><div class="hline">${lineOf(card, state)}</div></div></div>`;
  const why = card.context ? `<div class="why">${esc(card.context)}</div>` : "";
  const body = card.draft
    ? draftBlock({ ...card.draft, openUrl: card.networkIdentity?.openUrl, why: card.context }) + (card.edits?.length ? `<div class="qes">${card.edits.map((e) => `<button type="button" class="qe">${esc(e)}</button>`).join("")}</div>` : "")
    : why;
  const details = needsOf(card.needs) + planOf(card.plan) + (card.amounts ? `<div class="foot">${esc(card.amounts)}</div>` : "");
  return `<article class="s-card"><div class="pg expanded ask">${card.embedded || (card.draft && isOpen) ? "" : hero}${isOpen ? body + details + answersOf(card) : ""}</div></article>`;
}
