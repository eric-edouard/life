// DOM input wiring, footer answer dispatch, progress bar, and clock tick for the Windows setup page (`setup-handlers.js`).

import pageNow from "../page-clock.js";
import {
  hasEnabledSources,
  invalidPhone,
  invalidateYouConfirmation,
  isAnswerOff,
  isBackupSet,
  isKeyUnread,
  needsIdentity,
  picked,
  sources,
  stepAt,
  stepNow,
} from "./setup-state.js";
import { elapsedOf, progressOf } from "./setup-steps.js";

const TAP_SELECTOR =
  "[data-accounts],[data-activity-scan],[data-agent-access],[data-ai-change],[data-approval-answer],[data-approval-continue],[data-defer-ai],[data-check-far],[data-check-pair],[data-clear-phone],[data-edit-details],[data-close-page],[data-copy-text],[data-move-continue],[data-move-discover],[data-move-line],[data-move-list],[data-move-open],[data-move-pick],[data-move-prepare],[data-move-restore],[data-move-resume],[data-move-start-fresh],[data-move-takeover],[data-open-step],[data-openrouter-key-save],[data-reload-qr],[data-retry-computer],[data-retry-report],[data-retry-web],[data-web],[data-agent-add-account],[data-agent-backup-account],[data-agent-backup-back],[data-agent-backup-cancel],[data-agent-backup-clear],[data-agent-backup-confirm],[data-agent-backup-model],[data-agent-backup-open],[data-agent-backup-review],[data-agent-cancel],[data-agent-drop],[data-agent-finish],[data-agent-install],[data-agent-keep],[data-agent-off],[data-agent-leave],[data-agent-remove],[data-agent-stay],[data-agent-on],[data-agent-sign-in],[data-agent-sign-out],[data-agent-update],[data-add-google],[data-ai-cancel-confirm],[data-ai-confirm],[data-check-agents],[data-refresh-folders],[data-resume-ai],[data-review],[data-ai],[data-bk],[data-cancel],[data-code],[data-codex-cancel],[data-codex-model],[data-codex-models],[data-codex-remove],[data-codex-retry],[data-codex-update],[data-copy],[data-far],[data-lang],[data-speech],[data-retry],[data-save-origin],[data-skip],[data-skip-sources],[data-stop-backup],[data-src],[data-voice-openrouter]";

