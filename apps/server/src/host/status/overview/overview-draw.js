// What every part of Life's window is drawn with. A word goes in as text, never as markup: what strangers wrote is among
// them (`overview-page.ts`).

const SVG = "http://www.w3.org/2000/svg";

/** @typedef {Record<string, string | number | boolean | null | undefined | ((event: any) => unknown)>} Props */

/** @param {Element} el @param {Props} props @param {(Node | string | null | undefined | false)[]} children */
function filled(el, props, children) {
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === "function") {
      el.addEventListener(name, (event) => {
        value(event);
      });
    } else if (value !== undefined && value !== null && value !== false) {
      el.setAttribute(name, value === true ? "" : String(value));
    }
  }
  for (const child of children) {
    if (child !== null && child !== undefined && child !== false) {
      el.append(child);
    }
  }
  return el;
}

/** An element: a function in `props` listens to the event it is named for. @param {string} tag @param {Props} [props] @param {(Node | string | null | undefined | false)[]} children @returns {HTMLElement} */
export const h = (tag, props = {}, ...children) =>
  /** @type {HTMLElement} */ (
    filled(document.createElement(tag), props, children)
  );

/** @param {string} tag @param {Props} [props] @param {Element[]} children @returns {SVGElement} */
export const svg = (tag, props = {}, ...children) =>
  /** @type {SVGElement} */ (
    filled(document.createElementNS(SVG, tag), props, children)
  );

/** @type {WeakMap<Element, Map<string, { el: HTMLElement, sig: string }>>} */
const drawn = new WeakMap();

/**
 * Draws `items` in `parent`, touching only what changed: his focus, his selection and his scroll stay through a read.
 * @template T
 * @param {HTMLElement} parent @param {T[]} items @param {(item: T) => string} keyOf @param {(item: T) => HTMLElement} make
 * @param {(item: T) => unknown} [seen] what of an item decides whether it is drawn again
 */
export function keyed(parent, items, keyOf, make, seen = (item) => item) {
  /** @type {Map<string, { el: HTMLElement, sig: string }>} */
  const before = drawn.get(parent) ?? new Map();
  /** @type {Map<string, { el: HTMLElement, sig: string }>} */
  const now = new Map();
  for (const [index, item] of items.entries()) {
    const key = keyOf(item);
    const sig = JSON.stringify(seen(item));
    const was = before.get(key);
    const isSame = was?.sig === sig;
    const el = isSame ? was.el : make(item);
    now.set(key, { el, sig });
    if (was && !isSame) {
      const at = focusIn(was.el);
      was.el.replaceWith(el);
      refocus(el, at);
    }
    const next = parent.children.item(index);
    if (next !== el) {
      if (next) {
        next.before(el);
      } else {
        parent.append(el);
      }
    }
  }
  while (parent.children.length > items.length) {
    parent.lastElementChild?.remove();
  }
  drawn.set(parent, now);
}

const FOCUSABLE = "button, [tabindex], input, select, summary";
/** Which of `el`'s controls has the focus; -1 for none. @param {HTMLElement} el */
const focusIn = (el) =>
  [el, ...el.querySelectorAll(FOCUSABLE)].indexOf(
    /** @type {HTMLElement} */ (document.activeElement)
  );
/** @param {HTMLElement} el @param {number} at */
const refocus = (el, at) => {
  if (at >= 0) {
    /** @type {HTMLElement | undefined} */ (
      [el, ...el.querySelectorAll(FOCUSABLE)][at]
    )?.focus({ preventScroll: true });
  }
};

