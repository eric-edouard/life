import { createActivity } from "./overview-activity.js";
import {
  chip,
  clearUiFailure,
  followDiagnostics,
  endNoticeFor,
  iconOf,
  h,
  reportUiFailure,
} from "./overview-draw.js";
import { createMap, SATELLITE_ID } from "./overview-map.js";
import {
  askFirst,
  controlOf,
  detailOf,
  importOf,
  satellitePanelOf,
} from "./overview-panel.js";
import {
  askApp,
  SCREEN_CONTROL,
  screenOf,
  startOf,
} from "./overview-screen.js";

const pageNow = () => Math.round(performance.timeOrigin + performance.now());

// Shared computer overview for the Mac and Windows host apps: reads the host's answer every five seconds while it can
// be seen, draws it, and passes a button's action back as the host named it. It decides no word, state or button of a
// node (`wire/overview.ts`).

/** @typedef {import("../../../wire/overview").Overview} Overview */
/** @typedef {import("../../../wire/overview").OverviewNode} OverviewNode */
/** @typedef {import("../../../wire/overview").OverviewAction} OverviewAction */
/** @typedef {import("../../../wire/overview").ImportPreview} ImportPreview */
/** @typedef {import("./overview-panel.js").ImportStage} ImportStage */
/** @typedef {import("./overview-panel.js").Work} Work */

const READ_EVERY_MS = 5000;
/** Reads in a row that fail before it is said: a gateway restarting is not news, and one that never answered yet may
 * still be updating his memory. */
const FAILURES_SHOWN = 4;
const FAILURES_SHOWN_AT_START = 12;
const FAILURES_SHOWN_AT_START_IN_APP = 2;

/** Optional first-run closing notice handed off from Mac setup (`?end=connected` or `?end=pairLater`),
 * and `?in=app` when hosted inside the paired Mac app's Settings screen. Read before `replaceState`. */
const initialSearch = new URLSearchParams(location.search);
const isInApp = initialSearch.get("in") === "app";
const initialEnd = initialSearch.get("end");
const initialPanel = initialSearch.get("panel");
/** @type {"connected" | "pairLater" | undefined} */
let endNoticeKind =
  initialEnd === "connected" || initialEnd === "pairLater"
    ? initialEnd
    : undefined;

/** Native Mac host bridge (`OverviewWindow.swift` or Mac Settings -> `WKScriptMessageHandler`), undefined on Windows. */
const nativeHost =
  /** @type {{ webkit?: { messageHandlers?: { lifeHost?: { postMessage: (msg: unknown) => void } } } }} */ (
    globalThis
  ).webkit?.messageHandlers?.lifeHost;
if (isInApp) {
  document.documentElement.classList.add("in-app");
} else if (nativeHost) {
  document.documentElement.classList.add("mac-window");
}
/** @param {Record<string, unknown>} msg */
const tellHost = (msg) => {
  if (nativeHost) {
    Reflect.apply(nativeHost.postMessage, nativeHost, [msg]);
  }
};

/** The local key: in the address the host opened, kept for this window alone. Empty under `?in=app` (Swift holds the token). */
const given = isInApp ? "" : location.hash.slice(1).split("&")[0];
const key = isInApp ? "" : given || (sessionStorage.getItem("key") ?? "");
if (!isInApp) {
  sessionStorage.setItem("key", key);
}
history.replaceState(null, "", "/overview");
if (!isInApp) {
  addEventListener("hashchange", () => location.reload());
}

