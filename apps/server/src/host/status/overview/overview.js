import { createActivity } from "./overview-activity.js";
import { chip, h } from "./overview-draw.js";
import { createOverviewFlows, createOverviewPoller } from "./overview-flows.js";
import { createMap, SATELLITE_ID } from "./overview-map.js";
import { bindOverviewEvents, createOverviewPress } from "./overview-press.js";
import { noticeNowOf, renderNotice, renderPanel } from "./overview-view.js";

// Shared computer overview for the Mac and Windows host apps: reads the host's answer every five seconds while it can
// be seen, draws it, and passes a button's action back as the host named it. It decides no word, state or button of a
// node (`wire/overview.ts`).

/** @typedef {import("../../../wire/overview").Overview} Overview */
/** @typedef {import("./overview-panel.js").ImportStage} ImportStage */
/** @typedef {import("./overview-panel.js").Work} Work */

/** Optional first-run closing notice handed off from Mac setup (`?end=connected` or `?end=pairLater`),
 * and `?in=app` when hosted inside the paired Mac app's Settings screen. Read before `replaceState`. */
const initialSearch = new URLSearchParams(location.search);
const isInApp = initialSearch.get("in") === "app";
const initialEnd = initialSearch.get("end");
const initialPanel = initialSearch.get("panel");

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

const state = {
  /** @type {"connected" | "pairLater" | undefined} */
  endNoticeKind:
    initialEnd === "connected" || initialEnd === "pairLater"
      ? /** @type {"connected" | "pairLater"} */ (initialEnd)
      : undefined,
  failures: 0,
  /** The source whose export panel stands in place of its node's. @type {string | undefined} */
  importing: undefined,
  /** Whether the last answer is recent enough to tell what arrived since. */
  isFollowing: false,
  isNotFound: false,
  isRefused: false,
  /** @type {Overview | undefined} */
  overview: undefined,
  /** What was drawn last, so a read that changed nothing touches nothing. */
  panelSeen: "",
  /** Today on this PC's screen, while he is one level under "Remember the screen". @type {import("./overview-screen.js").ScreenState | undefined} */
  screen: undefined,
  /** @type {string | undefined} */
  selected: initialPanel === "satellite" ? SATELLITE_ID : undefined,
};
/** @type {Map<string, Work & { stop?: AbortController }>} */
const works = new Map();
/** @type {Map<string, ImportStage>} */
const imports = new Map();

const computerName = () => state.overview?.computer.name ?? "your computer";
const computerSentenceStart = () => {
  const name = computerName();
  return name === "your computer" ? "Your computer" : name;
};
const nodeOf = (/** @type {string | undefined} */ id) =>
  state.overview &&
  [
    state.overview.computer,
    ...state.overview.sources,
    ...state.overview.life,
  ].find((n) => n.id === id);

/** Setup's own page: native SetupWindow on Mac, or setup's page in this window on Windows. @param {string} step */
function showSetup(step) {
  if (nativeHost) {
    tellHost({ kind: "show_setup", step });
    return;
  }
  location.assign(`/#${key}&step=${encodeURIComponent(step)}`);
}

const pressCtrl = createOverviewPress({
  close,
  computerName,
  draw,
  isInApp,
  nativeHost,
  nodeOf,
  post,
  read: () => poller.read(),
  showActivity,
  showSetup,
  state,
  tellHost,
  works,
});

const flows = createOverviewFlows({
  call,
  draw,
  endWork: pressCtrl.endWork,
  imports,
  panel,
  post,
  read: () => poller.read(),
  state,
});

const poller = createOverviewPoller({
  activity,
  call,
  draw,
  home,
  isInApp,
  map,
  nodeOf,
  readScreen: flows.readScreen,
  showSetup,
  state,
});

const noticeNow = () =>
  noticeNowOf({
    computerSentenceStart,
    endNoticeKind: state.endNoticeKind,
    failures: state.failures,
    isInApp,
    isNotFound: state.isNotFound,
    isRefused: state.isRefused,
    nativeHost,
    overview: state.overview,
  });

let topSeen = "";
let noticeSeen = "";
let overlayOpenSeen = false;

function reportOverlayState(isNoticeShown = false) {
  if (!isInApp) {
    return;
  }
  const isOpen =
    !isNoticeShown &&
    (activity.el.hidden === false ||
      state.screen !== undefined ||
      state.selected !== undefined);
  if (isOpen !== overlayOpenSeen) {
    overlayOpenSeen = isOpen;
    tellHost({ kind: "overlay_state", open: isOpen });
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
  noticeSeen = renderNotice(notice, said, noticeSeen, {
    clearEndNotice: () => {
      state.endNoticeKind = undefined;
      draw();
    },
    endNoticeKind: state.endNoticeKind,
    nodeOf,
    onRetry: () => {
      state.failures = 0;
      void poller.read();
    },
    showSetup,
    tellHost,
  });
  if (said || !state.overview) {
    reportOverlayState(said !== undefined);
    return;
  }
  document.title = `${state.overview.headline} · Life`;
  headline.textContent = state.overview.headline;
  detail.textContent = state.overview.detail;
  // The first node that needs him has its button here, until its own panel shows it.
  const needs = nodeOf(state.overview.needsHim ?? undefined);
  const top = needs?.id === state.selected ? undefined : needs;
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
                  void pressCtrl.press(top.id);
                },
                type: "button",
              },
              top.action.words
            ),
          ]
        : [])
    );
  }
  map.draw(state.overview, state.selected);
  renderPanel(panel, {
    ...flows,
    ...pressCtrl,
    close,
    computerName,
    draw,
    isInApp,
    nodeOf,
    state,
    tellHost,
    works,
  });
  reportOverlayState();
}

/** Leaves the open node: what its last press came to has been read. One that ends while its node is closed waits for him. */
function leave() {
  if (
    state.selected !== undefined &&
    works.get(state.selected)?.busy === undefined
  ) {
    works.delete(state.selected);
  }
  state.selected = undefined;
  state.importing = undefined;
  state.screen = undefined;
}

/** @param {string} id */
function open(id) {
  if (state.selected !== id) {
    leave();
    state.selected = id;
  }
  draw();
  panel.scrollTop = 0;
  /** @type {HTMLElement | null} */ (panel.querySelector(".close"))?.focus({
    preventScroll: true,
  });
}

function close() {
  const was = state.selected;
  leave();
  draw();
  if (was !== undefined) {
    map.buttonOf(was)?.focus({ preventScroll: true });
  }
}

/** @param {string} id */
function pick(id) {
  if (state.selected === id) {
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

bindOverviewEvents({
  activity,
  close,
  draw,
  follow: poller.follow,
  isInApp,
  openActivity,
  openSettings,
  read: poller.read,
  setHostSeen: poller.setHostSeen,
  settingsView,
  showActivity,
  showSettings,
  state,
  tellHost,
  works,
});
draw();
poller.follow();

export default null;
