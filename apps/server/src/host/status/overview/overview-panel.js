import {
  chip,
  closeButton,
  copyChip,
  deviceGlyph,
  glyph,
  h,
  iconOf,
  spinner,
} from "./overview-draw.js";
import { SCREEN_CONTROL } from "./overview-screen.js";

// One node opened, over the map's far side: how it is, what it holds, and the one thing he can do about it. And the
// import of an assistant's export, which says what is in the file before anything is read.

/** @typedef {import("../../../wire/overview").OverviewNode} OverviewNode */
/** @typedef {Extract<import("../../../wire/overview").ImportPreview, { can: "import" }>} Found */
/** @typedef {import("../../../wire/overview").OverviewControl} OverviewControl */
/** @typedef {import("../../../wire/overview").OverviewAction} OverviewAction */
/** @typedef {OverviewControl["choices"][number]} Choice */
/** What is under way on a node (`chosen`: shown as the choice until it is saved), why his last press did not work, and what a finished import could not read. @typedef {{ busy?: string, chosen?: { choice: string, control: string }, note?: string, problem?: string, canPressAgain?: boolean, isAppLink?: boolean }} Work */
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

/** `openScreen`: to what is one level under it. `isUnderItsName`: its name is the page's title, so the row says how it is. @param {OverviewControl} control @param {Work} work @param {{ act: (does: OverviewAction) => void, choose: (choice: Choice) => void, isUnderItsName?: boolean, openScreen?: () => void, primaryHostComputer?: { hasScreen?: boolean, shape: "laptop" | "mini" }, satelliteHostComputer?: { hasScreen?: boolean, shape: "laptop" | "mini" }, satelliteState?: "asleep" | "awake" | "never_seen" | "offline" | "paused" | "updating" }} given */
export function controlOf(
  control,
  work,
  {
    act,
    choose,
    isUnderItsName = false,
    openScreen,
    primaryHostComputer,
    satelliteHostComputer,
    satelliteState,
  }
) {
  const { choices, detail, fix, label, look } = control;
  const isBusy = work.busy !== undefined && work.canPressAgain !== true;
  const now =
    work.chosen?.control === control.id ? work.chosen.choice : control.now;
  /** @param {Choice | undefined} choice */
  const pick = (choice) => {
    if (choice && choice.id !== control.now) {
      choose(choice);
    }
  };
  /** @type {HTMLElement[]} */
  let parts;
  switch (look) {
    case "menu": {
      const menu = /** @type {HTMLSelectElement} */ (
        h(
          "select",
          {
            "aria-label": label,
            change: () => pick(choices.find((c) => c.id === menu.value)),
            disabled: isBusy,
          },
          now === null &&
            h(
              "option",
              { disabled: true, selected: true, value: "" },
              "Choose"
            ),
          ...choices.map((c) =>
            h("option", { selected: c.id === now, value: c.id }, c.label)
          )
        )
      );
      parts = [menu];
      break;
    }
    case "switch": {
      parts = [
        h("button", {
          "aria-checked": String(now === "on"),
          "aria-label": label,
          class: "switch",
          click: () =>
            pick(choices.find((c) => c.id === (now === "on" ? "off" : "on"))),
          disabled: isBusy,
          role: "switch",
          type: "button",
        }),
      ];
      break;
    }
    case "pills": {
      if (control.id.startsWith("collect-on:")) {
        parts = [
          h(
            "div",
            { "aria-label": label, class: "cards", role: "group" },
            ...choices.map((c) =>
              h(
                "button",
                {
                  "aria-pressed": String(c.id === now),
                  click: () => pick(c),
                  disabled: isBusy,
                  type: "button",
                },
                c.id === "satellite"
                  ? deviceGlyph(satelliteHostComputer, {
                      isSmall: true,
                      state: satelliteState ?? "awake",
                    })
                  : deviceGlyph(primaryHostComputer, {
                      isPrimary: true,
                      isSmall: true,
                    }),
                h("span", {}, c.label)
              )
            )
          ),
        ];
        break;
      }
      parts = [
        h(
          "div",
          { "aria-label": label, class: "pills", role: "group" },
          ...choices.map((c) =>
            h(
              "button",
              {
                "aria-pressed": String(c.id === now),
                click: () => pick(c),
                disabled: isBusy,
                type: "button",
              },
              c.label
            )
          )
        ),
      ];
      break;
    }
    case "button": {
      parts = choices.map((c) =>
        h(
          "button",
          {
            "aria-label": `${c.label} ${label}`,
            class: "chip",
            click: () => choose(c),
            disabled: isBusy,
            type: "button",
          },
          c.label
        )
      );
      break;
    }
  }
  return h(
    "li",
    { class: "control", "data-control": control.id, "data-look": look },
    h(
      "div",
      { class: "pair" },
      isUnderItsName
        ? h("span", {}, detail ?? (now === "on" ? "On" : "Off"))
        : openScreen && control.id === SCREEN_CONTROL
          ? h(
              "button",
              { class: "deeper", click: openScreen, type: "button" },
              label,
              glyph("deeper", 12)
            )
          : h("span", {}, label),
      ...parts
    ),
    ((detail !== null && !isUnderItsName) || fix !== null) &&
      h(
        "div",
        { class: "pair small" },
        h("span", {}, isUnderItsName ? "" : (detail ?? "")),
        fix &&
          h(
            "button",
            {
              class: "chip",
              click: () => act(fix.does),
              disabled: isBusy,
              type: "button",
            },
            fix.words
          )
      )
  );
}