/** @param {string} path @param {RequestInit} [init] */
const call = (path, init = {}) => {
  if (!key) {
    return fetch(path, init);
  }
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${key}`);
  return fetch(path, { ...init, headers });
};
/** @param {string} path @param {unknown} body @param {AbortSignal} [signal] @returns {Promise<unknown>} */
async function post(path, body, signal) {
  const answer = await call(path, {
    body: JSON.stringify(body),
    method: "POST",
    ...(signal && { signal }),
  });
  if (!answer.ok) {
    throw new Error(String(answer.status));
  }
  return /** @type {unknown} */ (await answer.json());
}
const FAILED = "Life couldn’t do this. Try again.";

const page = /** @type {HTMLElement} */ (document.querySelector("#page"));
const headline = h("h1");
const detail = h("p");
const first = h("span", { class: "first" });
const map = createMap(pick);
const panel = h("aside", { "aria-labelledby": "panel-name", class: "panel" });
panel.hidden = true;
map.el.append(panel);
const notice = h("section", { class: "notice", role: "status" });
const activity = createActivity({
  back: () => showActivity(undefined, () => openActivity.focus()),
  read: call,
});
const settingsView = isInApp
  ? null
  : (await import("./overview-settings.js")).createSettings({
      back: () => showSettings(false, () => openSettings.focus()),
      call,
    });
const openActivity = chip("Activity", () => showActivity(""));
const openSettings = chip("Settings", () => showSettings(true));
const home = h(
  "section",
  { class: "home" },
  h(
    "header",
    {},
    h("div", {}, headline, detail),
    h(
      "div",
      { class: "buttons" },
      first,
      openActivity,
      !isInApp && openSettings
    )
  ),
  map.el
);
page.append(
  home,
  activity.el,
  ...(settingsView ? [settingsView.el] : []),
  notice
);
activity.el.hidden = true;
if (settingsView) {
  settingsView.el.hidden = true;
}

/** @type {Overview | undefined} */
let overview;
/** @type {string | undefined} */
let selected;
/** The source whose export panel stands in place of its node's. @type {string | undefined} */
let importing;
/** Today on this PC's screen, while he is one level under "Remember the screen". @type {import("./overview-screen.js").ScreenState | undefined} */
let screen;
/** @type {Map<string, Work & { stop?: AbortController }>} */
const works = new Map();
/** @type {Map<string, ImportStage>} */
const imports = new Map();
let failures = 0;
let isRefused = false;
let isNotFound = false;
/** Whether the last answer is recent enough to tell what arrived since. */
let isFollowing = false;

const computerName = () => overview?.computer.name ?? "your computer";
const computerSentenceStart = () => {
  const name = computerName();
  return name === "your computer" ? "Your computer" : name;
};

const nodeOf = (/** @type {string | undefined} */ id) =>
  overview &&
  [overview.computer, ...overview.sources, ...overview.life].find(
    (n) => n.id === id
  );

/** What stands in the map's place while there is nothing to draw. */
function noticeNow() {
  if (endNoticeKind !== undefined) {
    return endNoticeFor(endNoticeKind, overview);
  }
  if (isInApp) {
    if (isNotFound) {
      return {
        detail: "Update Life on your computer to show the overview here.",
        title: "Overview unavailable",
      };
    }
    if (isRefused) {
      return {
        detail: "Pair again to see your computer here.",
        pairAgain: true,
        title: "This Mac is no longer paired",
      };
    }
    if (
      failures >= (overview ? FAILURES_SHOWN : FAILURES_SHOWN_AT_START_IN_APP)
    ) {
      return {
        detail: `${computerSentenceStart()} may be asleep or offline. Try again once it’s back.`,
        retry: true,
        title: "Life isn’t answering",
      };
    }
    return overview
      ? undefined
      : { detail: "Connecting to your computer…", title: "Loading Life…" };
  }
  const reopen = nativeHost
    ? "Choose Open Life in the menu bar."
    : "Choose Open Life in the L menu, beside the clock.";
  if (isRefused) {
    return {
      detail: reopen,
      title: "This page is no longer connected",
    };
  }
  if (failures >= (overview ? FAILURES_SHOWN : FAILURES_SHOWN_AT_START)) {
    return {
      detail: `It may still be starting. Try again, or ${reopen[0].toLowerCase()}${reopen.slice(1)}`,
      retry: true,
      title: "Life isn’t answering",
    };
  }
  return overview
    ? undefined
    : { detail: "This can take a minute.", title: "Starting Life…" };
}

/** What was drawn last, so a read that changed nothing touches nothing. */
let panelSeen = "";
let topSeen = "";
let noticeSeen = "";
let overlayOpenSeen = false;

function reportOverlayState(isNoticeShown = false) {
  if (!isInApp) {
    return;
  }
  const open =
    !isNoticeShown &&
    (activity.el.hidden === false ||
      screen !== undefined ||
      selected !== undefined);
  if (open !== overlayOpenSeen) {
    overlayOpenSeen = open;
    tellHost({ kind: "overlay_state", open });
  }
}

/** Runs `update` inside a view transition when supported and motion is allowed. @param {() => void} update */
function transition(update) {
  if (
    "startViewTransition" in document &&
    typeof document.startViewTransition === "function" &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    // A newer draw cuts this fade short; its page is drawn all the same.
    document.startViewTransition(update).ready.catch(() => undefined);
    return;
  }
  update();
}

/** The first map opens out of the notice: the mark glides from the middle of the window to its place. */
function draw() {
  const opens = notice.hidden === false && noticeNow() === undefined;
  if (opens) {
    transition(drawNow);
    return;
  }
  drawNow();
}

function drawNow() {
  const said = noticeNow();
  const isActivity = activity.el.hidden === false;
  const isSettings = settingsView !== null && settingsView.el.hidden === false;
  notice.hidden = said === undefined;
  home.hidden = said !== undefined || isActivity || isSettings;
  const noticeKey = JSON.stringify([said, nodeOf("ai")?.health]);
  if (noticeKey !== noticeSeen) {
    noticeSeen = noticeKey;
    if (said !== undefined && "retry" in said && said.retry === true) {
      reportUiFailure("host_start", "shown");
    } else if (said === undefined) {
      clearUiFailure("host_start");
    }
    notice.replaceChildren(
      ...(said
        ? [
            h("div", { class: "mark" }, h("span", { class: "l" })),
            h("h1", {}, said.title),
            h("p", {}, said.detail),
            ...(endNoticeKind === "pairLater"
              ? [
                  h(
                    "div",
                    { class: "setup-choices" },
                    .../** @type {[string, string, string, string][]} */ ([
                      [
                        "agents",
                        "AI account",
                        "ai",
                        nodeOf("ai")?.health === "ok" ? "Manage" : "Set up",
                      ],
                      ["memory", "Connect apps", "sources", "Choose"],
                      ["drive", "Backup", "backup", "Open"],
                      ["iphone", "Phone", "pair", "Pair"],
                    ]).map(([icon, label, step, action]) =>
                      h(
                        "button",
                        { type: "button", click: () => showSetup(step) },
                        iconOf(icon, 22),
                        h("strong", {}, label),
                        h("span", {}, action)
                      )
                    )
                  ),
                ]
              : []),
            ...("showLife" in said && said.showLife === true
              ? [
                  h(
                    "button",
                    {
                      class: "cream",
                      click: () => {
                        endNoticeKind = undefined;
                        draw();
                      },
                      type: "button",
                    },
                    "Show Life"
                  ),
                ]
              : []),
            ...("pairAgain" in said && said.pairAgain === true
              ? [
                  h(
                    "button",
                    {
                      class: "cream",
                      click: () => {
                        tellHost({ kind: "pair_again" });
                      },
                      type: "button",
                    },
                    "Pair again"
                  ),
                ]
              : []),
            ...("retry" in said && said.retry === true
              ? [
                  h(
                    "button",
                    {
                      class: "cream",
                      click: () => {
                        reportUiFailure("host_start", "retry");
                        failures = 0;
                        void read();
                      },
                      type: "button",
                    },
                    "Try again"
                  ),
                ]
              : []),
          ]
        : [])
    );
  }
  if (said || !overview) {
    reportOverlayState(said !== undefined);
    return;
  }
  document.title = `${overview.headline} · Life`;
  headline.textContent = overview.headline;
  detail.textContent = overview.detail;
  // The first node that needs him has its button here, until its own panel shows it.
  const needs = nodeOf(overview.needsHim ?? undefined);
  const top = needs?.id === selected ? undefined : needs;
  if (JSON.stringify([top?.id, top?.action]) !== topSeen) {
    topSeen = JSON.stringify([top?.id, top?.action]);
    first.replaceChildren(
      ...(top?.action
        ? [
            h(
              "button",
              {
                class: "cream",
                click: () => {
                  open(top.id);
                  void press(top.id);
                },
                type: "button",
              },
              top.action.words
            ),
          ]
        : [])
    );
  }
  map.draw(overview, selected);
  drawPanel();
  reportOverlayState();
}

function drawPanel() {
  // Nothing moves under a question he is answering.
  if (document.querySelector("dialog[open]")) {
    return;
  }
  if (selected === SATELLITE_ID && overview) {
    const sat = overview.satellite ?? null;
    const { stop: _, ...work } = works.get(SATELLITE_ID) ?? {};
    const seen = JSON.stringify(["sat", sat, work]);
    panel.hidden = false;
    if (seen === panelSeen) {
      return;
    }
    panelSeen = seen;
    panel.replaceChildren(
      ...satellitePanelOf({
        close,
        copyAppLink: () => {
          void copySatelliteLink(sat?.name ?? "that Mac");
        },
        copyLink: () => {
          void copySatelliteLink();
        },
        disconnect: () => {
          void disconnectSatellite(sat?.name ?? "this computer");
        },
        onToggle: (patch) => {
          void toggleSatelliteCollect(patch);
        },
        satellite: sat,
        work,
      }).filter(Boolean)
    );
    return;
  }
  const node = nodeOf(selected);
  panel.hidden = node === undefined;
  if (!node) {
    panelSeen = "";
    return;
  }
  const { stop: _, ...work } = works.get(node.id) ?? {};
  const stage = importing === undefined ? undefined : stageOf(node.id);
  const under = screen && node.controls.find((c) => c.id === SCREEN_CONTROL);
  const seen = JSON.stringify([node, work, stage, under && screen]);
  if (seen === panelSeen) {
    return;
  }
  panelSeen = seen;
  const at = [...panel.querySelectorAll("button, input, select")].indexOf(
    /** @type {HTMLElement} */ (document.activeElement)
  );
  const hadFocus = panel.contains(document.activeElement);
  const scroll = panel.scrollTop;
  const given = {
    act: (/** @type {OverviewAction} */ does) => {
      void press(node.id, does);
    },
    choose: (/** @type {import("./overview-panel.js").Choice} */ choice) => {
      void choose(node.id, choice);
    },
  };
  panel.replaceChildren(
    ...(stage
      ? importOf({
          again: () => setStage(node.id, { is: "choosing" }),
          choose: (file) => {
            void look(node.id, file);
          },
          close,
          name: node.name,
          stage,
          start: () => {
            void startImport(node.id);
          },
        })
      : under && screen
        ? screenOf({
            back: () => {
              screen = undefined;
              draw();
              /** @type {HTMLElement | null} */ (
                panel.querySelector(".deeper")
              )?.focus({ preventScroll: true });
            },
            choose: chooseSpan,
            close,
            ...(isInApp && { computerName: computerName() }),
            control: under,
            forget: () => {
              void forget();
            },
            other: () => {
              void askApp().then((name) => {
                panelSeen = "";
                draw();
                return name === undefined
                  ? undefined
                  : exclude(name, true, name);
              });
            },
            showAll: () => changeScreen({ isLong: true }),
            state: screen,
            status: h(
              "ul",
              { class: "controls" },
              controlOf(under, work, { ...given, isUnderItsName: true }),
              work.problem !== undefined &&
                h("li", { class: "bad", role: "alert" }, work.problem)
            ),
            toggle: (app) => {
              void exclude(
                app.excludedAs ?? app.name,
                app.excludedAs === null,
                app.app
              );
            },
          })
        : detailOf({
            ...given,
            close,
            node,
            ...(node.id === "computer" &&
              overview &&
              (overview.satellite ?? null) === null && {
                onAddComputer: () => {
                  selected = SATELLITE_ID;
                  panelSeen = "";
                  draw();
                },
              }),
            ...(isInApp &&
              node.id !== "memory" &&
              node.id !== "ai" &&
              node.id !== "backup" && {
                onMoreSettings: () => {
                  close();
                  tellHost({ kind: "open_settings", node: node.id });
                },
              }),
            openScreen,
            primaryHostComputer: overview?.computer.hostComputer,
            satelliteHostComputer: overview?.satellite?.hostComputer,
            satelliteState: overview?.satellite?.state,
            work,
          })
    ).filter(Boolean)
  );
  panel.scrollTop = scroll;
  if (hadFocus) {
    const controls = /** @type {HTMLElement[]} */ ([
      ...panel.querySelectorAll("button, input, select"),
    ]);
    (controls.at(Math.max(at, 0)) ?? controls.at(0))?.focus({
      preventScroll: true,
    });
  }
}

/** Leaves the open node: what its last press came to has been read. One that ends while its node is closed waits for him. */
function leave() {
  if (selected !== undefined && works.get(selected)?.busy === undefined) {
    works.delete(selected);
  }
  selected = undefined;
  importing = undefined;
  screen = undefined;
}

/** @param {string} id */
function open(id) {
  if (selected !== id) {
    leave();
    selected = id;
  }
  draw();
  panel.scrollTop = 0;
  /** @type {HTMLElement | null} */ (panel.querySelector(".close"))?.focus({
    preventScroll: true,
  });
}

function close() {
  const was = selected;
  leave();
  draw();
  if (was !== undefined) {
    map.buttonOf(was)?.focus({ preventScroll: true });
  }
}

/** @param {Promise<Blob>} contents */
async function writeClipboard(contents) {
  await navigator.clipboard.write([
    new ClipboardItem({ "text/plain": contents }),
  ]);
}

/** @param {string} [name] Connected Mac receiving an app link. */
async function copySatelliteLink(name) {
  const isAppLink = name !== undefined;
  const done = { canPressAgain: true, isAppLink };
  if (isInApp) {
    works.set(SATELLITE_ID, {
      ...done,
      note: `On ${computerName()}, click the L in the menu bar, then Add a computer.`,
    });
    draw();
    return;
  }
  const item = isAppLink ? "link" : "key";
  works.set(SATELLITE_ID, { busy: `Making ${item}…`, isAppLink });
  draw();
  const path = isAppLink
    ? "/overview/satellite/app-link"
    : "/overview/satellite/pair-link";
  let problem = `Life couldn’t make a ${item} right now.`;
  const contents = post(path, {}).then((answer) => {
    const value = /** @type {{ key?: string, link?: string }} */ (answer)[item];
    if (typeof value !== "string" || value === "") {
      if (!isAppLink) {
        problem =
          "Turn on outside access first so your other Mac can reach this one.";
      }
      throw new Error(problem);
    }
    return new Blob([value], { type: "text/plain" });
  });
  // WebKit needs the write during the click. A refusal can arrive before the POST finishes.
  const [made, copied] = await Promise.allSettled([
    contents,
    writeClipboard(contents),
  ]);
  if (made.status === "rejected") {
    works.set(SATELLITE_ID, { ...done, problem });
  } else if (copied.status === "rejected") {
    works.set(SATELLITE_ID, {
      ...done,
      problem: `Life made a ${item} but couldn’t copy it. Click again for a new one.`,
    });
  } else {
    works.set(SATELLITE_ID, {
      ...done,
      note: isAppLink
        ? `Copied. Now open Life on ${name} and click Paste link.`
        : "Copied. Works once, for 5 minutes.",
    });
  }
  draw();
}

/** @param {{ paused?: boolean, photos?: boolean, screenWords?: boolean }} patch */
async function toggleSatelliteCollect(patch) {
  works.set(SATELLITE_ID, { busy: "Saving…" });
  draw();
  try {
    await post("/overview/satellite/collect", patch);
    works.delete(SATELLITE_ID);
    await read();
  } catch {
    works.set(SATELLITE_ID, {
      canPressAgain: true,
      problem: "Life couldn’t save this right now.",
    });
    draw();
  }
}

/** @param {string} name */
async function disconnectSatellite(name) {
  const ok = await askFirst({
    button: "Disconnect",
    title: `Disconnect ${name}?`,
    words:
      "Its photos and screen stop coming in. What Life already has stays. A Life app connected there stays connected: remove it in Settings, under Connected apps.",
  });
  if (!ok) {
    return;
  }
  works.set(SATELLITE_ID, { busy: "Disconnecting…" });
  draw();
  try {
    await post("/overview/satellite/disconnect", {});
    works.delete(SATELLITE_ID);
    close();
    await read();
  } catch {
    works.set(SATELLITE_ID, {
      canPressAgain: true,
      problem: "Life couldn’t disconnect right now.",
    });
    draw();
  }
}

/** @param {string} id */
function pick(id) {
  if (selected === id) {
    close();
  } else {
    open(id);
  }
}

/** @param {string | undefined} layer undefined for the map @param {() => void} [onDone] */
function showActivity(layer, onDone) {
  const isSettingsOpen =
    settingsView !== null && settingsView.el.hidden === false;
  const changed =
    activity.el.hidden !== (layer === undefined) ||
    (layer !== undefined && isSettingsOpen);
  const apply = () => {
    activity.el.hidden = layer === undefined;
    if (layer !== undefined) {
      if (settingsView) {
        settingsView.el.hidden = true;
      }
      leave();
      tellHost({ kind: "surface", surface: "activity" });
      activity.show(layer);
    } else if (!settingsView || settingsView.el.hidden === true) {
      tellHost({ kind: "surface", surface: "other" });
    }
    drawNow();
    onDone?.();
  };
  if (changed) {
    transition(apply);
  } else {
    apply();
  }
}

/** @param {boolean} isOpen @param {() => void} [onDone] */
function showSettings(isOpen, onDone) {
  if (!settingsView) {
    return;
  }
  const changed =
    settingsView.el.hidden !== !isOpen ||
    (isOpen && activity.el.hidden === false);
  const apply = () => {
    settingsView.el.hidden = !isOpen;
    if (isOpen) {
      activity.el.hidden = true;
      leave();
      tellHost({ kind: "surface", surface: "settings" });
      settingsView.show();
    } else if (activity.el.hidden === true) {
      tellHost({ kind: "surface", surface: "other" });
    }
    drawNow();
    onDone?.();
  };
  if (changed) {
    transition(apply);
  } else {
    apply();
  }
}

/** @param {OverviewAction} does */
const busyWordsOf = (does) =>
  does.kind === "retry"
    ? "Starting again…"
    : does.kind === "choose"
      ? "Saving…"
      : does.kind === "continue_import"
        ? "Importing…"
        : "Connecting…";

/** Setup's own page: native SetupWindow on Mac, or setup's page in this window on Windows. @param {string} step */
function showSetup(step) {
  if (nativeHost) {
    tellHost({ kind: "show_setup", step });
    return;
  }
  location.assign(`/#${key}&step=${encodeURIComponent(step)}`);
}

