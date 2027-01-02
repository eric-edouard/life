import { chip, closeButton, glyph, h, spinner } from "./overview-draw.js";

// Today on this PC's screen, one level under "Remember the screen": each window a mark on his day, a time to forget, and
// the apps Life reads. The Mac's twin is `ScreenTodayView.swift`; `overview.js` holds the state and runs what he presses.

/** @typedef {import("../../../wire/overview").OverviewControl} OverviewControl */
/** @typedef {{ apps: { app: string, excludedAs: string | null, name: string }[], count: number, from: string, marks: { app: string, appName: string, at: string, title: string }[] }} ScreenToday */
/** @typedef {"quarter" | "hour" | "today"} Span */
/** `start`: where what he forgets begins, fixed at his choice. `unsure`: nothing said whether they are gone. @typedef {{ forgetting: "idle" | "running" | "unsure" | "done", isAway: boolean, isLong?: boolean, problem?: string, readAt: number, saving?: string, span?: Span, start?: number, today?: ScreenToday }} ScreenState */

/** The one control with a level under it. */
export const SCREEN_CONTROL = "screen-words";
const MIN = 60_000;
/** @type {{ is: Span, ms: number, none: string, words: string }[]} */
const SPANS = [
  {
    is: "quarter",
    ms: 15 * MIN,
    none: "Life read nothing in the last 15 minutes.",
    words: "Last 15 min",
  },
  {
    is: "hour",
    ms: 60 * MIN,
    none: "Life read nothing in the last hour.",
    words: "Last hour",
  },
  {
    is: "today",
    ms: Number.POSITIVE_INFINITY,
    none: "Life read nothing today.",
    words: "Today",
  },
];
/** Titles listed before "Show all": enough to recognise what goes, with the button still in view. */
const SHOWN = 6;
/** One mark's room: windows closer than that share one. */
const PLACES = 56;

const at = (/** @type {string} */ iso) => Date.parse(iso);
const windows = (/** @type {number} */ n) =>
  n === 1 ? "1 window" : `${n.toLocaleString("en-US")} windows`;
const clock = (/** @type {number} */ ms) =>
  new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Where a span starts: never before today, whose windows are the only ones he is shown. @param {ScreenToday} today @param {Span} span @param {number} now */
export const startOf = (today, span, now) =>
  Math.max(
    at(today.from),
    now - (SPANS.find((s) => s.is === span)?.ms ?? Number.POSITIVE_INFINITY)
  );
/** What would go. @param {ScreenState} state */
const chosenOf = ({ start, today }) =>
  today && start !== undefined
    ? today.marks.filter((m) => at(m.at) >= start)
    : [];

/** @param {string} name @param {string} size */
const letter = (name, size) =>
  h(
    "span",
    { "aria-hidden": "true", class: `letter ${size}` },
    name.slice(0, 1).toUpperCase()
  );