/** Asks before a choice that needs it; the answer, never by itself. @param {NonNullable<Choice["confirm"]>} confirm @returns {Promise<boolean>} */
export function askFirst({ button, title, words }) {
  return new Promise((done) => {
    const dialog = /** @type {HTMLDialogElement} */ (
      h(
        "dialog",
        {
          "aria-labelledby": "ask-title",
          close: () => {
            dialog.remove();
            done(dialog.returnValue === "yes");
          },
        },
        h("h2", { id: "ask-title" }, title),
        h("p", {}, words),
        h(
          "div",
          { class: "row" },
          chip("Cancel", () => dialog.close()),
          h(
            "button",
            {
              class: "cream",
              click: () => dialog.close("yes"),
              type: "button",
            },
            button
          )
        )
      )
    );
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** @param {{ act: (does?: OverviewAction) => void, choose: (choice: Choice) => void, close: () => void, node: OverviewNode, onAddComputer?: () => void, onMoreSettings?: () => void, openScreen: () => void, primaryHostComputer?: { hasScreen?: boolean, shape: "laptop" | "mini" }, satelliteHostComputer?: { hasScreen?: boolean, shape: "laptop" | "mini" }, satelliteState?: "asleep" | "awake" | "never_seen" | "offline" | "paused" | "updating", work: Work }} given */
export function detailOf({
  act,
  choose,
  close,
  node,
  onAddComputer,
  onMoreSettings,
  openScreen,
  primaryHostComputer,
  satelliteHostComputer,
  satelliteState,
  work,
}) {
  const isBad =
    work.busy === undefined &&
    (work.problem !== undefined || node.health === "broken");
  const kind = node.action?.does.kind;
  const isQuiet = kind === "activity" || kind === "page";
  const button =
    node.action &&
    (isQuiet
      ? chip(node.action.words, () => act())
      : h(
          "button",
          {
            class: "cream",
            click: () => act(),
            disabled: work.busy !== undefined && work.canPressAgain !== true,
            type: "button",
          },
          node.action.words
        ));
  const press = button && h("div", { class: "press" }, button);
  // The main button, and any on a broken thing, goes above its controls.
  const leads = !isQuiet || node.health === "broken";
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
    // What fixes it comes before what tunes it.
    leads && press,
    node.controls.length > 0 &&
      h(
        "ul",
        { class: "controls" },
        ...node.controls.map((one) =>
          controlOf(one, work, {
            act,
            choose,
            openScreen,
            primaryHostComputer,
            satelliteHostComputer,
            satelliteState,
          })
        )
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
    !leads && press,
    onAddComputer &&
      h(
        "section",
        { class: "add-computer" },
        h(
          "div",
          { class: "pair" },
          h("span", {}, "Work on another computer too?"),
          chip("Add a computer", onAddComputer)
        )
      ),
    onMoreSettings &&
      h("div", { class: "press" }, chip("More settings", onMoreSettings)),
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

/** Panel for the paired second computer, or "Add a computer" when unpaired.
 * @param {{ close: () => void, copyAppLink: () => void, copyLink: () => void, disconnect: () => void, onToggle: (patch: { paused?: boolean, photos?: boolean, screenWords?: boolean }) => void, satellite: import("../../../wire/overview").OverviewSatellite | null, work: Work }} given */
export function satellitePanelOf({
  close,
  copyAppLink,
  copyLink,
  disconnect,
  onToggle,
  satellite,
  work,
}) {
  const isBusy = work.busy !== undefined && work.canPressAgain !== true;
  if (!satellite) {
    return [
      h(
        "div",
        { class: "top" },
        deviceGlyph({ shape: "laptop" }),
        closeButton("Close", close)
      ),
      h("h2", { id: "panel-name" }, "Add a computer"),
      h(
        "p",
        { class: "status" },
        "A Mac you work on can send its photos and what’s on its screen."
      ),
      h(
        "ol",
        { class: "sat-steps" },
        h(
          "li",
          {},
          h("b", {}, "1"),
          h("span", {}, "Open Life on your other Mac.")
        ),
        h(
          "li",
          {},
          h("b", {}, "2"),
          h(
            "span",
            {},
            "Choose Connect to your main computer, then paste the key. If Life is new there, choose I already have a Life first."
          )
        )
      ),
      h(
        "div",
        { class: "press" },
        h(
          "button",
          {
            class: "cream",
            click: copyLink,
            disabled: isBusy,
            type: "button",
          },
          work.busy ?? "Copy key"
        )
      ),
      work.note !== undefined &&
        h("p", { class: "status", role: "status" }, work.note),
      work.problem !== undefined &&
        h("p", { class: "status bad", role: "alert" }, work.problem),
      h(
        "section",
        { class: "privacy" },
        h("h3", {}, "Privacy"),
        h(
          "p",
          {},
          "The key works once, for five minutes. The other Mac only sends photo descriptions and screen words, never pictures, and can’t read your Life."
        )
      ),
    ];
  }
  const photosOn = satellite.collects.includes("Photos");
  const screenOn = satellite.collects.includes("Remember the screen");
  const isStopped =
    satellite.paused ||
    satellite.state === "asleep" ||
    satellite.state === "offline";
  const photosBlocked =
    photosOn && satellite.missingPermissions.includes("full_disk_access");
  const screenBlocked =
    screenOn && satellite.missingPermissions.includes("screen_recording");
  const photosSub = !photosOn
    ? "Off"
    : photosBlocked
      ? `Allow Photos on ${satellite.name}`
      : satellite.paused
        ? "Paused"
        : satellite.state === "asleep" || satellite.state === "offline"
          ? "Catches up when back"
          : satellite.photosTotal !== undefined &&
              satellite.photosTotal > 0 &&
              (satellite.photosSynced ?? 0) < satellite.photosTotal
            ? `${(satellite.photosSynced ?? 0).toLocaleString()} of ${satellite.photosTotal.toLocaleString()} photos`
            : satellite.lastSynced !== null ||
                (satellite.photosTotal !== undefined &&
                  satellite.photosTotal > 0)
              ? "Up to date"
              : "Waiting for first sync";
  const screenSub = !screenOn
    ? "Off"
    : screenBlocked
      ? `Allow screen recording on ${satellite.name}`
      : satellite.paused
        ? "Paused"
        : satellite.state === "asleep" || satellite.state === "offline"
          ? "Catches up when back"
          : "Up to date";
  const switchRow = (
    /** @type {string} */ title,
    /** @type {string} */ sub,
    /** @type {boolean} */ checked,
    /** @type {boolean} */ neutral,
    /** @type {boolean} */ bad,
    /** @type {() => void} */ onClick
  ) =>
    h(
      "li",
      { class: "sat-row" },
      h(
        "div",
        { class: "sat-row-text" },
        h("span", { class: "sat-row-title" }, title),
        h("span", { class: bad ? "sat-row-sub bad" : "sat-row-sub" }, sub)
      ),
      h("button", {
        "aria-checked": String(checked),
        "aria-label": title,
        class: neutral ? "switch neutral" : "switch",
        click: onClick,
        disabled: isBusy,
        role: "switch",
        type: "button",
      })
    );
  return [
    h(
      "div",
      { class: "top" },
      deviceGlyph(satellite.hostComputer, { state: satellite.state }),
      closeButton("Close", close)
    ),
    h("h2", { id: "panel-name" }, satellite.name),
    h(
      "p",
      {
        class: satellite.health === "broken" ? "status bad" : "status",
        role: "status",
      },
      satellite.status
    ),
    h(
      "ul",
      { class: "sat-switches" },
      switchRow(
        "Photos",
        photosSub,
        photosOn,
        photosOn && (isStopped || photosBlocked),
        photosBlocked,
        () => onToggle({ photos: !photosOn })
      ),
      switchRow(
        "Remember the screen",
        screenSub,
        screenOn,
        screenOn && (isStopped || screenBlocked),
        screenBlocked,
        () => onToggle({ screenWords: !screenOn })
      )
    ),
    h(
      "div",
      { class: "press" },
      h(
        "button",
        {
          class: satellite.paused ? "cream" : "chip",
          click: () => onToggle({ paused: !satellite.paused }),
          disabled: isBusy,
          type: "button",
        },
        (work.isAppLink === true ? undefined : work.busy) ??
          (satellite.paused ? "Resume" : "Pause")
      ),
      h(
        "button",
        {
          class: "chip",
          click: disconnect,
          disabled: isBusy,
          type: "button",
        },
        "Disconnect"
      )
    ),
    work.isAppLink !== true &&
      work.problem !== undefined &&
      h("p", { class: "status bad", role: "alert" }, work.problem),
    h(
      "section",
      { class: "app-link" },
      h("h3", {}, `Open your Life on ${satellite.name}`),
      h(
        "p",
        {},
        "This link lets that Mac read your Life, answer for you and change settings. Works once, for 5 minutes."
      ),
      h(
        "div",
        { class: "press" },
        h(
          "button",
          {
            class: "chip",
            click: copyAppLink,
            disabled: isBusy,
            type: "button",
          },
          (work.isAppLink === true ? work.busy : undefined) ?? "Copy app link"
        )
      ),
      work.isAppLink === true &&
        work.note !== undefined &&
        h("p", { class: "status", role: "status" }, work.note),
      work.isAppLink === true &&
        work.problem !== undefined &&
        h("p", { class: "status bad", role: "alert" }, work.problem)
    ),
    h(
      "section",
      { class: "privacy" },
      h("h3", {}, "Privacy"),
      h(
        "p",
        {},
        "The connection above sends photo descriptions and screen words, and can switch Photos, Remember the screen, or Pause for this computer. It can’t read your Life."
      ),
      h(
        "p",
        {},
        "The Life app there is separate. Disconnect doesn’t end it: remove it in Settings, under Connected apps."
      )
    ),
  ];
}

export default null;