/** Keeps what a press or an import came to on its node. @param {string} id @param {{ note?: string, why?: string }} end */
function endWork(id, { note, why }) {
  if (why !== undefined) {
    works.set(id, { problem: why });
  } else if (note === undefined) {
    works.delete(id);
  } else {
    works.set(id, { note });
  }
}

/** One choice of a control: what asks first is pressed only on his yes. @param {string} id @param {import("./overview-panel.js").Choice} choice */
async function choose(id, { confirm, does }) {
  if (confirm === null || (await askFirst(confirm))) {
    await press(id, does, confirm !== null);
    return;
  }
  // The menu goes back to what is saved.
  panelSeen = "";
  draw();
}

/** Does what the node's one button says, or `does`, of one of its controls. @param {string} id @param {OverviewAction} [does] @param {boolean} [isConfirmed] */
async function press(id, does = nodeOf(id)?.action?.does, isConfirmed = false) {
  if (!does) {
    return;
  }
  if (does.kind === "activity") {
    showActivity(does.layer);
    return;
  }
  if (isInApp) {
    if (does.kind === "page") {
      showSetup(does.page);
      return;
    }
    if (does.kind === "older_chats") {
      tellHost({ kind: "older_chats" });
      return;
    }
    if (does.kind === "import") {
      works.set(id, {
        canPressAgain: true,
        note: `On ${computerName()}, click the L in the menu bar, then Computer overview to import an export.`,
      });
      draw();
      return;
    }
    if (does.kind === "continue_import") {
      works.set(id, {
        canPressAgain: true,
        note: `On ${computerName()}, click the L in the menu bar, then Computer overview to continue this import.`,
      });
      draw();
      return;
    }
    if (does.kind === "import_recordings") {
      works.set(id, {
        canPressAgain: true,
        note: `On ${computerName()}, click the L in the menu bar, then Computer overview to import recordings.`,
      });
      draw();
      return;
    }
    if (does.kind === "retry") {
      works.set(id, {
        canPressAgain: true,
        note: `On ${computerName()}, click the L in the menu bar, then Computer overview.`,
      });
      draw();
      return;
    }
    if (does.kind === "sign_in" && does.with === "google") {
      tellHost({
        account: does.account,
        kind: "sign_in",
        network: "google",
        title: nodeOf(id)?.name ?? "Google",
      });
      return;
    }
  }
  if (does.kind === "import") {
    importing = does.source;
    draw();
    return;
  }
  if (nativeHost) {
    if (does.kind === "permission") {
      tellHost({ kind: "permission", permission: does.permission });
      return;
    }
    if (does.kind === "import_recordings") {
      tellHost({ kind: "import_recordings" });
      return;
    }
    if (does.kind === "sign_in" && does.with !== "google") {
      if (works.get(id)?.busy !== undefined) {
        return;
      }
      const node = nodeOf(id);
      works.set(id, { busy: "Opening…" });
      draw();
      tellHost({
        isDownloadingServer: false,
        kind: "sign_in",
        network: does.with,
        title: node?.name ?? does.with,
      });
      return;
    }
    if (does.kind === "retry") {
      tellHost({ kind: "retry", node: id, part: does.part });
      return;
    }
  }
  // A sign-in left unfinished in his browser never holds the next one up.
  works.get(id)?.stop?.abort();
  const stop = new AbortController();
  works.set(id, {
    busy: busyWordsOf(does),
    canPressAgain: does.kind === "sign_in",
    ...(does.kind === "choose" && { chosen: does }),
    stop,
  });
  draw();
  /** @typedef {{ note?: string, page?: string, why?: string }} Said */
  /** @type {Said} */
  let said;
  try {
    said = /** @type {Said} */ (
      await post(
        `/overview/press${isConfirmed ? "?confirmed" : ""}`,
        does,
        stop.signal
      )
    );
  } catch {
    said = { why: FAILED };
  }
  if (works.get(id)?.stop !== stop) {
    return;
  }
  if (said.page !== undefined) {
    showSetup(said.page);
    return;
  }
  if (does.kind === "choose" && said.why === undefined) {
    // It says "Saving…" until what is saved now has been read.
    await read();
    if (works.get(id)?.stop !== stop) {
      return;
    }
    endWork(id, said);
    draw();
    return;
  }
  endWork(id, said);
  draw();
  void read();
}