/** His day so far, from a little before the first window and never less than an hour. @param {ScreenState} state @param {ScreenToday} today @param {boolean} isQuiet */
function strip({ forgetting, readAt, start }, today, isQuiet) {
  const times = today.marks.map((m) => at(m.at));
  const from = Math.max(
    at(today.from),
    Math.min(readAt - 60 * MIN, ...times.map((t) => t - 15 * MIN))
  );
  const place = (/** @type {number} */ t) =>
    Math.min(1, Math.max(0, (t - from) / Math.max(readAt - from, MIN)));
  const cut = forgetting === "done" ? undefined : start;
  // Newest first: the oldest window of a place has the last word, so a place shrinks only when all of it goes.
  /** @type {Map<number, boolean>} */
  const places = new Map();
  for (const t of times) {
    places.set(Math.floor(place(t) * PLACES), cut !== undefined && t >= cut);
  }
  /** @param {HTMLElement} el @param {number} share */
  const put = (el, share) => {
    el.style.left = `${share * 100}%`;
    return el;
  };
  const hour = new Date(from);
  hour.setMinutes(60, 0, 0);
  const hours = [];
  for (let t = hour.getTime(); t < readAt; t += 60 * MIN) {
    if (place(t) > 0.04 && place(t) < 0.86) {
      hours.push(t);
    }
  }
  const step = Math.max(1, Math.ceil(hours.length / 3));
  return h(
    "div",
    {
      "aria-label":
        times.length === 0
          ? "Nothing read yet today"
          : `${windows(times.length)} today, from ${clock(from)} to now`,
      class: isQuiet ? "day quiet" : "day",
      role: "img",
    },
    h("span", { class: "base" }),
    cut !== undefined && put(h("span", { class: "band" }), place(cut)),
    ...[...places].map(([spot, isGoing]) =>
      put(h("i", { class: isGoing ? "seen going" : "seen" }), spot / PLACES)
    ),
    ...hours
      .filter((_, i) => i % step === 0)
      .map((t) =>
        put(
          h(
            "time",
            {},
            new Date(t).toLocaleTimeString([], { hour: "numeric" })
          ),
          place(t)
        )
      ),
    h("time", { class: "now" }, "Now")
  );
}

/** @param {ScreenState} state @param {{ computerName: string, forget: () => void, showAll: () => void }} given */
function chosenPart(state, { computerName, forget, showAll }) {
  const { forgetting, isLong, span } = state;
  if (span === undefined) {
    return [];
  }
  if (forgetting === "done") {
    return [h("p", { class: "gone-now", role: "status" }, "✓ Forgotten")];
  }
  const going = chosenOf(state);
  if (going.length === 0) {
    return [
      h(
        "p",
        { class: "status", role: "status" },
        SPANS.find((s) => s.is === span)?.none
      ),
    ];
  }
  const isRunning = forgetting === "running";
  return [
    h(
      "ul",
      { class: "going" },
      ...going
        .slice(0, isLong === true ? undefined : SHOWN)
        .map((m) =>
          h(
            "li",
            {},
            letter(m.appName, "tiny"),
            h("span", {}, m.title || m.appName),
            h("time", {}, clock(at(m.at)))
          )
        )
    ),
    isLong !== true &&
      going.length > SHOWN &&
      chip(`Show all ${going.length}`, showAll),
    forgetting === "unsure" &&
      h(
        "p",
        { class: "status bad", role: "alert" },
        `${computerName === "your PC" ? "Your PC" : computerName === "your computer" ? "Your computer" : computerName} didn’t answer, so Life can’t tell if they’re gone. Trying again is safe.`
      ),
    h(
      "button",
      {
        class: "cream wide",
        click: forget,
        disabled: isRunning,
        type: "button",
      },
      isRunning && spinner(),
      isRunning
        ? " Forgetting…"
        : forgetting === "unsure"
          ? "Try again"
          : `Forget ${windows(going.length)}`
    ),
    h("p", { class: "note" }, "You can’t undo this."),
  ];
}

/** @param {ScreenState} state @param {ScreenToday} today @param {{ other: () => void, toggle: (app: ScreenToday["apps"][number]) => void }} given */
function apps({ problem, saving }, today, { other, toggle }) {
  return h(
    "section",
    { class: "apps" },
    h("h3", {}, "Apps Life reads"),
    h(
      "div",
      { class: "grid" },
      ...today.apps.map((app) =>
        h(
          "button",
          {
            "aria-pressed": String(app.excludedAs === null),
            class: saving === app.app ? "saving" : undefined,
            click: () => toggle(app),
            disabled: saving !== undefined,
            type: "button",
          },
          letter(app.name, "large"),
          h("span", {}, app.name),
          app.excludedAs !== null && h("small", {}, "Excluded")
        )
      ),
      h(
        "button",
        { click: other, disabled: saving !== undefined, type: "button" },
        h("span", { "aria-hidden": "true", class: "letter large" }, "+"),
        h("span", {}, "Other app")
      )
    ),
    problem !== undefined &&
      h("p", { class: "status bad", role: "alert" }, problem),
    h("p", { class: "note" }, "Choose an app to exclude it.")
  );
}