/** Marks in their own colours, and ones drawn in the page's ink. */
const PICTURES = new Set([
  "instagram",
  "line",
  "linkedin",
  "messenger",
  "telegram",
  "whatsapp",
]);
const INK = {
  chatgpt: "/marks/providers/openai.svg",
  claude: "/marks/providers/claude.svg",
  github: "/marks/networks/github.svg",
  gmail: "/marks/networks/gmail.svg",
  imessage: "/marks/networks/imessage.svg",
};
/** The rest, as strokes on a 24 grid. @type {Record<string, string>} */
const STROKES = {
  agents:
    "M10 4c.6 4.6 1.9 5.9 6.5 6.5-4.6.6-5.9 1.9-6.5 6.5-.6-4.6-1.9-5.9-6.5-6.5C8.1 9.9 9.4 8.6 10 4ZM18 14.5c.3 2.2.9 2.8 3 3-2.1.3-2.7.9-3 3-.3-2.1-.9-2.7-3-3 2.1-.2 2.7-.8 3-3Z",
  brain:
    "M12 5.5a3 3 0 0 0-5.8-.8 3.2 3.2 0 0 0-2.5 4.5A3.6 3.6 0 0 0 4 15.2a3.5 3.5 0 0 0 4.7 3.9A2.8 2.8 0 0 0 12 17.5ZM12 5.5a3 3 0 0 1 5.8-.8 3.2 3.2 0 0 1 2.5 4.5 3.6 3.6 0 0 1-.3 6 3.5 3.5 0 0 1-4.7 3.9 2.8 2.8 0 0 1-3.3-1.6M7.5 9.5c.3 1.3 1.2 2 2.5 2M16.5 9.5c-.3 1.3-1.2 2-2.5 2",
  computer:
    "M5.5 5h13A1.5 1.5 0 0 1 20 6.5V16H4V6.5A1.5 1.5 0 0 1 5.5 5ZM2.5 19h19",
  drive:
    "M3.5 13.5 6 6.7A2 2 0 0 1 7.9 5.5h8.2A2 2 0 0 1 18 6.7l2.5 6.8M5.5 13h13a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2ZM16.5 16h.01",
  heart:
    "M12 20s-8-4.8-8-10.5A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 2.5C20 15.2 12 20 12 20Z",
  iphone:
    "M8.5 3h7A1.5 1.5 0 0 1 17 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 19.5v-15A1.5 1.5 0 0 1 8.5 3ZM11 18h2",
  mail: "M5 5.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM3.5 7.5 12 13l8.5-5.5",
  memory:
    "m12 3.5 8.5 4.3L12 12 3.5 7.8ZM3.5 12l8.5 4.3 8.5-4.3M3.5 16.2l8.5 4.3 8.5-4.3",
  notes:
    "M6 3.5h12a1.5 1.5 0 0 1 1.5 1.5v14a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 19V5A1.5 1.5 0 0 1 6 3.5ZM4.5 8h15M8 12h8M8 16h5",
  phone:
    "M7.5 3.5 10 8 8 10a13 13 0 0 0 6 6l2-2 4.5 2.5v2.5a2 2 0 0 1-2.2 2A17 17 0 0 1 3 5.7a2 2 0 0 1 2-2.2Z",
  photos:
    "M5 4h14a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.5 0 0 1 19 20H5a1.5 1.5 0 0 1-1.5-1.5v-13A1.5 1.5 0 0 1 5 4ZM4 17l5-5 4 4 2.5-2.5L20 18M15.5 8.5h.01",
  screen: "M12 6.5a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM12 10v4l2.5 1.5M9.5 3h5",
  waveform: "M4 10v4M8 6.5v11M12 3.5v17M16 7.5v9M20 10v4",
};
/** An icon this page has no drawing for is a plain dot, never a broken picture. */
const UNKNOWN = "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z";
const GLYPHS = {
  back: "M14.5 5.5 8 12l6.5 6.5",
  close: "M6 6l12 12M18 6 6 18",
  deeper: "M9.5 5.5 16 12l-6.5 6.5",
  file: "M13.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5ZM13.5 3v5.5H19M12 12v5.5M9.5 15l2.5 2.5 2.5-2.5",
};

/** @param {string} d @param {number} size @param {boolean} [isFilled] */
const strokes = (d, size, isFilled = false) =>
  svg(
    "svg",
    {
      "aria-hidden": "true",
      class: "glyph",
      fill: isFilled ? "currentColor" : "none",
      height: size,
      stroke: "currentColor",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "stroke-width": 1.8,
      viewBox: "0 0 24 24",
      width: size,
    },
    svg("path", { d })
  );