/** @param {Partial<import("./overview-screen.js").ScreenState>} change */
function changeScreen(change) {
  if (screen) {
    screen = { ...screen, ...change };
    draw();
  }
}

function openScreen() {
  screen = { forgetting: "idle", isAway: false, readAt: pageNow() };
  draw();
  panel.scrollTop = 0;
  /** @type {HTMLElement | null} */ (panel.querySelector(".close"))?.focus({
    preventScroll: true,
  });
  void readScreen();
}

let screenTurn = 0;
async function readScreen() {
  screenTurn += 1;
  const mine = screenTurn;
  /** @type {import("./overview-screen.js").ScreenToday | undefined} */
  let today;
  try {
    const answer = await call("/overview/screen");
    if (answer.ok) {
      today = /** @type {import("./overview-screen.js").ScreenToday} */ (
        await answer.json()
      );
    }
  } catch {
    // Said below.
  }
  // What he is about to forget stays as he sees it until Life has said how it went.
  if (mine !== screenTurn || screen?.forgetting === "running") {
    return;
  }
  // A read that changed nothing draws nothing: only a new window moves the strip.
  const isSame =
    screen?.today !== undefined &&
    JSON.stringify(today) === JSON.stringify(screen.today);
  changeScreen({
    isAway: today === undefined,
    ...(today && !isSame && { readAt: pageNow(), today }),
  });
}