/**
 * @param {{ back: () => void, choose: (span: Span) => void, close: () => void, computerName?: string, control: OverviewControl, forget: () => void, other: () => void, showAll: () => void, state: ScreenState, status: HTMLElement, toggle: (app: ScreenToday["apps"][number]) => void }} given
 */
export function screenOf({
  back,
  choose,
  close,
  computerName = "your PC",
  control,
  forget,
  other,
  showAll,
  state,
  status,
  toggle,
}) {
  const { forgetting, span, today } = state;
  const isQuiet = control.now !== "on" || control.fix !== null;
  return [
    h(
      "div",
      { class: "top" },
      h(
        "button",
        { "aria-label": "Back", class: "close", click: back, type: "button" },
        glyph("back", 14)
      ),
      closeButton("Close", close)
    ),
    h("h2", { id: "panel-name" }, control.label),
    status,
    control.fix !== null &&
      h(
        "p",
        { class: "status" },
        "Nothing new is remembered until then. What’s there stays."
      ),
    ...(today
      ? [
          strip(state, today, isQuiet),
          today.marks.length === 0 &&
            h(
              "p",
              { class: "status" },
              "Each window you use leaves a mark here."
            ),
          (today.marks.length > 0 || forgetting === "done") &&
            h(
              "section",
              { class: "forget" },
              h("h3", {}, "Forget recent screen"),
              h(
                "div",
                {
                  "aria-label": "Forget recent screen",
                  class: "pills",
                  role: "group",
                },
                ...SPANS.map(({ is, words }) =>
                  h(
                    "button",
                    {
                      "aria-pressed": String(is === span),
                      click: () => choose(is),
                      disabled: forgetting === "running",
                      type: "button",
                    },
                    words
                  )
                )
              ),
              ...chosenPart(state, { computerName, forget, showAll })
            ),
          apps(state, today, { other, toggle }),
          h(
            "section",
            { class: "skipped" },
            h("h3", {}, "Always skipped"),
            h(
              "p",
              { class: "status" },
              "Password managers and private windows."
            )
          ),
        ]
      : [
          h(
            "p",
            { class: "status", role: "status" },
            state.isAway
              ? `${computerName === "your PC" ? "Your PC" : computerName === "your computer" ? "Your computer" : computerName} isn’t answering. This page fills in by itself when it’s back.`
              : spinner()
          ),
        ]),
    h(
      "section",
      { class: "privacy" },
      h(
        "p",
        {},
        `Words only, never pictures. They stay on ${computerName}. Only your AI reads them, to answer you.`
      )
    ),
  ];
}

/** An app by the name he types; undefined when he changed his mind. @returns {Promise<string | undefined>} */
export function askApp() {
  return new Promise((done) => {
    const input = /** @type {HTMLInputElement} */ (
      h("input", {
        "aria-label": "Its name",
        class: "name-field",
        type: "text",
      })
    );
    const exclude = () => dialog.close("yes");
    const dialog = /** @type {HTMLDialogElement} */ (
      h(
        "dialog",
        {
          "aria-labelledby": "ask-title",
          close: () => {
            dialog.remove();
            const name = input.value.trim();
            done(
              dialog.returnValue === "yes" && name !== "" ? name : undefined
            );
          },
          keydown: (/** @type {KeyboardEvent} */ event) => {
            if (event.key === "Enter" && event.target === input) {
              event.preventDefault();
              exclude();
            }
          },
        },
        h("h2", { id: "ask-title" }, "Exclude an app"),
        h("p", {}, "From now on. What’s already there stays."),
        input,
        h(
          "div",
          { class: "row" },
          chip("Cancel", () => dialog.close()),
          h(
            "button",
            { class: "cream", click: exclude, type: "button" },
            "Exclude"
          )
        )
      )
    );
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  });
}

export default null;
