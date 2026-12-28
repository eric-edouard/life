import {
  chip,
  clearUiFailure,
  copyChip,
  h,
  keyed,
  reportUiFailure,
  spinner,
} from "./overview-draw.js";

// Activity: what this PC did, newest first, in the host's words. A line opens to the conversation behind it, and to the
// log's own line under that. Its words are other people's too: all of it is text.

/** @typedef {import("../../../wire/overview").ActivityWords} ActivityWords */
/** @typedef {import("../../../wire/overview").ActivityPage} ActivityPage */
/** @typedef {import("../../../wire/overview").ActivityText} ActivityText */

/** Each layer as he sees it, and as it is asked for. */
const LAYERS = /** @type {const} */ ([
  ["All", ""],
  ["Sources", "capture"],
  ["Memory", "memory"],
  ["Agents", "agents"],
  ["Full log", "full"],
]);
/** A longer conversation is folded. */
const FOLD_LINES = 12;
const FOLD_CHARS = 1400;
/** Skip a background poll tick right after the newest page was just fetched. */
const MIN_REFRESH_MS = 2000;

/** @param {string} at */
const timeOf = (at) => new Date(at).toLocaleTimeString("en-GB");

/** @param {string} text */
function foldedOf(text) {
  const lines = text.split("\n").slice(0, FOLD_LINES).join("\n");
  const short = lines.slice(0, FOLD_CHARS);
  return short.length < text.length ? `${short.trimEnd()}…` : text;
}