/** @param {keyof typeof GLYPHS} name @param {number} size */
export const glyph = (name, size) => strokes(GLYPHS[name], size);

/** A node's icon by the name the host gives it. @param {string} name @param {number} size */
export function iconOf(name, size) {
  if (PICTURES.has(name)) {
    return h("img", {
      alt: "",
      class: "picture",
      height: size,
      src: `/marks/networks/${name}.png`,
      width: size,
    });
  }
  const ink = Object.hasOwn(INK, name)
    ? INK[/** @type {keyof typeof INK} */ (name)]
    : undefined;
  if (ink !== undefined) {
    const mark = h("span", { "aria-hidden": "true", class: "ink" });
    mark.style.width = `${size}px`;
    mark.style.height = `${size}px`;
    mark.style.maskImage = `url("${ink}")`;
    return mark;
  }
  return strokes(
    Object.hasOwn(STROKES, name) ? (STROKES[name] ?? UNKNOWN) : UNKNOWN,
    size,
    name === "heart"
  );
}

export const spinner = () =>
  h("span", { "aria-hidden": "true", class: "spin" });

/** @param {string} words @param {() => unknown} press */
export const chip = (words, press) =>
  h("button", { class: "chip", click: press, type: "button" }, words);

/**
 * Unified, borderless computer drawing shared across Overview map, Collect on cards, and panels.
 * - Laptop: open lid (awake), shut lid (asleep/offline/never_seen), two bars (paused), spinner (updating).
 * - Mini with screen (`hasScreen !== false`): display + mini box + LED.
 * - Headless mini (`hasScreen === false`): mini box alone + LED (never a screen or closed lid).
 * - Life's `L` appears only on the primary computer (`isPrimary: true`).
 * @param {{ hasScreen?: boolean, shape: "laptop" | "mini" } | undefined} computer
 * @param {{ isPrimary?: boolean, isSmall?: boolean, state?: "asleep" | "awake" | "never_seen" | "offline" | "paused" | "updating" }} [opts]
 */