/** A time, or the same one again to put the marks back. @param {import("./overview-screen.js").Span} span */
function chooseSpan(span) {
  if (!screen?.today) {
    return;
  }
  const isSame = screen.span === span && screen.forgetting !== "done";
  changeScreen({
    forgetting: "idle",
    isLong: false,
    span: isSame ? undefined : span,
    start: isSame ? undefined : startOf(screen.today, span, pageNow()),
  });
}

async function forget() {
  const start = screen?.start;
  if (start === undefined || screen?.forgetting === "running") {
    return;
  }
  changeScreen({ forgetting: "running" });
  let isForgotten = false;
  try {
    // The command counts back from when it starts, a moment after his press.
    const minutes = (pageNow() - start + 3000) / 60_000;
    ({ isForgotten } = /** @type {{ isForgotten: boolean }} */ (
      await post("/overview/screen/forget", {
        minutes: Math.min(1440, Math.max(1, minutes)),
      })
    ));
  } catch {
    // Nothing said whether they are gone.
  }
  changeScreen({ forgetting: isForgotten ? "done" : "unsure" });
  await readScreen();
}

/** Excludes an app by its name, or reads again the one `name` left out. @param {string} name @param {boolean} isExcluded @param {string} saving */
async function exclude(name, isExcluded, saving) {
  changeScreen({ problem: undefined, saving });
  /** @type {{ why?: string }} */
  let said;
  try {
    said = /** @type {{ why?: string }} */ (
      await post("/overview/press", {
        choice: isExcluded ? "excluded" : "read",
        control: `screen-app:${name}`,
        kind: "choose",
      })
    );
  } catch {
    said = { why: FAILED };
  }
  await readScreen();
  changeScreen({ problem: said.why, saving: undefined });
}

