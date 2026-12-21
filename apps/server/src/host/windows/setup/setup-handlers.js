// DOM wiring, click/answer dispatch, and agent-account tap handlers for the Windows setup page (`setup.js`).

import { AGENTS, isAgentStep } from "./setup-agents.js";
import { readJson, reportStep } from "./setup-run.js";
import {
  hasEnabledSources,
  integrationWithId,
  sources,
  stepAt,
  stepNow,
} from "./setup-state.js";
import { elapsedOf, pageNow, progressOf } from "./setup-steps.js";

/**
 * @typedef {{
 *   ai: string | null,
 *   app: { speechJob?: { id: string }, started?: boolean } | null,
 *   backupKey: string | null,
 *   busy: { abort: AbortController | null, label: string, since: number } | null,
 *   checkedName: string,
 *   current: string,
 *   done: boolean,
 *   email: string,
 *   explicitStep: string,
 *   extraGoogle: string,
 *   far: string | null,
 *   flows: Record<string, { at?: number, lines?: { controller?: AbortController }[] } | undefined>,
 *   folder: { path: string } | null,
 *   folders: { path: string }[],
 *   langs: Record<string, boolean>,
 *   name: string,
 *   origin: string,
 *   phone: string,
 *   picked: Record<string, boolean>,
 *   rowWhy: Record<string, string | undefined>,
 *   saveWhy: string,
 *   speechChoice: string,
 *   speechProgress: string,
 *   web: { address?: string | null, customPick?: string | boolean | null } | null,
 *   webMessage: string,
 *   webName: string
 * }} SetupHandlersState
 * @typedef {{
 *   S: SetupHandlersState,
 *   abortStreamsOutside: (page: string) => void,
 *   actions: {
 *     connectAll: (signal?: AbortSignal) => Promise<void>,
 *     connectAnotherGoogle: (signal?: AbortSignal) => Promise<void>,
 *     leaveAddress: () => void,
 *     pickAi: (choice: string) => void,
 *     readFolders: () => Promise<void>,
 *     readFrom: () => Promise<void>,
 *     runFlow: (id: string) => Promise<void>,
 *     saveOrigin: () => Promise<void>,
 *     showCode: () => Promise<void>,
 *     startBackup: () => Promise<void>,
 *     startVoiceFlow: () => void,
 *     webAction: (action: string) => Promise<void>,
 *     writeSetting: (key: string, value: unknown) => Promise<boolean>
 *   },
 *   answer: () => string | null,
 *   bumpAgentTaps: () => void,
 *   busy: (label: string, run: (signal?: AbortSignal) => Promise<void>, cancellable?: boolean) => Promise<void>,
 *   closePage: () => void,
 *   codex: { isCodexTap: (el: HTMLElement) => boolean },
 *   command: (args: string[], input?: string) => Promise<{ code: number, error?: string, out: string }>,
 *   draw: () => void,
 *   finish: () => void,
 *   go: (by: number) => void,
 *   providersAsk: (ask: Record<string, unknown>, isRead?: boolean) => Promise<unknown>,
 *   readAgents: (isPoll?: boolean) => Promise<void>,
 *   setSignIn: (flow: typeof AGENTS.signIn) => void,
 *   startVoice: () => Promise<void>,
 *   takeApp: (app: unknown) => void
 * }} SetupHandlersCtx
 */

const TAP_SELECTOR =
  "[data-accounts],[data-web],[data-agent-add-account],[data-agent-cancel],[data-agent-drop],[data-agent-finish],[data-agent-install],[data-agent-keep],[data-agent-off],[data-agent-leave],[data-agent-remove],[data-agent-stay],[data-agent-on],[data-agent-sign-in],[data-agent-sign-out],[data-agent-update],[data-add-google],[data-pair-later],[data-refresh-folders],[data-review],[data-ai],[data-bk],[data-cancel],[data-code],[data-codex-cancel],[data-codex-model],[data-codex-models],[data-codex-remove],[data-codex-retry],[data-codex-update],[data-copy],[data-far],[data-lang],[data-speech],[data-retry],[data-save-origin],[data-skip],[data-skip-sources],[data-src],[data-voice-openrouter]";