export function deviceGlyph(
  computer,
  { isPrimary = false, isSmall = false, state = "awake" } = {}
) {
  const shape = computer?.shape ?? "laptop";
  const isMini = shape === "mini";
  const isHeadless = isMini && computer?.hasScreen === false;
  const isAsleep =
    state === "asleep" || state === "offline" || state === "never_seen";
  const isPaused = state === "paused";
  const isUpdating = state === "updating";
  const kind = isHeadless ? "mini-headless" : isMini ? "mini-screen" : "laptop";
  const cls = [
    "dev",
    `dev-${kind}`,
    isSmall ? "small" : "",
    isPrimary ? "primary" : "",
    isAsleep ? "asleep" : "",
    isPaused ? "paused" : "",
    isUpdating ? "updating" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const overlay = isPaused
    ? h("span", { class: "dev-bars" }, h("i", {}), h("i", {}))
    : isUpdating
      ? h("span", { class: "dev-spin" })
      : isPrimary && !isAsleep
        ? h("span", { class: "dev-l" })
        : null;

  if (isHeadless) {
    return h(
      "span",
      { "aria-hidden": "true", class: cls },
      h("span", { class: "dev-mini" }, h("span", { class: "dev-led" }))
    );
  }
  if (isMini) {
    return h(
      "span",
      { "aria-hidden": "true", class: cls },
      h(
        "span",
        { class: "dev-display" },
        h("span", { class: "dev-glass" }, overlay)
      ),
      h("span", { class: "dev-stand" }),
      h("span", { class: "dev-mini" }, h("span", { class: "dev-led" }))
    );
  }
  return h(
    "span",
    { "aria-hidden": "true", class: cls },
    h("span", { class: "dev-lid" }, h("span", { class: "dev-glass" }, overlay)),
    h("span", { class: "dev-base" })
  );
}

/** Copies `text`, and says so for a moment. @param {() => string} text */
export function copyChip(text) {
  const button = chip("Copy", async () => {
    try {
      await navigator.clipboard.writeText(text());
      if (!button.isConnected) {
        return;
      }
      button.textContent = "Copied";
    } catch {
      if (!button.isConnected) {
        return;
      }
      button.textContent = "Couldn’t copy";
    }
    setTimeout(() => {
      if (button.isConnected) {
        button.textContent = "Copy";
      }
    }, 1600);
  });
  return button;
}

/** @param {string} label @param {() => unknown} press */
export const closeButton = (label, press) =>
  h(
    "button",
    { "aria-label": label, class: "close", click: press, type: "button" },
    glyph("close", 14)
  );

/** @type {Map<string, number>} */
const uiFailureAttempts = new Map();
/** @type {string | undefined} */
let lastUiSurface;
/** @type {number | undefined} */
let diagnosticsSince;

/** @param {number | null | undefined} start */
export function followDiagnostics(start) {
  if (start === diagnosticsSince) return;
  diagnosticsSince = start ?? undefined;
  uiFailureAttempts.clear();
  lastUiSurface = undefined;
}

/**
 * Best-effort post-setup UI failure/retry telemetry (`POST /ui-failure` -> PostHog EU under Share error reports).
 * Never throws or blocks UI; caps attempts at 20 per surface until `clearUiFailure`.
 * @param {string} surface
 * @param {"shown" | "retry"} action
 */
export function reportUiFailure(surface, action) {
  if (diagnosticsSince === undefined) return;
  const key = sessionStorage.getItem("key") ?? "";
  if (key === "") {
    return;
  }
  const prevSurface =
    lastUiSurface !== undefined &&
    lastUiSurface !== "" &&
    lastUiSurface !== surface
      ? lastUiSurface
      : undefined;
  lastUiSurface = surface;
  const current = uiFailureAttempts.get(surface) ?? 0;
  const attempt =
    action === "retry" ? Math.min(20, current + 1) : Math.max(1, current);
  if (action === "retry") {
    uiFailureAttempts.set(surface, attempt);
  }
  void fetch("/ui-failure", {
    body: JSON.stringify({
      action,
      attempt,
      event: "ui_failure",
      at: diagnosticsSince,
      ...(prevSurface !== undefined ? { prevSurface } : {}),
      surface,
    }),
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    method: "POST",
  }).catch(() => undefined);
}

/** @param {string} surface */
export function clearUiFailure(surface) {
  uiFailureAttempts.delete(surface);
}

/**
 * First-run closing notice handed off from Mac setup (`?end=connected` or `?end=pairLater`).
 * Never claims "You’re connected" while any node is broken/unchecked or Life hasn't reported readiness yet.
 * @param {"connected" | "pairLater"} kind
 * @param {import("../../../wire/overview").Overview | undefined} current
 * @returns {{ detail: string, showLife: true, title: string }}
 */
export function endNoticeFor(kind, current) {
  if (kind === "pairLater") {
    return {
      detail: "You can pair your phone anytime.",
      showLife: true,
      title: "Life is running",
    };
  }
  if (!current) {
    return {
      detail:
        "Life is running on this computer. Checking that everything is ready…",
      showLife: true,
      title: "Checking Life…",
    };
  }
  const nodes = [current.computer, ...current.sources, ...current.life];
  const hasBroken =
    current.needsHim !== null || nodes.some((n) => n.health === "broken");
  const hasUnchecked = nodes.some((n) => n.health === "unknown");
  if (hasBroken) {
    return {
      detail: `${current.headline}. ${current.detail}`,
      showLife: true,
      title: "Connected — a few things still need you",
    };
  }
  if (hasUnchecked) {
    return {
      detail: current.detail,
      showLife: true,
      title: "Connected — still checking",
    };
  }
  return {
    detail: "Life is running on this computer. Go on with your phone.",
    showLife: true,
    title: "You’re connected",
  };
}

export default null;
