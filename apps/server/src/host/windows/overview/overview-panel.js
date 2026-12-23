import {
  chip,
  closeButton,
  copyChip,
  glyph,
  h,
  iconOf,
  spinner,
} from "./overview-draw.js";

// One node opened, over the map's far side: how it is, what it holds, and the one thing he can do about it. And the
// import of an assistant's export, which says what is in the file before anything is read.

/** @typedef {import("../../../wire/overview").OverviewNode} OverviewNode */
/** @typedef {Extract<import("../../../wire/overview").ImportPreview, { can: "import" }>} Found */
/** What is under way on a node, why his last press did not work, and what a finished import could not read. @typedef {{ busy?: string, note?: string, problem?: string, canPressAgain?: boolean }} Work */
/** Where one source's import is. @typedef {{ is: "choosing", why?: string } | { is: "looking" } | { is: "found" | "reading", file: string, id: string, found: Found }} ImportStage */

/** @param {string} label @param {string} value */
const fact = (label, value) =>
  value.startsWith("https://")
    ? h(
        "div",
        { class: "fact address" },
        h("dt", {}, label),
        copyChip(() => value),
        h("dd", {}, value)
      )
    : h("div", { class: "fact" }, h("dt", {}, label), h("dd", {}, value));

/** @param {OverviewNode["accounts"][number]} account */
function accountBar({ isAgents, left, level, name, use, words }) {
  let bar;
  // No honest full, no bar.
  if (level !== null) {
    const fill = h("span", { class: isAgents ? "fill agents" : "fill" });
    fill.style.width = `${level * 100}%`;
    bar = h(
      "div",
      {
        "aria-label": name,
        "aria-valuemax": 100,
        "aria-valuemin": 0,
        "aria-valuenow": Math.round(level * 100),
        "aria-valuetext": left,
        class: "bar",
        role: "meter",
      },
      fill
    );
  }
  return h(
    "li",
    { class: "account" },
    h(
      "div",
      { class: "pair strong" },
      h("span", {}, name),
      h("span", {}, left)
    ),
    bar,
    h("div", { class: "pair small" }, h("span", {}, use), h("span", {}, words))
  );
}

/** @param {{ act: () => void, close: () => void, node: OverviewNode, work: Work }} given */
export function detailOf({ act, close, node, work }) {
  const isBad =
    work.busy === undefined &&
    (work.problem !== undefined || node.health === "broken");
  const kind = node.action?.does.kind;
  const button =
    node.action &&
    (kind === "activity" || kind === "page"
      ? chip(node.action.words, act)
      : h(
          "button",
          {
            class: "cream",
            click: act,
            disabled: work.busy !== undefined && work.canPressAgain !== true,
            type: "button",
          },
          node.action.words
        ));
  return [
    h(
      "div",
      { class: "top" },
      h("span", { class: "big" }, iconOf(node.icon, 40)),
      closeButton("Close", close)
    ),
    h("h2", { id: "panel-name" }, node.name),
    h(
      "p",
      { class: isBad ? "status bad" : "status", role: "status" },
      work.busy !== undefined && spinner(),
      work.busy ?? work.problem ?? node.status
    ),
    work.note !== undefined &&
      h("p", { class: "status", role: "status" }, work.note),
    node.about !== "" && h("p", { class: "about" }, node.about),
    node.accounts.length > 0 &&
      h("ul", { class: "accounts" }, ...node.accounts.map(accountBar)),
    node.facts.length > 0 &&
      h(
        "dl",
        { class: "facts" },
        ...node.facts.map(({ label, value }) => fact(label, value))
      ),
    node.recentTitle !== null &&
      node.recent.length > 0 &&
      h(
        "section",
        { class: "recent" },
        h("h3", {}, node.recentTitle),
        h(
          "ul",
          {},
          ...node.recent.map((one) =>
            h(
              "li",
              { class: one.isFailure ? "bad" : undefined },
              h("span", {}, one.words),
              h("time", {}, one.when)
            )
          )
        )
      ),
    button && h("div", { class: "press" }, button),
    node.privacy !== null &&
      h(
        "section",
        { class: "privacy" },
        h("h3", {}, "Privacy"),
        h("p", {}, node.privacy)
      ),
  ];
}

/** @param {{ choose: (file: File) => void, again: () => void, close: () => void, name: string, stage: ImportStage, start: () => void }} given */
export function importOf({ again, choose, close, name, stage, start }) {
  const head = h(
    "div",
    { class: "top" },
    h("h2", { id: "panel-name" }, `Import ${name}`),
    closeButton("Close", close)
  );
  const foot = h(
    "p",
    { class: "privacy" },
    "Nothing is read until you choose Import."
  );
  if (stage.is === "found" || stage.is === "reading") {
    const { file, found } = stage;
    return [
      head,
      h("p", { class: "count" }, found.new.toLocaleString("en-US")),
      h(
        "p",
        { class: "status" },
        found.new === 1 ? "new conversation" : "new conversations"
      ),
      h(
        "dl",
        { class: "facts" },
        fact("Already in Life", found.known.toLocaleString("en-US")),
        fact("Reading them uses", found.usage),
        fact("File", file)
      ),
      h(
        "div",
        { class: "press" },
        stage.is === "reading"
          ? h(
              "p",
              { class: "status", role: "status" },
              spinner(),
              "Reading. You can close this."
            )
          : found.new > 0
            ? h(
                "button",
                { class: "cream", click: start, type: "button" },
                "Import"
              )
            : chip("Choose another file", again)
      ),
      foot,
    ];
  }
  const isLooking = stage.is === "looking";
  const input = /** @type {HTMLInputElement} */ (
    h("input", {
      accept: ".zip",
      "aria-label": `Your ${name} export`,
      change: () => {
        const file = input.files?.item(0);
        if (file) {
          choose(file);
        }
      },
      class: "file",
      disabled: isLooking,
      type: "file",
    })
  );
  const target = h(
    "label",
    {
      class: "target",
      dragenter: () => target.classList.add("over"),
      dragleave: () => target.classList.remove("over"),
      drop: (/** @type {DragEvent} */ event) => {
        const file = event.dataTransfer?.files.item(0);
        if (file && !isLooking) {
          choose(file);
        }
      },
    },
    input,
    ...(isLooking
      ? [spinner(), h("strong", { role: "status" }, "Looking inside…")]
      : [
          glyph("file", 34),
          h("strong", {}, "Drop your export here"),
          h("span", {}, "or click to choose it"),
        ])
  );
  return [
    head,
    target,
    stage.is === "choosing" &&
      stage.why !== undefined &&
      h("p", { class: "status bad", role: "alert" }, stage.why),
    h(
      "p",
      { class: "status" },
      `In ${name}, open Settings, then Data controls, then Export. The file comes by mail.`
    ),
    foot,
  ];
}

export default null;
