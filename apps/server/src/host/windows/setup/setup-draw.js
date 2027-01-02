// Step rendering, DOM patching, footer sync, and busy-state orchestration for the Windows setup page (`setup.js`).

import { iconOf } from "../../status/overview/overview-draw.js";
import pageNow from "../page-clock.js";
import { fillWebStatus } from "./setup-address.js";
import { effectiveMoveMode } from "./setup-move.js";
import {
  isAlone,
  isAnswerOff,
  isBackupSet,
  isInSourceFlow,
  isKeyUnread,
  phoneOriginProblem,
  progressDotKeyOf,
  progressSteps,
  stepAt,
  stepNow,
} from "./setup-state.js";
import { speechStatusOf } from "./setup-steps.js";

/** The page's controls that work without Life: what he copies, his own typing and closing the page. */
const WORKS_ALONE =
  '[data-copy], [data-copy-text], [data-clear-phone], [data-close-page], [data-activity-scan="back"]';

const escHtml = (text) =>
  String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

/**
 * @typedef {import("./setup-state.js").SetupPageState} SetupPageState
 * @typedef {{
 *   LOST_STATUS_HTML: string,
 *   S: SetupPageState,
 *   STEPS_UI: Record<string, () => string>,
 *   answer: () => string | null,
 *   computerScreen: {
 *     ask: (ask: string) => Promise<void>,
 *     back: () => boolean,
 *     enter: () => Promise<void>,
 *     notNow: () => Promise<void>,
 *     render: () => void,
 *     sync: () => void,
 *     wire: () => void
 *   },
 *   getActions: () => {
 *     enterAddress: () => void,
 *     maybeAutoShowCode: () => void,
 *     readApprovals: () => Promise<void>,
 *     readBackupCheck: () => Promise<void>,
 *     readFolders: () => Promise<void>,
 *     readFrom: () => Promise<void>,
 *     readVoiceKey: () => Promise<void>,
 *     readWebStatus: () => Promise<void>,
 *     showActivityQr: () => void,
 *     showCode: () => Promise<void>,
 *     showQr: () => void,
 *     startBackup: () => Promise<void>,
 *     syncActivityScan: (step: string) => void,
 *     syncAddressPoll: () => void
 *   },
 *   getHandlers: () => {
 *     answered: () => void,
 *     cancelAnswer: () => void,
 *     fillProgress: () => void,
 *     readAgentSignIn: () => Promise<void>,
 *     tick: () => void,
 *     wire: () => void
 *   },
 *   loadAccounts: () => Promise<void>,
 *   messaging: {
 *     refill: (body: HTMLElement) => void,
 *     stop: () => void,
 *     tap: (button: Element) => boolean,
 *     wire: () => void
 *   },
 *   move: {
 *     discover: (extraFolder?: string, opts?: { silent?: boolean }) => Promise<void>,
 *     stop: () => void,
 *     syncPoll: () => void,
 *     wire: () => void
 *   },
 *   patch: (host: HTMLElement, next: string, entering?: boolean) => void,
 *   quietStep: (id?: string) => { answers: () => { isOff?: boolean, skip: string | null } } | undefined,
 *   readAgents: (isPoll?: boolean) => Promise<void>,
 *   readState: (quick?: boolean) => Promise<void>,
 *   shownStep: () => string,
 *   snapshot: () => string,
 *   voice: {
 *     enter: () => void,
 *     render: () => void,
 *     stop: () => void,
 *     sync: () => void,
 *     tap: (button: Element) => boolean,
 *     wire: () => void
 *   },
 *   whatsapp: {
 *     wire: (body: HTMLElement) => void
 *   }
 * }} SetupDrawerCtx
 */

/** Creates the setup page drawer (`draw`, `busy`, `syncContact`, `getDrawnStep`, `getWelcomeDiscovery`).
 * @param {SetupDrawerCtx} ctx */
