// Notice and detail/satellite/import/screen panel rendering for the computer overview (`overview.js`).

import {
  clearUiFailure,
  endNoticeFor,
  h,
  iconOf,
  reportUiFailure,
} from "./overview-draw.js";
import { SATELLITE_ID } from "./overview-map.js";
import {
  controlOf,
  detailOf,
  importOf,
  satellitePanelOf,
} from "./overview-panel.js";
import { askApp, SCREEN_CONTROL, screenOf } from "./overview-screen.js";

/** @typedef {import("../../../wire/overview").Overview} Overview */
/** @typedef {import("../../../wire/overview").OverviewAction} OverviewAction */
/** @typedef {import("../../../wire/overview").OverviewNode} OverviewNode */
/** @typedef {import("./overview-panel.js").Choice} Choice */
/** @typedef {import("./overview-panel.js").ImportStage} ImportStage */
/** @typedef {import("./overview-panel.js").Work} Work */
/** @typedef {import("./overview-screen.js").ScreenState} ScreenState */

/** Reads in a row that fail before it is said: a gateway restarting is not news, and one that never answered yet may
 * still be updating his memory. */
const FAILURES_SHOWN = 4;
const FAILURES_SHOWN_AT_START = 12;
const FAILURES_SHOWN_AT_START_IN_APP = 2;

/** What stands in the map's place while there is nothing to draw.
 * @param {{
 *   computerSentenceStart: () => string,
 *   endNoticeKind: "connected" | "pairLater" | undefined,
 *   failures: number,
 *   isInApp: boolean,
 *   isNotFound: boolean,
 *   isRefused: boolean,
 *   nativeHost: unknown,
 *   overview: Overview | undefined
 * }} ctx
 */
export function noticeNowOf(ctx) {
  const {
    computerSentenceStart,
    endNoticeKind,
    failures,
    isInApp,
    isNotFound,
    isRefused,
    nativeHost,
    overview,
  } = ctx;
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
        title: `${computerSentenceStart()} is no longer paired`,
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
  const reopen =
    nativeHost !== undefined && nativeHost !== null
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

/**
 * Renders the notice section when its key changes; returns the new `noticeSeen` key.
 * @param {HTMLElement} notice
 * @param {ReturnType<typeof noticeNowOf>} said
 * @param {string} noticeSeen
 * @param {{
 *   clearEndNotice: () => void,
 *   endNoticeKind: "connected" | "pairLater" | undefined,
 *   nodeOf: (id: string | undefined) => OverviewNode | undefined,
 *   onRetry: () => void,
 *   showSetup: (step: string) => void,
 *   tellHost: (msg: Record<string, unknown>) => void
 * }} ctx
 */
export function renderNotice(notice, said, noticeSeen, ctx) {
  const {
    clearEndNotice,
    endNoticeKind,
    nodeOf,
    onRetry,
    showSetup,
    tellHost,
  } = ctx;
  const noticeKey = JSON.stringify([said, nodeOf("ai")?.health]);
  if (noticeKey === noticeSeen) {
    return noticeSeen;
  }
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
          ...("showLife" in said
            ? [
                h(
                  "button",
                  {
                    class: "cream",
                    click: clearEndNotice,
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
                      onRetry();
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
  return noticeKey;
}

/**
 * Draws the open node, satellite, import, or screen panel inside `panel`.
 * @param {HTMLElement} panel
 * @param {{
 *   changeScreen: (change: Partial<ScreenState>) => void,
 *   choose: (id: string, choice: Choice) => Promise<void>,
 *   chooseSpan: (span: import("./overview-screen.js").Span) => void,
 *   close: () => void,
 *   computerName: () => string,
 *   copySatelliteLink: (name?: string) => Promise<void>,
 *   disconnectSatellite: (name: string) => Promise<void>,
 *   draw: () => void,
 *   exclude: (name: string, isExcluded: boolean, saving: string) => Promise<void>,
 *   forget: () => Promise<void>,
 *   isInApp: boolean,
 *   look: (id: string, file: File) => Promise<void>,
 *   nodeOf: (id: string | undefined) => OverviewNode | undefined,
 *   openScreen: () => void,
 *   press: (id: string, does?: OverviewAction, isConfirmed?: boolean) => Promise<void>,
 *   setStage: (id: string, stage: ImportStage) => void,
 *   stageOf: (id: string) => ImportStage,
 *   startImport: (id: string) => Promise<void>,
 *   state: {
 *     importing: string | undefined,
 *     overview: Overview | undefined,
 *     panelSeen: string,
 *     screen: ScreenState | undefined,
 *     selected: string | undefined
 *   },
 *   tellHost: (msg: Record<string, unknown>) => void,
 *   toggleSatelliteCollect: (patch: { paused?: boolean, photos?: boolean, screenWords?: boolean }) => Promise<void>,
 *   works: Map<string, Work & { stop?: AbortController }>
 * }} ctx
 */
export function renderPanel(panel, ctx) {
  const {
    changeScreen,
    choose,
    chooseSpan,
    close,
    computerName,
    copySatelliteLink,
    disconnectSatellite,
    draw,
    exclude,
    forget,
    isInApp,
    look,
    nodeOf,
    openScreen,
    press,
    setStage,
    stageOf,
    startImport,
    state,
    tellHost,
    toggleSatelliteCollect,
    works,
  } = ctx;

  // Nothing moves under a question he is answering.
  if (document.querySelector("dialog[open]")) {
    return;
  }
  if (state.selected === SATELLITE_ID && state.overview) {
    const sat = state.overview.satellite ?? null;
    const { stop: _, ...work } = works.get(SATELLITE_ID) ?? {};
    const seen = JSON.stringify(["sat", sat, work]);
    panel.hidden = false;
    if (seen === state.panelSeen) {
      return;
    }
    state.panelSeen = seen;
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
  const node = nodeOf(state.selected);
  panel.hidden = node === undefined;
  if (!node) {
    state.panelSeen = "";
    return;
  }
  const { stop: _, ...work } = works.get(node.id) ?? {};
  const stage = state.importing === undefined ? undefined : stageOf(node.id);
  const under =
    state.screen && node.controls.find((c) => c.id === SCREEN_CONTROL);
  const seen = JSON.stringify([node, work, stage, under && state.screen]);
  if (seen === state.panelSeen) {
    return;
  }
  state.panelSeen = seen;
  const at = [...panel.querySelectorAll("button, input, select")].indexOf(
    /** @type {HTMLElement} */ (document.activeElement)
  );
  const hadFocus = panel.contains(document.activeElement);
  const scroll = panel.scrollTop;
  const given = {
    act: (/** @type {OverviewAction} */ does) => {
      void press(node.id, does);
    },
    choose: (/** @type {Choice} */ choice) => {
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
      : under && state.screen
        ? screenOf({
            back: () => {
              state.screen = undefined;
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
                state.panelSeen = "";
                draw();
                return name === undefined
                  ? undefined
                  : exclude(name, true, name);
              });
            },
            showAll: () => changeScreen({ isLong: true }),
            state: state.screen,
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
              state.overview &&
              (state.overview.satellite ?? null) === null && {
                onAddComputer: () => {
                  state.selected = SATELLITE_ID;
                  state.panelSeen = "";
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
            primaryHostComputer: state.overview?.computer.hostComputer,
            satelliteHostComputer: state.overview?.satellite?.hostComputer,
            satelliteState: state.overview?.satellite?.state,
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

export default null;