/**
 * @typedef {import("./setup-state.js").SetupPageState} SetupPageState
 * @typedef {typeof import("./setup-agents.js").AGENTS} SetupAgentsState
 * @typedef {{
 *   S: SetupPageState,
 *   abortStreamsOutside: (page: string) => void,
 *   actions: {
 *     cancelAiConfirm: () => void,
 *     changeAiAccount: () => void,
 *     checkPhone: () => Promise<void>,
 *     confirmAi: (choice: string) => void,
 *     disableSource: (id: string) => Promise<void>,
 *     savedKey: () => Promise<void>,
 *     saveOpenRouterKey: () => Promise<void>,
 *     connectAll: (signal?: AbortSignal) => Promise<void>,
 *     connectAnotherGoogle: (signal?: AbortSignal) => Promise<void>,
 *     answerAddress: () => Promise<void>,
 *     answerApproval: (id: string, option: string) => Promise<void>,
 *     continueApproval: (id: string) => Promise<void>,
 *     deferAi: () => Promise<void>,
 *     pickAi: (choice: string) => void,
 *     readBackupCheck: () => Promise<void>,
 *     readFolders: () => Promise<void>,
 *     readFrom: () => Promise<void>,
 *     readVoiceKey: () => Promise<void>,
 *     readWebStatus: () => Promise<void>,
 *     retryComputer: () => Promise<void>,
 *     runFlow: (id: string) => Promise<void>,
 *     saveOrigin: () => Promise<void>,
 *     showCode: () => Promise<void>,
 *     activityScanTap: (action:string) => Promise<void>,
 *     startBackup: () => Promise<void>,
 *     startVoiceFlow: () => void,
 *     stopBackup: () => void,
 *     typeWebName: (raw: string) => void,
 *     webTap: (action: string, name?: string) => void,
 *     writeSetting: (key: string, value: unknown) => Promise<boolean>
 *   },
 *   answer: () => string | null,
 *   bumpAgentTaps: () => void,
 *   busy: (label: string, run: (signal?: AbortSignal) => Promise<void>, cancellable?: boolean) => Promise<void>,
 *   closePage: () => void,
 *   codex: { isCodexTap: (el: HTMLElement) => boolean },
 *   computerScreen: { answered: () => Promise<void> },
 *   command: (args: string[], input?: string) => Promise<{ code: number, error?: string, out: string }>,
 *   draw: () => void,
 *   finish: () => void,
 *   go: (by: number) => void,
 *   saveCursor?: (step: string | null) => Promise<boolean>,
 *   skipApps?: () => void,
 *   retryFar?: () => void,
 *   move?: {
 *     continueAfterRestore: () => Promise<void>,
 *     discover: (extraFolder?: string, opts?: { silent?: boolean }) => Promise<void>,
 *     leaveArrive: () => void,
 *     prepare: () => Promise<void>,
 *     restore: (takeover?: boolean) => Promise<void>,
 *     resume: () => Promise<void>,
 *     showList: () => void,
 *     stop: () => void,
 *     syncPoll: () => void
 *   },
 *   providersAsk: (ask: Record<string, unknown>, isRead?: boolean) => Promise<unknown>,
 *   readApp: () => Promise<void>,
 *   readAgents: (isPoll?: boolean) => Promise<void>,
 *   readState: (quick?: boolean) => Promise<void>,
 *   setSignIn: (flow: SetupAgentsState["signIn"]) => void,
 *   waitForDiscovery: () => Promise<void> | undefined,
 *   startVoice: () => Promise<void>,
 * }} SetupHandlersCtx
 * @typedef {{
 *   S: SetupPageState,
 *   actions: SetupHandlersCtx["actions"],
 *   answer: () => string | null,
 *   busy: SetupHandlersCtx["busy"],
 *   closePage: () => void,
 *   computerScreen: SetupHandlersCtx["computerScreen"],
 *   draw: () => void,
 *   finish: () => void,
 *   go: (by: number) => void,
 *   move: SetupHandlersCtx["move"],
 *   readAgents: (isPoll?: boolean) => Promise<void>,
 *   readState: (quick?: boolean) => Promise<void>,
 *   saveReporting: (wanted: boolean) => Promise<void>,
 *   startComputer: () => Promise<void>,
 *   startVoice: () => Promise<void>,
 *   tap: (el: HTMLElement) => void,
 *   waitForDiscovery: () => Promise<void> | undefined
 * }} SetupHandlersWireCtx
 */

