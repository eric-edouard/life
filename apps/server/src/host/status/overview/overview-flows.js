// Screen-memory ("Remember the screen") and export-import flows for the computer overview (`overview.js`).

import { followDiagnostics } from "./overview-draw.js";
import { SATELLITE_ID } from "./overview-map.js";
import { OVERVIEW_FAILED } from "./overview-press.js";
import { startOf } from "./overview-screen.js";

/** @typedef {import("../../../wire/overview").Overview} Overview */
/** @typedef {import("../../../wire/overview").ImportPreview} ImportPreview */
/** @typedef {import("./overview-panel.js").ImportStage} ImportStage */
/** @typedef {import("./overview-screen.js").ScreenState} ScreenState */
/** @typedef {import("./overview-screen.js").ScreenToday} ScreenToday */
/** @typedef {import("./overview-screen.js").Span} Span */

const pageNow = () => Math.round(performance.timeOrigin + performance.now());

/**
 * @param {{
 *   call: (path: string, init?: RequestInit) => Promise<Response>,
 *   draw: () => void,
 *   endWork: (id: string, end: { note?: string, why?: string }) => void,
 *   imports: Map<string, ImportStage>,
 *   panel: HTMLElement,
 *   post: (path: string, body: unknown, signal?: AbortSignal) => Promise<unknown>,
 *   read: () => Promise<void>,
 *   state: {
 *     importing: string | undefined,
 *     screen: ScreenState | undefined,
 *     selected: string | undefined
 *   }
 * }} ctx
 */
export function createOverviewFlows(ctx) {
  const { call, draw, endWork, imports, panel, post, read, state } = ctx;

  /** @param {Partial<ScreenState>} change */
  function changeScreen(change) {
    if (state.screen) {
      state.screen = { ...state.screen, ...change };
      draw();
    }
  }

  function openScreen() {
    state.screen = { forgetting: "idle", isAway: false, readAt: pageNow() };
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
    /** @type {ScreenToday | undefined} */
    let today;
    try {
      const answer = await call("/overview/screen");
      if (answer.ok) {
        today = /** @type {ScreenToday} */ (await answer.json());
      }
    } catch {
      // Said below.
    }
    // What he is about to forget stays as he sees it until Life has said how it went.
    if (mine !== screenTurn || state.screen?.forgetting === "running") {
      return;
    }
    // A read that changed nothing draws nothing: only a new window moves the strip.
    const isSame =
      state.screen?.today !== undefined &&
      JSON.stringify(today) === JSON.stringify(state.screen.today);
    changeScreen({
      isAway: today === undefined,
      ...(today && !isSame && { readAt: pageNow(), today }),
    });
  }

  /** A time, or the same one again to put the marks back. @param {Span} span */
  function chooseSpan(span) {
    if (!state.screen?.today) {
      return;
    }
    const isSame =
      state.screen.span === span && state.screen.forgetting !== "done";
    changeScreen({
      forgetting: "idle",
      isLong: false,
      span: isSame ? undefined : span,
      start: isSame ? undefined : startOf(state.screen.today, span, pageNow()),
    });
  }

  async function forget() {
    const start = state.screen?.start;
    if (start === undefined || state.screen?.forgetting === "running") {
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
      said = { why: OVERVIEW_FAILED };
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
    const source = state.importing;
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
      end = /** @type {End} */ (
        await post("/overview/import", { id: stage.id })
      );
    } catch {
      end = { why: "The import stopped. Try again." };
    }
    imports.delete(id);
    if (end.isRefused === true) {
      setStage(id, { is: "choosing", why: end.why ?? OVERVIEW_FAILED });
      return;
    }
    // Done, or stopped partway: its node says which, with Continue.
    if (state.selected === id) {
      state.importing = undefined;
    }
    endWork(id, end);
    draw();
    void read();
  }

  return {
    changeScreen,
    chooseSpan,
    exclude,
    forget,
    look,
    openScreen,
    readScreen,
    setStage,
    stageOf,
    startImport,
  };
}

const READ_EVERY_MS = 5000;

/** Creates the overview status reader and visibility-aware polling loop (`overview.js`).
 * @param {{
 *   activity: { el: HTMLElement, refresh: () => Promise<void> },
 *   call: (path: string, init?: RequestInit) => Promise<Response>,
 *   draw: () => void,
 *   home: HTMLElement,
 *   isInApp: boolean,
 *   map: { arrive: (id: string) => void },
 *   nodeOf: (id: string | undefined) => import("../../../wire/overview").OverviewNode | undefined,
 *   readScreen: () => Promise<void>,
 *   showSetup: (step: string) => void,
 *   state: {
 *     failures: number,
 *     importing: string | undefined,
 *     isFollowing: boolean,
 *     isNotFound: boolean,
 *     isRefused: boolean,
 *     overview: Overview | undefined,
 *     screen: ScreenState | undefined,
 *     selected: string | undefined
 *   }
 * }} ctx
 */
export function createOverviewPoller(ctx) {
  const {
    activity,
    call,
    draw,
    home,
    isInApp,
    map,
    nodeOf,
    readScreen,
    showSetup,
    state,
  } = ctx;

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
      state.isRefused = answer.status === 401;
      state.isNotFound = isInApp && answer.status === 404;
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
      state.failures += 1;
      draw();
      return;
    }
    state.failures = 0;
    const before = new Map(
      state.isFollowing
        ? state.overview?.sources.map((n) => [n.id, n.arrived])
        : []
    );
    state.isFollowing = true;
    state.overview = fresh;
    if (state.selected !== SATELLITE_ID && !nodeOf(state.selected)) {
      state.selected = undefined;
      state.importing = undefined;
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
      state.isFollowing = false;
      return;
    }
    const tick = () => {
      void giveWayToKey();
      if (reading === 0) {
        void read();
      }
      if (state.screen) {
        void readScreen();
      }
      if (activity.el.hidden === false) {
        void activity.refresh();
      }
    };
    tick();
    polling = setInterval(tick, READ_EVERY_MS);
  }

  return {
    follow,
    read,
    setHostSeen: (/** @type {boolean} */ seen) => {
      isHostSeen = seen;
    },
  };
}

export default null;
