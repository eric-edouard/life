// Node actions, confirmations, and satellite link/collect/disconnect flows for the computer overview (`overview.js`).

import { SATELLITE_ID } from "./overview-map.js";
import { askFirst } from "./overview-panel.js";

/** @typedef {import("../../../wire/overview").OverviewAction} OverviewAction */
/** @typedef {import("./overview-panel.js").Choice} Choice */
/** @typedef {import("./overview-panel.js").Work} Work */

export const OVERVIEW_FAILED = "Life couldn’t do this. Try again.";

/** @param {OverviewAction} does */
const busyWordsOf = (does) =>
  does.kind === "retry"
    ? "Starting again…"
    : does.kind === "choose"
      ? "Saving…"
      : does.kind === "continue_import"
        ? "Importing…"
        : "Connecting…";

/** @param {Promise<Blob>} contents */
async function writeClipboard(contents) {
  await navigator.clipboard.write([
    new ClipboardItem({ "text/plain": contents }),
  ]);
}

/**
 * @param {{
 *   close: () => void,
 *   computerName: () => string,
 *   draw: () => void,
 *   isInApp: boolean,
 *   nativeHost: unknown,
 *   nodeOf: (id: string | undefined) => import("../../../wire/overview").OverviewNode | undefined,
 *   post: (path: string, body: unknown, signal?: AbortSignal) => Promise<unknown>,
 *   read: () => Promise<void>,
 *   showActivity: (layer: string | undefined, onDone?: () => void) => void,
 *   showSetup: (step: string) => void,
 *   state: {
 *     importing: string | undefined,
 *     panelSeen: string
 *   },
 *   tellHost: (msg: Record<string, unknown>) => void,
 *   works: Map<string, Work & { stop?: AbortController }>
 * }} ctx
 */
export function createOverviewPress(ctx) {
  const {
    close,
    computerName,
    draw,
    isInApp,
    nativeHost,
    nodeOf,
    post,
    read,
    showActivity,
    showSetup,
    state,
    tellHost,
    works,
  } = ctx;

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
      const value = /** @type {{ key?: string, link?: string }} */ (answer)[
        item
      ];
      if (typeof value !== "string" || value === "") {
        if (!isAppLink) {
          problem =
            "Turn on outside access first so your other computer can reach this one.";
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

  /** One choice of a control: what asks first is pressed only on his yes. @param {string} id @param {Choice} choice */
  async function choose(id, { confirm, does }) {
    if (confirm === null || (await askFirst(confirm))) {
      await press(id, does, confirm !== null);
      return;
    }
    // The menu goes back to what is saved.
    state.panelSeen = "";
    draw();
  }

  /** Does what the node's one button says, or `does`, of one of its controls. @param {string} id @param {OverviewAction} [does] @param {boolean} [isConfirmed] */
  async function press(
    id,
    does = nodeOf(id)?.action?.does,
    isConfirmed = false
  ) {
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
      state.importing = does.source;
      draw();
      return;
    }
    if (nativeHost !== undefined && nativeHost !== null) {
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
      said = { why: OVERVIEW_FAILED };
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

  return {
    choose,
    copySatelliteLink,
    disconnectSatellite,
    endWork,
    press,
    toggleSatelliteCollect,
  };
}

/** Binds window, document, and host bridge events for the computer overview (`overview.js`).
 * @param {{
 *   activity: { el: HTMLElement },
 *   close: () => void,
 *   draw: () => void,
 *   follow: () => void,
 *   isInApp: boolean,
 *   openActivity: HTMLElement,
 *   openSettings: HTMLElement,
 *   read: () => Promise<void>,
 *   setHostSeen: (seen: boolean) => void,
 *   settingsView: { clearSearchIfActive: () => boolean, el: HTMLElement } | null,
 *   showActivity: (layer: string | undefined, onDone?: () => void) => void,
 *   showSettings: (isOpen: boolean, onDone?: () => void) => void,
 *   state: {
 *     panelSeen: string,
 *     screen: import("./overview-screen.js").ScreenState | undefined,
 *     selected: string | undefined
 *   },
 *   tellHost: (msg: Record<string, unknown>) => void,
 *   works: Map<string, Work & { stop?: AbortController }>
 * }} ctx
 */
export function bindOverviewEvents(ctx) {
  const {
    activity,
    close,
    draw,
    follow,
    isInApp,
    openActivity,
    openSettings,
    read,
    setHostSeen,
    settingsView,
    showActivity,
    showSettings,
    state,
    tellHost,
    works,
  } = ctx;

  document.addEventListener("visibilitychange", follow);
  window.addEventListener("life:seen", (event) => {
    const seen = Boolean(/** @type {CustomEvent<boolean>} */ (event).detail);
    setHostSeen(seen);
    if (seen && isInApp) {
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
      state.selected = SATELLITE_ID;
      state.panelSeen = "";
      draw();
    }
  });
  window.addEventListener("life:sign-in-stage", (event) => {
    const info =
      /** @type {CustomEvent<{ label?: string, network?: string } | null>} */ (
        event
      ).detail;
    const id = info?.network;
    if (typeof id !== "string" || id === "") {
      return;
    }
    if (typeof info?.label === "string" && info.label !== "") {
      works.set(id, { busy: info.label });
    } else {
      works.delete(id);
      void read();
    }
    draw();
  });
  window.addEventListener("life:close-overlay", () => {
    if (activity.el.hidden === false) {
      showActivity(undefined, () => openActivity.focus());
    } else if (state.screen) {
      state.screen = undefined;
      draw();
    } else if (state.selected !== undefined) {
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
    } else if (state.screen) {
      state.screen = undefined;
      draw();
    } else if (state.selected !== undefined) {
      close();
    }
  });
  // A file let go beside the target never opens in place of the page.
  for (const name of ["dragover", "drop"]) {
    document.addEventListener(name, (event) => event.preventDefault());
  }
}

export default null;