/** @param {SetupHandlersWireCtx} ctx */
export function createWireAndAnswerHandlers(ctx) {
  const {
    S,
    actions,
    answer,
    busy,
    closePage,
    draw,
    finish,
    go,
    readAgents,
    readState,
    saveReporting,
    startComputer,
    startVoice,
    tap,
  } = ctx;

  /** @param {HTMLInputElement} input @param {string} buttonSelector */
  function submitOnEnter(input, buttonSelector) {
    input.onkeydown = (event) => {
      if (
        event.key !== "Enter" ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        S.busy !== null
      ) {
        return;
      }
      const button = document.querySelector(buttonSelector);
      if (
        button instanceof HTMLButtonElement &&
        button.hidden === false &&
        !button.disabled
      ) {
        event.preventDefault();
        button.click();
      }
    };
  }

  /** @param {HTMLElement} body */
  function wireWebInput(body) {
    const restore = body.querySelector("[data-move-restore]");
    const syncRestore = () => {
      if (restore instanceof HTMLButtonElement) {
        restore.disabled =
          S.lost === true ||
          !(S.moveFolder ?? "").trim() ||
          !(S.moveKey ?? "").trim();
      }
    };
    const moveFolderInput = body.querySelector("[data-move-folder-input]");
    if (moveFolderInput instanceof HTMLInputElement) {
      // patch() can reuse an edited input when the original tile is selected again.
      const folder = S.moveFolder ?? moveFolderInput.value;
      if (moveFolderInput.value !== folder) moveFolderInput.value = folder;
      const warning = body.querySelector("[data-move-active-elsewhere]");
      if (warning instanceof HTMLElement) warning.hidden = false;
      const originalFolder = folder.trim();
      if (folder !== "") S.moveFolder = folder;
      syncRestore();
      moveFolderInput.oninput = () => {
        const changed = moveFolderInput.value.trim() !== originalFolder;
        if (changed && S.moveErrorCode === "active_elsewhere") {
          S.moveErrorCode = "";
          S.moveError = "";
        }
        if (warning instanceof HTMLElement) warning.hidden = changed;
        S.moveFolder = moveFolderInput.value;
        syncRestore();
      };
    }
    const moveKeyInput = body.querySelector("[data-move-key-input]");
    if (moveKeyInput instanceof HTMLInputElement) {
      moveKeyInput.oninput = () => {
        S.moveKey = moveKeyInput.value;
        syncRestore();
      };
    }
    const openRouterKeyInput = body.querySelector(
      "[data-openrouter-key-input]"
    );
    if (openRouterKeyInput instanceof HTMLInputElement) {
      openRouterKeyInput.oninput = () => {
        S.openRouterKey = openRouterKeyInput.value;
        const btn = body.querySelector("[data-openrouter-key-save]");
        if (btn instanceof HTMLButtonElement) {
          btn.disabled =
            S.savingOpenRouterKey === true ||
            openRouterKeyInput.value.trim().length === 0;
        }
      };
    }
    const webInput = body.querySelector("#web-name");
    if (!(webInput instanceof HTMLInputElement)) {
      return;
    }
    // Set here and not in the markup, so a redraw while he types never replaces the field.
    const show = () => {
      if (webInput.value !== S.webName) {
        webInput.value = S.webName;
      }
    };
    show();
    webInput.oninput = () => {
      actions.typeWebName(webInput.value);
      show();
    };
    submitOnEnter(webInput, "#go");
  }

  /** ArrowUp/ArrowDown/ArrowLeft/ArrowRight navigation between radio `.opt` cards in a `role="radiogroup"`.
   * @param {HTMLElement} body */
  function wireRadioGroups(body) {
    for (const group of body.querySelectorAll('[role="radiogroup"]')) {
      if (!(group instanceof HTMLElement)) {
        continue;
      }
      group.onkeydown = (event) => {
        if (
          !["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(
            event.key
          )
        ) {
          return;
        }
        const radios = [
          ...group.querySelectorAll('.opt[role="radio"]:not(:disabled)'),
        ].filter((el) => el instanceof HTMLButtonElement);
        const current =
          event.target instanceof Element
            ? event.target.closest('.opt[role="radio"]')
            : null;
        const at =
          current instanceof HTMLButtonElement ? radios.indexOf(current) : -1;
        if (at === -1 || radios.length < 2) {
          return;
        }
        event.preventDefault();
        const step =
          event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
        const nextIndex = (at + step + radios.length) % radios.length;
        radios[nextIndex]?.click();
        const updated = [
          ...body.querySelectorAll(
            '[role="radiogroup"] .opt[role="radio"]:not(:disabled)'
          ),
        ][nextIndex];
        if (updated instanceof HTMLElement) {
          updated.focus();
        }
      };
    }
  }

  /** Every control of the step it draws: each a tap on one command or one answer. */
  function wire() {
    /** @type {HTMLElement | null} */
    const body = document.querySelector("#body");
    if (body === null) {
      return;
    }
    /** @type {NodeListOf<HTMLElement>} */
    const all = body.querySelectorAll(TAP_SELECTOR);
    for (const el of all) {
      el.onclick = () => tap(el);
    }
    wireWebInput(body);
    wireRadioGroups(body);
    const syncGo = () => {
      /** @type {HTMLButtonElement | null} */
      const goButton = document.querySelector("#go");
      if (goButton === null) {
        return;
      }
      const label = answer();
      goButton.hidden = label === null || label === "";
      goButton.disabled = isAnswerOff();
      goButton.textContent = label ?? "";
    };
    /** @type {HTMLInputElement | null} */
    const draftReplies = body.querySelector("[data-draft-replies]");
    if (draftReplies !== null) {
      draftReplies.onchange = () => {
        S.draftReplies = draftReplies.checked;
      };
    }
    /** @type {HTMLInputElement | null} */
    const setupReport = body.querySelector("[data-setup-report]");
    if (setupReport !== null) {
      setupReport.onchange = () => {
        void saveReporting(setupReport.checked);
      };
    }
    /** @type {HTMLInputElement | null} */
    const name = body.querySelector("#name");
    if (name !== null) {
      name.oninput = () => {
        S.name = name.value;
        invalidateYouConfirmation();
        syncGo();
      };
      submitOnEnter(name, "#go");
    }
    /** @type {HTMLInputElement | null} */
    const email = body.querySelector("#email");
    if (email !== null) {
      email.oninput = () => {
        S.email = email.value;
        invalidateYouConfirmation();
      };
      submitOnEnter(email, "#go");
    }
    /** @type {HTMLInputElement | null} */
    const phone = body.querySelector("#phone");
    if (phone !== null) {
      phone.oninput = () => {
        S.phone = phone.value;
        invalidateYouConfirmation();
        const bad = invalidPhone(S.phone);
        phone.setAttribute("aria-invalid", bad ? "true" : "false");
        /** @type {HTMLElement | null} */
        const why = body.querySelector("#phone-why");
        if (why !== null) {
          why.hidden = !bad;
        }
        syncGo();
      };
      submitOnEnter(phone, "#go");
    }
    /** @type {HTMLInputElement | null} */
    const extraGoogle = body.querySelector("#extra-google");
    if (extraGoogle !== null) {
      extraGoogle.oninput = () => {
        S.extraGoogle = extraGoogle.value;
      };
      submitOnEnter(extraGoogle, "[data-add-google]");
    }
    /** @type {HTMLInputElement | null} */
    const origin = body.querySelector("#origin");
    if (origin !== null) {
      origin.oninput = () => {
        S.origin = origin.value;
      };
      submitOnEnter(origin, "[data-save-origin]");
    }
  }

  /** Cancel stops Google's sign-in alone: the foot stays busy until the other ticked sources are saved. */
  function cancelAnswer() {
    const abort = S.busy?.abort ?? null;
    const isGoogle = stepNow() === "sources" && abort !== null;
    abort?.abort();
    if (isGoogle) {
      S.rowWhy.google = "Sign-in stopped. You can connect Google later.";
      draw();
    }
  }

  async function answerSources() {
    const list = /** @type {{ id: string, state: string }[]} */ (sources());
    const fresh = list.filter((x) => S.picked[x.id] && x.state === "off");
    if (fresh.length === 0) {
      go(1);
      return;
    }
    await busy(
      fresh.some((x) => x.id === "google")
        ? "Finish signing in to Google in your browser…"
        : "Connecting…",
      actions.connectAll,
      true
    );
  }

  /** @type {Record<string, (() => void | Promise<void>) | undefined>} */
  const STEP_ANSWER_HANDLERS = {
    address: () => actions.answerAddress(),
    agents: async () => {
      S.confirmingDeepSeek = false;
      if (S.app?.started === false) {
        go(-stepAt());
        return;
      }
      if (S.returnStep !== "") {
        const backTo = S.returnStep;
        S.returnStep = "";
        if (backTo === "move") {
          ctx.move?.showList();
          return;
        }
        S.explicitStep = backTo;
        S.current = backTo;
        sessionStorage.setItem("explicitStep", backTo);
        sessionStorage.setItem("step", backTo);
        await readState();
        await readAgents();
        draw();
        return;
      }
      finish();
    },
    ai: () => {
      if (S.confirmingDeepSeek === true) {
        if (S.app?.started === false) {
          S.confirmingDeepSeek = false;
          S.pendingAi = "openrouter";
          if (S.agentAccess !== null) {
            actions.confirmAi("openrouter");
          } else {
            draw();
          }
        } else {
          actions.confirmAi("openrouter");
        }
      } else if (S.app?.started === false && S.flows.ai === undefined) {
        if (S.agentAccess !== null && S.pendingAi !== null) {
          actions.confirmAi(S.pendingAi);
        }
      } else {
        go(1);
      }
    },
    backup: async () => {
      if (S.backupKey !== null && S.backupKey !== "") {
        await busy("Saving…", actions.savedKey);
        return;
      }
      if (isKeyUnread(S)) {
        return;
      }
      if (isBackupSet(S)) {
        go(1);
        return;
      }
      await busy("Setting up the copy…", actions.startBackup);
      // No key to save: a phone keeps it.
      if (stepNow() === "backup" && isBackupSet(S)) {
        go(1);
      }
    },
    computer: async () => {
      const lookup = ctx.waitForDiscovery();
      if (lookup !== undefined) {
        await busy("Looking for a Life backup…", () => lookup);
      }
      if (
        stepNow() === "computer" &&
        answer() !== null &&
        !S.done &&
        !isAnswerOff()
      ) {
        void startComputer();
      }
    },
    computer_screen: () => ctx.computerScreen.answered(),
    far: async () => {
      if (hasEnabledSources() !== true) {
        go(1);
        return;
      }
      if (picked() === null) {
        return;
      }
      await busy("Saving…", actions.readFrom);
    },
    langs: () => busy("Saving…", startVoice),
    pair: () => go(-stepAt()),
    sources: answerSources,
    identity: () => go(1),
  };

  /** The foot's one answer, by the step it is on. */
  async function answered() {
    if (S.busy !== null) {
      return;
    }
    if (S.done) {
      if (S.app?.phonePaired === true) closePage();
      else window.location.assign("/overview");
      return;
    }
    const rawStep = /** @type {unknown} */ (
      needsIdentity() ? "identity" : stepNow()
    );
    if (typeof rawStep === "string") {
      await STEP_ANSWER_HANDLERS[rawStep]?.();
    }
  }

  /** The long step's progress block, filled in place from the latest line: a `(NN%)` line fills the bar to that share,
   * any other line runs it as indeterminate with the line as its label. */
  function fillProgress() {
    const block = document.querySelector("#progress");
    if (block === null) {
      return;
    }
    const { label, pct } = progressOf(S.speechProgress);
    const longer = /longer than usual/i.test(label);
    block.classList.toggle("slow", longer);
    const labelEl = block.querySelector(".plabel");
    if (labelEl !== null) {
      labelEl.textContent = label;
    }
    const bar = block.querySelector(".bar");
    if (bar !== null) {
      bar.classList.toggle("indet", pct === null);
      /** @type {HTMLElement | null} */
      const fill = bar.querySelector("i");
      if (fill !== null) {
        fill.style.width = pct === null ? "" : `${pct}%`;
      }
    }
    const pctEl = block.querySelector(".ppct");
    if (pctEl !== null) {
      pctEl.textContent = pct === null ? "" : `${Math.round(pct)}%`;
    }
  }

  /** Every second: each clock on the page shows how long its step has run, and a note held for a long wait shows once
   * its time comes. Nothing is redrawn. */
  function tick() {
    const now = pageNow();
    for (const el of document.querySelectorAll("[data-since]")) {
      el.textContent = elapsedOf(
        now - Number(/** @type {HTMLElement} */ (el).dataset.since)
      );
    }
    for (const el of document.querySelectorAll("[data-show-after]")) {
      /** @type {HTMLElement} */ (el).hidden =
        now < Number(/** @type {HTMLElement} */ (el).dataset.showAfter);
    }
  }

  return { answered, cancelAnswer, fillProgress, tick, wire };
}

export default null;
