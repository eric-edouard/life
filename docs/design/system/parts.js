// The small parts every design component draws with: escaping, a face, the marks, a day in words. Not a component.

/** Text made safe for HTML. */
export const esc = (text) =>
  String(text ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]
  );

const svg = (paths, width = 1.8) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

/** App v4's marks, by name. */
export const MARK = {
  bubble: svg('<path d="M21 12a8 8 0 0 1-11.5 7.2L4 21l1.8-5.5A8 8 0 1 1 21 12Z"/>'),
  cal: svg('<rect x="4" y="5.5" width="16" height="14" rx="2.5"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>'),
  card: svg('<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M3 10h18"/>'),
  check: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>', 2.2),
  doc: svg('<path d="M6 2.5h8l4 4v15H6z"/><path d="M14 2.5v4h4"/>'),
  fold: svg('<path d="m6 9 6 6 6-6"/>', 2),
  full: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  open: svg('<path d="M8 16 16 8M9.5 8H16v6.5"/>'),
  person: svg('<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>'),
  pin: svg('<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.3"/>'),
  speak: svg('<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>'),
  up: svg('<path d="m6 14 6-6 6 6"/><path d="M12 8v10"/>', 2),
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

/** A deadline as the row says it: "today" (in the flag colour), else its weekday. */
export const dayOf = (iso, now = new Date()) => {
  if (!iso) {
    return "";
  }
  const d = new Date(iso);
  return d.toDateString() === now.toDateString()
    ? '<em class="td">today</em>'
    : d.toLocaleDateString("en-GB", { weekday: "short" });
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
