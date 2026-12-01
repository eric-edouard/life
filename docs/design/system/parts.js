// The small parts every design component draws with: escaping, a face, the marks, a day in words. Not a component.

/** Text made safe for HTML. */
export const esc = (text) =>
  String(text ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]
  );

const svg = (path, weight = 1.8, turn = false) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"${turn ? ' transform="rotate(180 12 12)"' : ""}/></svg>`;

/** App v4’s marks. Swift draws these paths in Glyph; the HTML fold starts closed. */
export const MARK = {
  bubble: svg("M4 5.5h16v10H9l-5 4z"),
  cal: svg("M6.5 5.5h11a2.5 2.5 0 0 1 2.5 2.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17V8a2.5 2.5 0 0 1 2.5-2.5ZM4 10h16M8.5 3.5v4M15.5 3.5v4"),
  card: svg("M5.5 5.5h13A2.5 2.5 0 0 1 21 8v8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16V8a2.5 2.5 0 0 1 2.5-2.5ZM3 10h18M7 15h4"),
  check: svg("m5 12.5 4.5 4.5L19 7.5", 2.2),
  clock: svg("M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2"),
  doc: svg("M7 3h7l5 5v13H7zM14 3v5h5"),
  fold: svg("m6 15 6-6 6 6", 2, true),
  paintbrush: svg("M9 14 18 4c2-2 5 0 3 2L11 16M11 16c0 4-4 5-8 5 2-1 2-2 2-4 0-3 2-4 4-3Z"),
  full: svg("M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"),
  open: svg("M8 16 16 8M9.5 8H16v6.5"),
  person: svg("M15.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM5 20a7 7 0 0 1 14 0"),
  pin: svg("M12 21C12 21 5.5 15 5.5 10a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11ZM14.3 10a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0Z"),
  speak: svg("M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"),
  up: svg("m6 14 6-6 6 6M12 8v10", 2),
};

/** A face: a name's first letter, or a mark when there is no one to show. */
export const face = (name, mark = "doc") =>
  `<span class="disc">${name ? esc(name.trim().charAt(0).toUpperCase()) : MARK[mark]}</span>`;

/** Work under way: a still ring filled to how far it is, never a spinner. */
export const pie = (progress = 0) => {
  const c = 37.7;
  return `<svg class="pie" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-opacity=".28" stroke-width="2.2"/><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-dasharray="${(c * progress).toFixed(1)} ${c}" transform="rotate(-90 8 8)" stroke-linecap="round"/></svg>`;
};

export const tick = `<span class="okt">${MARK.check}</span>`;

/** DeadlineWords.day on the phone: compare local calendar dates, even across a daylight-saving change. */
export const dayOf = (iso, now = new Date(), withTime = false) => {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const day = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = (day(date) - day(now)) / 86400000;
  const words = days === 0 ? (date > now && date.getHours() >= 17 ? "tonight" : "today")
    : days === 1 ? "tomorrow"
    : date.toLocaleDateString("en-GB", days > 1 && days < 7 ? { weekday: "short" } : { day: "numeric", month: "short" });
  if (withTime) return `${words} ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
  return days === 0 ? `<em class="td">${words}</em>` : words;
};

/** Who a card is with: its head's name, else its draft's recipient. */
export const whoOf = (card) => card?.head?.name ?? card?.draft?.to ?? null;

/** A card's mark when no one is shown, by what it holds. */
export const markOf = (card) => {
  const kinds = (card?.needs ?? []).map((n) => n.kind);
  if (card?.draft) {
    return "bubble";
  }
  if (kinds.includes("amount") || kinds.includes("account")) {
    return "card";
  }
  if (kinds.includes("event")) {
    return "cal";
  }
  if (kinds.includes("link")) {
    return "pin";
  }
  return "doc";
};