/** @param {{ back: () => void, read: (path: string) => Promise<Response> }} given */
export function createActivity({ back, read }) {
  let layer = "";
  let freshAt = 0;
  /** @type {ActivityWords[]} */
  let lines = [];
  /** @type {string | null} */
  let cursor = null;
  /** Each layer asked for: an answer to an earlier one is dropped. */
  let turn = 0;
  let isReading = false;
  /** Asked after a wait: another read may have begun meanwhile. */
  const isBusy = () => isReading;
  let hasRead = false;
  let hasFailed = false;
  /** @type {Set<string>} */
  const open = new Set();

  const list = h("ul", { class: "log" });
  const end = h("div", { class: "end", role: "status" });
  const tabs = h("div", {
    "aria-label": "Show",
    class: "layers",
    role: "group",
  });
  const title = h("h1", { tabindex: "-1" }, "Activity");
  const el = h(
    "section",
    { class: "activity" },
    h(
      "header",
      {},
      h("div", {}, title, h("p", {}, "Newest first.")),
      h("div", { class: "buttons" }, chip("Back", back))
    ),
    tabs,
    list,
    end
  );

  /** One conversation, a page of it at a time. @param {string} id */
  function conversation(id) {
    const card = h("div", { class: "words" }, spinner());
    let text = "";
    let isFolded = true;
    /** @type {number | null} */
    let more = null;
    /** @type {string | null} */
    let name = null;
    const drawCard = () => {
      const short = foldedOf(text);
      const isLong = short !== text;
      card.replaceChildren(
        ...[
          name !== null && h("h3", {}, name),
          h("p", {}, isFolded ? short : text),
          h(
            "div",
            { class: "row" },
            isLong &&
              chip(isFolded ? "Show all" : "Show less", () => {
                isFolded = !isFolded;
                drawCard();
              }),
            !(isLong && isFolded) &&
              more !== null &&
              chip("Show more", () => {
                void load(more);
              }),
            copyChip(() => text)
          ),
        ].filter((x) => x !== false)
      );
    };
    /** @param {number | null} from */
    async function load(from) {
      try {
        const answer = await read(
          `/status/overview/words?${new URLSearchParams({ id, ...(from !== null && { from: String(from) }) })}`
        );
        if (answer.status === 404) {
          card.replaceChildren(h("p", { class: "quiet" }, "Deleted since."));
          return;
        }
        if (!answer.ok) {
          throw new Error(String(answer.status));
        }
        const got = /** @type {ActivityText} */ (await answer.json());
        text = from === null ? got.text : `${text}\n${got.text}`;
        isFolded = from === null;
        ({ more, title: name } = got);
        clearUiFailure("activity");
        drawCard();
      } catch {
        reportUiFailure("activity", "shown");
        card.replaceChildren(
          h("p", { class: "bad" }, "Life couldn’t read this."),
          chip("Try again", () => {
            reportUiFailure("activity", "retry");
            void load(from);
          })
        );
      }
    }
    void load(null);
    return card;
  }

  /** @param {ActivityWords} line */
  function opened(line) {
    const log = h("pre", { tabindex: "0" }, JSON.stringify(line.raw, null, 2));
    log.hidden = line.opens.length > 0;
    const button = chip(log.hidden ? "Show log" : "Hide log", () => {
      log.hidden = log.hidden === false;
      button.textContent = log.hidden ? "Show log" : "Hide log";
    });
    return h(
      "div",
      { class: "opened" },
      ...line.opens.map(conversation),
      h("div", { class: "row" }, button),
      log
    );
  }

  /** @param {ActivityWords} line */
  function row(line) {
    const item = h("li", { "data-line": line.id });
    const button = h(
      "button",
      {
        "aria-expanded": String(open.has(line.id)),
        class: "entry",
        click: () => {
          const isOpen = !open.has(line.id);
          if (isOpen) {
            open.add(line.id);
            item.append(opened(line));
          } else {
            open.delete(line.id);
            item.lastElementChild?.remove();
          }
          button.setAttribute("aria-expanded", String(isOpen));
        },
        type: "button",
      },
      h(
        "time",
        { datetime: line.at, title: new Date(line.at).toLocaleString() },
        timeOf(line.at)
      ),
      h("span", { class: line.isFailure ? "bad" : undefined }, line.words),
      line.detail !== null && h("span", { class: "quiet" }, line.detail),
      line.times > 1 && h("span", { class: "quiet" }, `${line.times} times`)
    );
    item.append(button);
    if (open.has(line.id)) {
      item.append(opened(line));
    }
    return item;
  }

  function draw() {
    keyed(list, lines, (line) => line.id, row);
    end.replaceChildren(
      ...(isReading && !hasRead
        ? [spinner()]
        : hasFailed
          ? [
              h("span", { class: "bad" }, "Life couldn’t read this."),
              chip("Try again", () => {
                reportUiFailure("activity", "retry");
                void readNext();
              }),
            ]
          : lines.length === 0 && cursor === null
            ? ["Nothing yet."]
            : [])
    );
  }

  /** @param {string | null} from @returns {Promise<ActivityPage>} */
  async function page(from) {
    const query = new URLSearchParams({
      ...(layer !== "" && { layer }),
      ...(from !== null && { cursor: from }),
    });
    const answer = await read(`/status/overview/activity?${query}`);
    if (!answer.ok) {
      throw new Error(String(answer.status));
    }
    return /** @type {ActivityPage} */ (await answer.json());
  }

  /** The next lines, and on while the end is in sight: a page may hold few. */
  async function readNext() {
    if (el.hidden === true || isReading || (hasRead && cursor === null)) {
      return;
    }
    const mine = turn;
    const isFirst = !hasRead;
    isReading = true;
    hasFailed = false;
    draw();
    try {
      const got = await page(cursor);
      if (mine !== turn) {
        return;
      }
      const known = new Set(lines.map((line) => line.id));
      lines = [...lines, ...got.lines.filter((line) => !known.has(line.id))];
      ({ cursor } = got);
      hasRead = true;
      if (isFirst) {
        freshAt = Date.now();
      }
      clearUiFailure("activity");
    } catch {
      if (mine !== turn) {
        return;
      }
      hasFailed = true;
      reportUiFailure("activity", "shown");
    }
    isReading = false;
    draw();
    if (!hasFailed && isEndSeen) {
      void readNext();
    }
  }

  let isEndSeen = false;
  new IntersectionObserver(
    ([entry]) => {
      isEndSeen = entry.isIntersecting;
      if (isEndSeen && hasRead && !hasFailed) {
        void readNext();
      }
    },
    { rootMargin: "300px" }
  ).observe(end);

  /** @param {string} name */
  function show(name) {
    layer = name;
    freshAt = Date.now();
    turn += 1;
    lines = [];
    cursor = null;
    isReading = false;
    hasRead = false;
    open.clear();
    for (const tab of tabs.children) {
      tab.setAttribute(
        "aria-pressed",
        String(/** @type {HTMLElement} */ (tab).dataset["layer"] === name)
      );
    }
    void readNext();
  }
  tabs.append(
    ...LAYERS.map(([words, name]) =>
      h(
        "button",
        { click: () => show(name), "data-layer": name, type: "button" },
        words
      )
    )
  );

  return {
    el,
    /** What happened since: the newest page again, over what is shown. */
    async refresh() {
      if (!hasRead || isReading || Date.now() - freshAt < MIN_REFRESH_MS) {
        return;
      }
      const mine = turn;
      const got = await page(null).catch(() => null);
      if (!got || mine !== turn || isBusy()) {
        return;
      }
      freshAt = Date.now();
      const known = new Set(lines.map((line) => line.id));
      const at = got.lines.findIndex((line) => known.has(line.id));
      if (at !== -1) {
        const again = new Map(got.lines.map((line) => [line.id, line]));
        lines = [
          ...got.lines.slice(0, at),
          ...lines.map((line) => again.get(line.id) ?? line),
        ];
      } else if (got.lines.length > 0) {
        // Too much happened to join the two: the list starts again.
        ({ cursor, lines } = got);
      }
      draw();
    },
    /** @param {string} name a layer, or "" for all */
    show(name) {
      show(name);
      title.focus({ preventScroll: true });
    },
  };
}

export default null;