/** @param {string} id @returns {ImportStage} */
const stageOf = (id) => imports.get(id) ?? { is: "choosing" };
/** @param {string} id @param {ImportStage} stage */
function setStage(id, stage) {
  imports.set(id, stage);
  draw();
}

/** Says what is in his export. Nothing is read by a model, or kept, before he chooses Import. @param {string} id @param {File} file */
async function look(id, file) {
  const source = importing;
  if (source === undefined) {
    return;
  }
  setStage(id, { is: "looking" });
  try {
    const answer = await call(
      `/overview/export?${new URLSearchParams({ source })}`,
      { body: file, method: "POST" }
    );
    if (!answer.ok) {
      throw new Error(String(answer.status));
    }
    const { id: upload, preview } =
      /** @type {{ id: string, preview: ImportPreview }} */ (
        await answer.json()
      );
    setStage(
      id,
      preview.can === "import"
        ? { file: file.name, found: preview, id: upload, is: "found" }
        : { is: "choosing", why: preview.refused }
    );
  } catch {
    setStage(id, {
      is: "choosing",
      why: "Life couldn’t read this file. Try again.",
    });
  }
}

/** @param {string} id */
async function startImport(id) {
  const stage = stageOf(id);
  if (stage.is !== "found") {
    return;
  }
  setStage(id, { ...stage, is: "reading" });
  /** @typedef {{ isRefused?: boolean, note?: string, why?: string }} End */
  /** @type {End} */
  let end;
  try {
    end = /** @type {End} */ (await post("/overview/import", { id: stage.id }));
  } catch {
    end = { why: "The import stopped. Try again." };
  }
  imports.delete(id);
  if (end.isRefused === true) {
    setStage(id, { is: "choosing", why: end.why ?? FAILED });
    return;
  }
  // Done, or stopped partway: its node says which, with Continue.
  if (selected === id) {
    importing = undefined;
  }
  endWork(id, end);
  draw();
  void read();
}