export function createSetupDrawer(ctx) {
  const {
    LOST_STATUS_HTML,
    S,
    STEPS_UI,
    answer,
    computerScreen,
    getActions,
    getHandlers,
    loadAccounts,
    messaging,
    move,
    patch,
    quietStep,
    readAgents,
    readState,
    shownStep,
    snapshot,
    voice,
    whatsapp,
  } = ctx;

  /** @type {Promise<void> | undefined} */
  let welcomeDiscovery;
  /** The step last drawn: only a new step plays the entrance, never a redraw of the same one. */
  let drawnStep = "";

  function enterDrawnStep(step) {
    const actions = getActions();
    if (step === "address") {
      actions.enterAddress();
    } else if (step === "agents") {
      void loadAccounts();
    } else if (step === "ai" && S.app?.started === true) {
      void readAgents(true).then(draw);
    } else if (step === "backup") {
      void actions.readBackupCheck().then(draw);
    } else if (step === "computer") {
      if (S.app?.started !== true && S.moveSourcesLoaded !== true) {
        welcomeDiscovery = move
          .discover(undefined, { silent: true })
          .finally(() => {
            welcomeDiscovery = undefined;
          });
      }
    } else if (step === "move") {
      if (
        S.started &&
        S.app?.started !== true &&
        S.moveSourcesLoaded !== true
      ) {
        void move.discover();
      }
    } else if (step === "computer_screen") {
      void computerScreen.enter();
    } else if (step === "done") {
      if (S.ints.length === 0) {
        void readState(false).then(draw);
      }
      if (S.app?.started === true) {
        void readAgents(true).then(draw);
        void actions.readBackupCheck().then(draw);
        if (S.app.phonePaired !== true) {
          void actions.readApprovals().then(draw);
        }
      }
      if (S.app?.phonePaired === true) {
        void actions
          .readWebStatus()
          .then(draw)
          .catch(() => undefined);
      }
    } else if (step === "pair") {
      actions.maybeAutoShowCode();
    } else if (step === "voice") {
      voice.enter();
    }
  }

  function syncFooter() {
    const dots = /** @type {HTMLElement} */ (document.querySelector("#dots"));
    const dotsSteps = S.done ? [] : progressSteps();
    const currentIdx = Math.max(
      0,
      dotsSteps.indexOf(progressDotKeyOf(String(stepNow())))
    );
    dots.hidden = S.done || dotsSteps.length <= 1;
    if (!dots.hidden) {
      dots.setAttribute("role", "progressbar");
      dots.setAttribute("aria-valuemin", "1");
      dots.setAttribute("aria-valuemax", String(dotsSteps.length));
      dots.setAttribute("aria-valuenow", String(currentIdx + 1));
      dots.setAttribute(
        "aria-label",
        `Step ${currentIdx + 1} of ${dotsSteps.length}`
      );
    } else {
      dots.removeAttribute("role");
      dots.removeAttribute("aria-valuemin");
      dots.removeAttribute("aria-valuemax");
      dots.removeAttribute("aria-valuenow");
      dots.removeAttribute("aria-label");
    }
    const dotsHtml = dotsSteps
      .map(
        (_step, i) =>
          `<i aria-hidden="true" class="${i === currentIdx ? "on" : ""}"></i>`
      )
      .join("");
    if (dots.innerHTML !== dotsHtml) {
      dots.innerHTML = dotsHtml;
    }
    /** @type {HTMLButtonElement} */
    const back = document.querySelector("#back");
    const claudeRunning =
      stepNow() === "ai" &&
      (S.ai === "claude" || S.ai === "both") &&
      S.flows.ai !== undefined &&
      S.flows.ai.running === true;
    const canBackOnMove =
      shownStep() === "move" &&
      effectiveMoveMode(S) === "arrive" &&
      (S.moveBusy ?? "") === "";
    const backupKeyHeld =
      shownStep() === "backup" &&
      (Boolean(S.backupKey) || isKeyUnread(S) || S.recoveringKey === true);
    back.hidden =
      backupKeyHeld ||
      (!canBackOnMove &&
        ((S.returnStep !== "move" && S.returnStep !== "voice") ||
          Boolean(S.busy) ||
          S.done) &&
        ((shownStep() !== "voice" &&
          !isInSourceFlow() &&
          !(shownStep() === "computer_screen" && (S.screenAt ?? 0) > 0) &&
          ((S.current !== "far" && stepAt() <= 0) ||
            isAlone() ||
            S.explicitStep === "sources")) ||
          (S.app?.started !== true && S.explicitStep === "pair") ||
          claudeRunning ||
          Boolean(S.busy) ||
          S.done));
    /** @type {HTMLButtonElement} */
    const goButton = document.querySelector("#go");
    const label = answer();
    goButton.hidden = (label === null || label === "") && S.busy === null;
    goButton.disabled = isAnswerOff() || quietStep()?.answers().isOff === true;
    if (S.busy) {
      // Built once per answer: a poll that rebuilt it would blank the clock and restart the spinner.
      const key = `${S.busy.since} ${S.busy.label}`;
      if (goButton.dataset.busy !== key || !goButton.querySelector(".clock")) {
        goButton.dataset.busy = key;
        goButton.innerHTML = `<span class="spin"></span>${escHtml(S.busy.label)}<span class="clock" data-since="${S.busy.since}"></span>`;
      }
    } else {
      goButton.textContent = label ?? "";
    }
    /** @type {HTMLButtonElement} */
    const cancel = document.querySelector("#cancel");
    cancel.hidden = S.busy === null || S.busy.abort === null;
    /** @type {HTMLButtonElement} */
    const pairLater = document.querySelector("[data-pair-later]");
    pairLater.hidden =
      shownStep() !== "pair" ||
      S.app?.started !== true ||
      S.pairedAtEntry === true;
    pairLater.disabled = S.checkingPair === true || S.busy !== null;
    /** @type {HTMLButtonElement} */
    const skip = document.querySelector("#skip");
    const quiet = quietStep();
    const isQuiet = quiet !== undefined;
    const skipWords = quiet ? quiet.answers().skip : "Skip for now";
    skip.textContent = skipWords;
    skip.classList.toggle("quiet", isQuiet);
    skip.hidden = isQuiet
      ? skipWords === null || Boolean(S.busy)
      : shownStep() !== "backup" || Boolean(S.backupKey) || isBackupSet(S);
    skip.disabled = S.busy !== null || S.lost === true;
    /** @type {HTMLElement} */
    const status = document.querySelector("#status");
    status.hidden = !S.lost;
    const statusHtml = S.lost ? LOST_STATUS_HTML : "";
    if (status.innerHTML !== statusHtml) {
      status.innerHTML = statusHtml;
    }
  }

  /** The foot, and every control in the step that needs Life: off while it doesn't answer, back on at its next answer. */
  function syncContact() {
    syncFooter();
    const isLost = S.lost === true;
    /** @type {NodeListOf<HTMLButtonElement | HTMLInputElement>} */
    const controls = document.querySelectorAll(
      "#body button, #body [data-setup-report], #body [data-draft-replies]"
    );
    for (const el of controls) {
      if (isLost && !el.disabled && !el.matches(WORKS_ALONE)) {
        el.disabled = true;
        el.dataset.lost = "";
      } else if (!isLost && el.dataset.lost !== undefined) {
        el.disabled = false;
        delete el.dataset.lost;
      }
    }
  }

  /** What the page shows: the step, Back, the dots and the one answer. */
  function draw() {
    const actions = getActions();
    const handlers = getHandlers();
    actions.syncActivityScan(shownStep());
    const now = snapshot();
    if (now === S.drawn) {
      return;
    }
    S.drawn = now;
    /** @type {HTMLElement} */
    const body = document.querySelector("#body");
    const step = shownStep();
    const entering = step !== drawnStep;
    drawnStep = step;
    if (entering) {
      voice.stop();
      messaging.stop();
      move.stop();
      enterDrawnStep(step);
    }
    if (step === "move") {
      move.syncPoll();
    }
    patch(body, STEPS_UI[step]() + speechStatusOf(S.app?.speechJob), entering);
    for (const slot of body.querySelectorAll("[data-glyph]:empty")) {
      if (slot instanceof HTMLElement)
        slot.append(iconOf(slot.dataset.glyph ?? "", 22));
    }
    whatsapp.wire(body);
    messaging.refill(body);
    handlers.fillProgress();
    syncContact();
    handlers.tick();
    const drawnMark = body.querySelector(".mark");
    if (drawnMark && !drawnMark.firstChild) {
      drawnMark.innerHTML = S.markSvg;
    }
    fillWebStatus(body, S);
    handlers.wire();
    if (stepNow() === "pair" && !phoneOriginProblem()) {
      actions.showActivityQr();
      if (S.link) actions.showQr();
    }
    if (entering) {
      const heading = body.querySelector("h2.q");
      if (heading instanceof HTMLElement) {
        heading.setAttribute("tabindex", "-1");
        heading.focus({ preventScroll: true });
      }
    }
  }

  /** An answer that runs a command: the foot says what is running and for how long, the answer can't be pressed twice,
   * and a command that waits on him elsewhere (a browser sign-in) can be cancelled.
   * @param {string} label
   * @param {(signal?: AbortSignal) => Promise<void>} run */
  async function busy(label, run, cancellable = false) {
    if (S.busy !== null) {
      return;
    }
    const abort = cancellable ? new AbortController() : null;
    const operation = { abort, label, since: pageNow() };
    S.busy = operation;
    draw();
    try {
      await run(abort?.signal);
    } finally {
      if (S.busy === operation) {
        S.busy = null;
        draw();
      }
    }
  }

  /** @param {{ go: (by: number) => void, leavePairing: () => Promise<void> }} handlers */
  function wireDocumentClicks({ go, leavePairing }) {
    document.addEventListener("click", (event) => {
      const button =
        event.target instanceof Element ? event.target.closest("button") : null;
      if (button === null || button.hidden !== false || button.disabled) {
        return;
      }
      if (
        (shownStep() === "voice" && voice.tap(button)) ||
        (shownStep() === "messaging" && messaging.tap(button))
      ) {
        return;
      }
      const { screenAsk } = button.dataset;
      if (screenAsk !== undefined) {
        void computerScreen.ask(screenAsk);
      } else if (button.id === "go") {
        getHandlers().answered();
      } else if (button.id === "back") {
        if (shownStep() !== "computer_screen" || !computerScreen.back()) {
          go(-1);
        }
      } else if (button.dataset.pairLater !== undefined) {
        void leavePairing();
      } else if (button.id === "skip") {
        if (shownStep() === "computer_screen") {
          void computerScreen.notNow();
        } else {
          go(1);
        }
      } else if (button.id === "cancel") {
        getHandlers().cancelAnswer();
      } else if (button.dataset.retryConnection !== undefined) {
        void readState(true).then(draw);
      }
    });
  }

  return {
    busy,
    draw,
    getDrawnStep: () => drawnStep,
    getWelcomeDiscovery: () => welcomeDiscovery,
    syncContact,
    wireDocumentClicks,
  };
}

export default null;