/** Each plain control's T3 ask, by the data attribute its chip carries. */
const PLAIN_AGENT_TAPS = [
  ["agentAddAccount", "add-account"],
  ["agentOn", "enable"],
  ["agentOff", "disable"],
  ["agentInstall", "install"],
  ["agentLeave", "sign-out"],
  ["agentDrop", "remove-account"],
  ["agentUpdate", "update"],
];

/** @param {unknown} rawCtx */
export function createSetupHandlers(rawCtx) {
  const ctx = /** @type {SetupHandlersCtx} */ (rawCtx);
  const {
    S,
    abortStreamsOutside,
    actions,
    answer,
    bumpAgentTaps,
    busy,
    closePage,
    codex,
    command,
    draw,
    finish,
    go,
    providersAsk,
    readAgents,
    setSignIn,
    startVoice,
    takeApp,
  } = ctx;

  const canLeaveSources = () =>
    stepNow() === "sources" && S.busy !== null && S.busy.abort !== null;

  /** The tab reserved on his Sign in tap (a browser blocks a later open), kept until T3 names the page or the sign-in ends.
   * @type {Window | null} */
  let signInTab = null;

  const closeSignInTab = () => {
    signInTab?.close();
    signInTab = null;
  };

  /** A sign-in's step from T3: its page opened in the reserved tab, kept until it ends; the tab closed when the sign-in
   * ends or goes on with no page to show.
   * @param {string} instanceId
   * @param {unknown} step */
  function showSignIn(instanceId, step) {
    if (!isAgentStep(step)) {
      setSignIn(undefined);
      closeSignInTab();
      return;
    }
    const isOver = ["idle", "succeeded", "cancelled", "failed"].includes(
      step.phase
    );
    if (step.phase === "failed" || step.phase === "idle") {
      AGENTS.why =
        step.message !== undefined && step.message !== ""
          ? step.message
          : "Sign-in ended. Choose Sign in again to get a new code.";
    }
    if (!isOver && step.url !== undefined && signInTab !== null) {
      signInTab.location.href = step.url;
      signInTab = null;
    } else if (isOver || step.phase !== "starting") {
      closeSignInTab();
    }
    setSignIn(isOver ? undefined : { instanceId, step });
    draw();
  }

  /** A running sign-in's state from T3, read on the page's poll: its page or code once T3 has it. */
  async function readAgentSignIn() {
    const flow = AGENTS.signIn;
    if (flow === undefined || S.busy !== null) {
      return;
    }
    const step = await providersAsk(
      { instanceId: flow.instanceId, op: "sign-in-state" },
      true
    );
    // A failed read ends nothing: only a step T3 returned does.
    if (isAgentStep(step) && AGENTS.signIn === flow && ctx.S.busy === null) {
      showSignIn(flow.instanceId, step);
    }
  }

  /** @param {NonNullable<typeof AGENTS.signIn>} flow */
  function buildAgentFinishRun(flow) {
    /** @type {HTMLInputElement | null} */
    const paste = document.querySelector("#agent-paste");
    /** @type {NodeListOf<HTMLInputElement>} */
    const fields = document.querySelectorAll("[data-agent-field]");
    const values = Object.fromEntries(
      [...fields].map((f) => [f.dataset.agentField ?? "", f.value])
    );
    const pasted = paste === null ? "" : paste.value.trim();
    if (fields.length === 0 && pasted === "") {
      paste?.focus();
      return undefined;
    }
    return async () => {
      const step = await providersAsk({
        flowId: flow.step.flowId,
        instanceId: flow.instanceId,
        op: "finish-sign-in",
        ...(fields.length > 0
          ? { interactionId: flow.step.interactionId, values }
          : { callback: pasted }),
      });
      // A refused answer (a wrong paste) ends nothing: T3's sign-in still waits for the right one.
      if (isAgentStep(step)) {
        showSignIn(flow.instanceId, step);
      }
    };
  }

  /** What a tap on the agents page asks of T3, or undefined when it asks nothing (or isn't the page's).
   * @param {DOMStringMap} d
   * @returns {(() => Promise<unknown>) | undefined} */
  function agentRunOf(d) {
    const flow = AGENTS.signIn;
    const signInId = d.agentSignIn;
    if (signInId !== undefined) {
      closeSignInTab();
      signInTab = window.open("", "_blank");
      if (signInTab !== null) {
        signInTab.opener = null;
      }
      return async () =>
        showSignIn(
          signInId,
          await providersAsk({ instanceId: signInId, op: "sign-in" })
        );
    }
    if (d.agentFinish !== undefined && flow !== undefined) {
      return buildAgentFinishRun(flow);
    }
    if (d.agentCancel !== undefined && flow !== undefined) {
      return async () => {
        setSignIn(undefined);
        closeSignInTab();
        if (flow.step.flowId !== undefined) {
          await providersAsk({
            flowId: flow.step.flowId,
            instanceId: flow.instanceId,
            op: "cancel-sign-in",
          });
        }
      };
    }
    const plain = PLAIN_AGENT_TAPS.find(([key]) => d[key] !== undefined);
    if (plain === undefined) {
      return undefined;
    }
    const [key, op] = plain;
    AGENTS.signingOut = undefined;
    AGENTS.removing = undefined;
    return () => providersAsk({ instanceId: d[key], op });
  }

  /** A tap whose ask failed outside T3's answer (the page lost its server): said on the page.
   * @param {unknown} error */
  function reportAgentTapFailure(error) {
    AGENTS.why = error instanceof Error ? error.message : String(error);
    draw();
  }

  /** A tap on an agent account's control: one ask of T3, then the accounts read again. Whether the tap was the page's.
   * @param {HTMLElement} el */
  function agentTap(el) {
    const d = el.dataset;
    // Sign out signs him out across this PC, and Remove drops an added account: each asks once, in the row.
    if (d.agentSignOut !== undefined || d.agentStay !== undefined) {
      AGENTS.signingOut = d.agentSignOut;
      draw();
      return true;
    }
    if (d.agentRemove !== undefined || d.agentKeep !== undefined) {
      AGENTS.removing = d.agentRemove;
      draw();
      return true;
    }
    const isAgentControl = Object.keys(d).some((k) => k.startsWith("agent"));
    if (!isAgentControl) {
      return false;
    }
    if (S.busy !== null) {
      return true;
    }
    const run = agentRunOf(d);
    if (run === undefined) {
      return true;
    }
    bumpAgentTaps();
    busy("Asking your agents…", async () => {
      // A tap starts afresh; what went wrong stays until his next one, never cleared by a read.
      AGENTS.why = "";
      await run();
      await readAgents();
    }).catch(reportAgentTapFailure);
    return true;
  }

  /** A ticked source's row, only while it is off: a row that is on shows ticked and stays.
   * @param {string} id */
  function toggleSource(id) {
    const x = /** @type {{ state?: string } | undefined} */ (
      /** @type {unknown} */ (integrationWithId(id))
    );
    if (x?.state !== "off") {
      return;
    }
    S.rowWhy[id] = undefined;
    S.picked[id] = !S.picked[id];
    draw();
  }

  /** @param {string} step */
  function openExplicitStep(step) {
    S.done = false;
    reportStep(step);
    sessionStorage.removeItem("done");
    S.current = step;
    S.explicitStep = step;
    sessionStorage.setItem("step", step);
    sessionStorage.setItem("explicitStep", step);
    draw();
  }

  /** @param {DOMStringMap} data */
  function handleSpeechTap(data) {
    if (data.cancel === "speech" || data.cancel === "retry-speech") {
      const cancelAction = data.cancel;
      const job = S.app?.speechJob;
      if (job !== undefined) {
        void busy("Updating speech…", async () => {
          await command(
            cancelAction === "speech"
              ? ["cancel-speech", job.id]
              : ["retry-speech", job.id]
          );
          takeApp(await readJson("/app"));
        });
      }
      return true;
    }
    if (data.speech !== undefined && data.speech !== "") {
      S.speechChoice = data.speech;
      S.saveWhy = "";
      draw();
      return true;
    }
    return false;
  }

  /** @param {DOMStringMap} data */
  function handleStepControlTap(data) {
    if (data.pairLater !== undefined) {
      finish();
      return true;
    }
    if (data.review !== undefined) {
      S.done = false;
      sessionStorage.removeItem("done");
      S.explicitStep = "";
      S.current = "computer";
      abortStreamsOutside("computer");
      sessionStorage.setItem("step", S.current);
      reportStep(stepNow());
      draw();
      return true;
    }
    if (data.skipSources !== undefined) {
      S.picked = {};
      S.rowWhy = {};
      go(1);
      return true;
    }
    if (data.skip !== undefined) {
      go(1);
      return true;
    }
    return false;
  }

  /** @param {DOMStringMap} data */
  function handleFieldChoiceTap(data) {
    if (data.ai !== undefined && data.ai !== "") {
      actions.pickAi(data.ai);
      return true;
    }
    if (data.bk !== undefined && data.bk !== "") {
      S.folder = S.folders.find((f) => f.path === data.bk) ?? null;
      draw();
      return true;
    }
    if (data.far !== undefined && data.far !== "") {
      S.far = data.far;
      draw();
      return true;
    }
    if (data.lang !== undefined && data.lang !== "") {
      if (
        S.langs[data.lang] &&
        Object.values(S.langs).filter(Boolean).length === 1
      ) {
        return true;
      }
      S.langs[data.lang] = !S.langs[data.lang];
      draw();
      return true;
    }
    if (data.src !== undefined && data.src !== "") {
      toggleSource(data.src);
      return true;
    }
    return false;
  }

  /** @param {DOMStringMap} data */
  function handleActionButtonTap(data) {
    if (data.addGoogle !== undefined) {
      void busy(
        "Finish signing in to Google in your browser…",
        actions.connectAnotherGoogle,
        true
      );
    } else if (data.code !== undefined) {
      void busy("Making a code…", actions.showCode);
    } else if (data.copy !== undefined) {
      void navigator.clipboard.writeText(S.backupKey ?? "");
    } else if (data.voiceOpenrouter !== undefined) {
      actions.startVoiceFlow();
    } else if (data.retry !== undefined && data.retry !== "") {
      void actions.runFlow(data.retry);
    } else if (data.saveOrigin !== undefined) {
      void busy("Saving the address…", actions.saveOrigin);
    } else if (data.refreshFolders !== undefined) {
      void actions.readFolders();
    }
  }

  /** @param {HTMLElement} el */
  function tap(el) {
    if (canLeaveSources()) {
      return;
    }
    const data = el.dataset;
    if (data.web === "open" || data.accounts !== undefined) {
      openExplicitStep(data.web === "open" ? "address" : "agents");
      return;
    }
    if (data.web !== undefined && data.web !== "") {
      const webAct = data.web;
      void busy("Checking the address…", () => actions.webAction(webAct));
      return;
    }
    if (agentTap(el) || handleSpeechTap(data)) {
      return;
    }
    if (data.cancel === "ai" && S.ai === "claude") {
      const flow = S.flows.ai;
      flow?.lines?.[flow.at ?? 0]?.controller?.abort();
      return;
    }
    if (
      codex.isCodexTap(el) ||
      handleStepControlTap(data) ||
      handleFieldChoiceTap(data)
    ) {
      return;
    }
    handleActionButtonTap(data);
  }

  /** @type {WeakMap<Element, Set<string>>} */
  const wiredEvents = new WeakMap();

  /** Attaches `fn` once per `(el, event)` so partial redraws never stack duplicate listeners.
   * @param {Element | null} el
   * @param {string} event
   * @param {EventListener} fn */
  function listenOnce(el, event, fn) {
    if (el === null) {
      return;
    }
    let seen = wiredEvents.get(el);
    if (seen === undefined) {
      seen = new Set();
      wiredEvents.set(el, seen);
    }
    if (seen.has(event)) {
      return;
    }
    seen.add(event);
    el.addEventListener(event, fn);
  }

  /** @param {HTMLElement} body */
  function wireWebInput(body) {
    const webInput = body.querySelector("#web-name");
    if (!(webInput instanceof HTMLInputElement)) {
      return;
    }
    listenOnce(webInput, "input", () => {
      S.webName = webInput.value;
      S.webMessage = "";
      S.checkedName = "";
      body.querySelector('[data-web="use"]')?.remove();
      const status = body.querySelector('[role="status"]');
      if (status !== null) {
        status.textContent = "";
      }
    });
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
      listenOnce(el, "click", () => tap(el));
    }
    wireWebInput(body);
    const syncGo = () => {
      /** @type {HTMLButtonElement | null} */
      const goButton = document.querySelector("#go");
      if (goButton === null) {
        return;
      }
      const label = answer();
      goButton.hidden = label === null || label === "";
      goButton.textContent = label ?? "";
    };
    /** @type {HTMLInputElement | null} */
    const setupReport = body.querySelector("[data-setup-report]");
    if (setupReport !== null) {
      listenOnce(setupReport, "change", () => {
        void actions
          .writeSetting("reporting.setup", setupReport.checked)
          .then(draw);
      });
    }
    /** @type {HTMLInputElement | null} */
    const name = body.querySelector("#name");
    if (name !== null) {
      listenOnce(name, "input", () => {
        S.name = name.value;
        syncGo();
      });
    }
    /** @type {HTMLInputElement | null} */
    const email = body.querySelector("#email");
    if (email !== null) {
      listenOnce(email, "input", () => {
        S.email = email.value;
      });
    }
    /** @type {HTMLInputElement | null} */
    const phone = body.querySelector("#phone");
    if (phone !== null) {
      listenOnce(phone, "input", () => {
        S.phone = phone.value;
        syncGo();
      });
    }
    /** @type {HTMLInputElement | null} */
    const extraGoogle = body.querySelector("#extra-google");
    if (extraGoogle !== null) {
      listenOnce(extraGoogle, "input", () => {
        S.extraGoogle = extraGoogle.value;
      });
    }
    /** @type {HTMLInputElement | null} */
    const origin = body.querySelector("#origin");
    if (origin !== null) {
      listenOnce(origin, "input", () => {
        S.origin = origin.value;
      });
    }
  }

  function cancelAnswer() {
    S.busy?.abort?.abort();
    if (canLeaveSources()) {
      S.busy = null;
      S.picked.google = false;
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
    address: async () => {
      if (
        S.web !== null &&
        (S.web.address ?? "") === "" &&
        S.web.customPick !== true &&
        (typeof S.web.customPick !== "string" || S.web.customPick === "")
      ) {
        await busy("Saving the address…", () => actions.webAction("random"));
      } else {
        actions.leaveAddress();
      }
    },
    agents: () => {
      if (S.app?.started === false) {
        go(-stepAt());
        return;
      }
      finish();
    },
    ai: () => go(1),
    backup: async () => {
      if (S.backupKey !== null && S.backupKey !== "") {
        S.backupKey = null;
        go(1);
        return;
      }
      await busy("Setting up the copy…", actions.startBackup);
    },
    computer: () => go(1),
    far: async () => {
      if (!Boolean(hasEnabledSources())) {
        go(1);
        return;
      }
      await busy("Saving…", actions.readFrom);
    },
    langs: () => busy("Saving…", startVoice),
    pair: () => go(-stepAt()),
    sources: answerSources,
    you: () => go(1),
  };

  /** The foot's one answer, by the step it is on. */
  async function answered() {
    if (S.busy !== null) {
      return;
    }
    if (S.done) {
      closePage();
      return;
    }
    const rawStep = /** @type {unknown} */ (stepNow());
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

  return {
    answered,
    canLeaveSources,
    cancelAnswer,
    fillProgress,
    readAgentSignIn,
    tick,
    wire,
  };
}

export default null;