let turn = 0;
/** The read under way: the poll waits for it, or a host slower than the poll would never be heard. */
let reading = 0;
async function read() {
  turn += 1;
  reading = turn;
  const mine = turn;
  /** @type {Overview | undefined} */
  let fresh;
  let diagnosticsSince;
  try {
    const answer = await call("/status/overview");
    const start = Number(answer.headers.get("Life-Diagnostics-Since"));
    if (Number.isSafeInteger(start) && start > 0) diagnosticsSince = start;
    isRefused = answer.status === 401;
    isNotFound = isInApp && answer.status === 404;
    if (answer.ok) {
      fresh = /** @type {Overview} */ (await answer.json());
    }
  } catch {
    // Counted below.
  }
  if (mine !== turn) {
    return;
  }
  reading = 0;
  followDiagnostics(diagnosticsSince);
  if (!fresh) {
    failures += 1;
    draw();
    return;
  }
  failures = 0;
  const before = new Map(
    isFollowing ? overview?.sources.map((n) => [n.id, n.arrived]) : []
  );
  isFollowing = true;
  overview = fresh;
  if (selected !== SATELLITE_ID && !nodeOf(selected)) {
    selected = undefined;
    importing = undefined;
  }
  draw();
  for (const { arrived, id } of fresh.sources) {
    const was = before.get(id);
    if (was !== undefined && arrived > was && home.hidden === false) {
      map.arrive(id);
    }
  }
}

/** A backup's key he hasn't saved comes before anything here: one can be made long after he left setup. */
async function giveWayToKey() {
  if (isInApp) {
    return;
  }
  try {
    const answer = await call("/overview/key-unsaved");
    if (!answer.ok) {
      return;
    }
    const { isKeyUnsaved } = /** @type {{ isKeyUnsaved: boolean }} */ (
      await answer.json()
    );
    if (isKeyUnsaved) {
      showSetup("backup");
    }
  } catch {
    // Asked again at the next read.
  }
}

/** @type {ReturnType<typeof setInterval> | undefined} */
let polling;
let isHostSeen = true;
function follow() {
  clearInterval(polling);
  if (document.visibilityState === "hidden" || !isHostSeen) {
    // What arrives while nobody looks doesn't move all at once later.
    isFollowing = false;
    return;
  }
  const tick = () => {
    void giveWayToKey();
    if (reading === 0) {
      void read();
    }
    if (screen) {
      void readScreen();
    }
    if (activity.el.hidden === false) {
      void activity.refresh();
    }
  };
  tick();
  polling = setInterval(tick, READ_EVERY_MS);
}
document.addEventListener("visibilitychange", follow);
window.addEventListener("life:seen", (event) => {
  isHostSeen = Boolean(/** @type {CustomEvent<boolean>} */ (event).detail);
  if (isHostSeen && isInApp) {
    let cleared = false;
    for (const [id, work] of works) {
      if (work.busy === "Opening…") {
        works.delete(id);
        cleared = true;
      }
    }
    if (cleared) {
      draw();
    }
  }
  follow();
});
window.addEventListener("life:refresh", () => {
  void read();
});
window.addEventListener("life:open-panel", (event) => {
  const id = /** @type {CustomEvent<string>} */ (event).detail;
  if (id === "satellite") {
    selected = SATELLITE_ID;
    panelSeen = "";
    draw();
  }
});
if (initialPanel === "satellite") {
  selected = SATELLITE_ID;
}
window.addEventListener("life:sign-in-stage", (event) => {
  const detail =
    /** @type {CustomEvent<{ label?: string, network?: string } | null>} */ (
      event
    ).detail;
  const id = detail?.network;
  if (typeof id !== "string" || id === "") {
    return;
  }
  if (typeof detail?.label === "string" && detail.label !== "") {
    works.set(id, { busy: detail.label });
  } else {
    works.delete(id);
    void read();
  }
  draw();
});
window.addEventListener("life:close-overlay", () => {
  if (activity.el.hidden === false) {
    showActivity(undefined, () => openActivity.focus());
  } else if (screen) {
    screen = undefined;
    draw();
  } else if (selected !== undefined) {
    close();
  }
});
window.addEventListener("life:leading-button", (event) => {
  const shown = /** @type {CustomEvent<boolean>} */ (event).detail === true;
  document.documentElement.classList.toggle("has-leading-button", shown);
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || document.querySelector("dialog[open]")) {
    return;
  }
  if (isInApp) {
    event.preventDefault();
    tellHost({ kind: "escape" });
    return;
  }
  if (settingsView && settingsView.el.hidden === false) {
    if (settingsView.clearSearchIfActive()) {
      event.preventDefault();
    } else {
      showSettings(false, () => openSettings.focus());
    }
  } else if (activity.el.hidden === false) {
    showActivity(undefined, () => openActivity.focus());
  } else if (screen) {
    screen = undefined;
    draw();
  } else if (selected !== undefined) {
    close();
  }
});
// A file let go beside the target never opens in place of the page.
for (const name of ["dragover", "drop"]) {
  document.addEventListener(name, (event) => event.preventDefault());
}
draw();
follow();

export default null;
