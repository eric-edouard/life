// Setup's page on Windows: the Mac's setup window (apps/mac/Sources/LifeApp/SetupWindow.swift), step by step, as the
// approved design draws it (docs/design/2026-11-28-onboarding). It reads the state again every 3 seconds and runs setup's
// helper commands through the supervisor (`POST /run`, allowlisted there): a step whose answer is known is skipped, and every
// answer is one command, one settings write or one page in his browser.

import {
  AGENTS,
  createCodexActions,
  isAgentRows,
  isAgentStep,
  parsedOf,
} from "./setup-agents.js";
import {
  json,
  READ_TIMEOUT_MS,
  readJson,
  reportStep,
  runCommand,
  SLOW_READ_TIMEOUT_MS,
} from "./setup-run.js";
import {
  aiCommand,
  aiIntegration,
  aiPicks,
  creditsDone,
  enterPair,
  notePhoneOnPairStep,
  FAR,
  hasEnabledSources,
  integrationWithId,
  isFinished,
  LANGS,
  live,
  memoryLanguage,
  nextStep,
  OPENROUTER_CREDITS,
  phoneOriginProblem,
  picked,
  provider,
  S as setupState,
  STEPS,
  savedStepOf,
  sources,
  started,
  stepAt,
  stepNow,
} from "./setup-state.js";
import {
  createClaudeLines,
  createStepsUI,
  elapsedOf,
  pageNow,
  progressOf,
  speechStatusOf,
  runFlowSteps,
  stepAnswerOf,
} from "./setup-steps.js";
import { whatsappPanel, whatsappSetup } from "./setup-whatsapp.js";

/**
 * @typedef {{ path: string, name?: string }} SetupFolder
 * @typedef {{ abort: AbortController | null, label: string, since: number }} SetupBusy
 * @typedef {{ running?: boolean, at?: number, lines?: { controller?: AbortController }[], cancellable?: boolean, done?: boolean, why?: string }} SetupFlow
 * @typedef {{ speechJob?: {id:string, model:string, state:string, since:number, line:string}, owner?: { name?: string, email?: string, phone?: string }, phonePaired?: boolean, phonePairProblem?: string, started?: boolean, setup?: { aiPicks?: { id: string }[] } }} SetupApp
 * @typedef {{ speech?: boolean | { model?: string, recheck?: string }, model?: string, recheck?: string }} SetupComputer
 * @typedef {{ id: string, state?: string, group?: string, isHiddenInSetup?: boolean }} SetupIntegration
 * @typedef {{ sources?: string[], backup?: unknown, voice?: { transcriber?: string }, connector?: { origin?: string } }} SetupSettings
 * @typedef {{ address?: string | null, name?: string | null, canChange?: boolean, pendingName?: string | null, refused?: string | null, customPick?: string | boolean | null, renewFailed?: string | null }} SetupWeb
 * @typedef {Object} SetupPageState
 * @property {SetupWeb | null} web
 * @property {string} webName
 * @property {string} checkedName
 * @property {string} webMessage
 * @property {string | null} ai
 * @property {SetupApp | null} app
 * @property {string | null} backupKey
 * @property {string} backupWhy
 * @property {boolean} checkedFolders
 * @property {boolean} checkingFolders
 * @property {string} code
 * @property {number} codeTimer
 * @property {SetupComputer | false | null} computer
 * @property {string} current
 * @property {boolean} done
 * @property {boolean} started
 * @property {string} drawn
 * @property {string} email
 * @property {string} explicitStep
 * @property {string} extraGoogle
 * @property {string | null} far
 * @property {{ ai?: SetupFlow, voice?: SetupFlow, voiceDone?: SetupFlow }} flows
 * @property {SetupFolder | null} folder
 * @property {SetupFolder[]} folders
 * @property {boolean} hasBackup
 * @property {SetupIntegration[]} ints
 * @property {string} key
 * @property {Record<string, boolean>} langs
 * @property {string} link
 * @property {string} markSvg
 * @property {string} name
 * @property {boolean} needsAI
 * @property {string} openedUrl
 * @property {string} origin
 * @property {string} originWhy
 * @property {boolean | undefined} pairedAtEntry
 * @property {number} pairSince
 * @property {string} phone
 * @property {Record<string, boolean>} picked
 * @property {Record<string, string | undefined>} rowWhy
 * @property {string} saveWhy
 * @property {SetupSettings} settings
 * @property {string} speechChoice
 * @property {string} speechProgress
 * @property {boolean} voiceKeySet
 * @property {boolean} lost
 * @property {SetupBusy | null} busy
 */

/** @type {SetupPageState} */
const S = setupState;

// MARK: - The supervisor
/** A helper command (`runCommand`); a page it opened in his browser (`open: <url>`) is drawn at once: the supervisor
 * opened it there, and the step says so.
 * @param {string[]} args
 * @param {string | undefined} input
 * @param {((line: string) => void) | undefined} onLine
 * @param {AbortSignal | undefined} signal */
function command(args, input, onLine, signal) {
  // Each command's stream belongs to the page it started on: leaving that page (or the tab) aborts it, so a stream the
  // page no longer shows never holds one of the browser's few connections to this host.
  const own = new AbortController();
  const running = { own, page: shownStep() };
  RUNNING.add(running);
  return runCommand(
    args,
    input,
    (line) => {
      if (line.startsWith("open: ")) {
        S.openedUrl = line.slice(6).trim();
        draw();
      }
      onLine?.(line);
    },
    signal ? AbortSignal.any([signal, own.signal]) : own.signal
  ).finally(() => RUNNING.delete(running));
}
/** The commands whose streams are open, each with the page it started on. */
const RUNNING = new Set();
/** Aborts every open command stream but those of `page` (all of them when `page` is empty: the tab is going). Called on
 * his own moves only (Back, an answer that moves on, Skip, the closing screen, Review, the tab going): a step that
 * changes under a running command (its answer landing in a poll) never cuts it. */
function abortStreamsOutside(page) {
  for (const running of RUNNING) {
    if (running.page === page) {
      continue;
    }
    running.own.abort();
    RUNNING.delete(running);
  }
}
addEventListener("pagehide", () => abortStreamsOutside(""));
const codex = createCodexActions({ command, draw, json, readState, state: S });
/** The whole state a fresh look gives: what `life app` and `life settings` answer (`/app`, `/settings`: read in the page's
 * own process), and the integrations. */
async function readState(quick = false) {
  // Each read lands on its own (each with its own timeout): a slow one never holds the others, and `/app` alone
  // decides whether Life answers and whether his phone paired.
  await Promise.all([
    readJson("/app").then(takeApp),
    readJson("/settings").then((settings) => {
      if (settings) {
        S.settings = settings;
        S.hasBackup = S.settings.backup !== undefined;
      }
    }),
    !quick &&
      readJson("/integrations", SLOW_READ_TIMEOUT_MS).then((integrations) => {
        if (integrations) {
          S.ints = integrations;
        }
      }),
  ]);
}
/** `/app`'s answer, or null when Life didn't answer in time: then the page says Life stopped answering. */
function takeApp(app) {
  S.lost = app === null;
  if (app) {
    S.app = app;
    const { speechJob: job } = /** @type {SetupApp} */ (
      /** @type {unknown} */ (app)
    );
    S.speechProgress = job?.state === "running" ? job.line : "";
    if (
      job?.state === "installed" &&
      S.computer !== null &&
      S.computer !== false &&
      Boolean(S.computer.speech) &&
      typeof S.computer.speech === "object"
    ) {
      Object.assign(S.computer.speech, {
        model: job.model,
        recheck: undefined,
      });
    }
    if (app.owner) {
      if (!S.name && app.owner.name) {
        S.name = app.owner.name;
      }
      if (!S.email && app.owner.email) {
        S.email = app.owner.email;
      }
      if (!S.phone && app.owner.phone) {
        S.phone = app.owner.phone;
      }
    }
    watchPhone();
  }
}

function go(by) {
  const all = live();
  const at = Math.max(0, Math.min(all.length - 1, stepAt() + by));
  S.current = by === 1 ? nextStep() : (all[at] ?? "pair");
  abortStreamsOutside(S.current);
  S.explicitStep = "";
  sessionStorage.removeItem("explicitStep");
  sessionStorage.setItem("step", S.current);
  reportStep(stepNow());
  if (S.current === "langs") {
    readVoiceKey().then(draw);
  } else if (S.current === "pair") {
    enterPair(S.app);
  } else if (S.current === "backup") {
    readFolders();
  }
  draw();
}

// MARK: - Drawing

const stepContext = {
  aiIntegration,
  aiPicks,
  FAR,
  hasEnabledSources,
  integrationWithId,
  LANGS,
  phoneOriginProblem,
  picked,
  provider,
  S,
  sources,
};
const STEPS_UI = createStepsUI(stepContext);
const whatsapp = whatsappSetup(draw, () => shownStep() === "sources");
/** The one cream answer at the foot, or none while the step has nothing to answer. */
const answer = () => stepAnswerOf(shownStep(), stepContext);
/** The page shown: the closing screen once setup is done, else the step he is on. */
const shownStep = () => (S.done ? "done" : stepNow());
/** What the page shows: the step, Back, the dots and the one answer. */
function draw() {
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
  if (entering && step === "address") {
    S.web = null;
    S.webName = "";
    S.webMessage = "";
    S.checkedName = "";
    readWebStatus()
      .then(draw)
      .catch(() => {
        S.webMessage = "Life couldn’t read the address.";
        draw();
      });
  }
  if (entering && step === "agents") {
    void loadAccounts();
  }
  if (entering && step === "sources") {
    void whatsapp.poll();
  }
  const chat = step === "sources" ? whatsappPanel(whatsapp.view) : "";
  patch(
    body,
    STEPS_UI[step]() + chat + speechStatusOf(S.app?.speechJob),
    entering
  );
  if (chat) {
    whatsapp.wire(body);
  }
  fillProgress();
  tick();
  const dots = document.querySelector("#dots");
  dots.hidden = S.done;
  const all = live();
  const dotsHtml = all
    .map((_step, i) => `<i class="${i === stepAt() ? "on" : ""}"></i>`)
    .join("");
  if (dots.innerHTML !== dotsHtml) {
    dots.innerHTML = dotsHtml;
  }
  /** @type {HTMLButtonElement} */
  const back = document.querySelector("#back");
  back.hidden =
    stepAt() <= 0 ||
    (stepNow() === "ai" &&
      S.ai === "claude" &&
      S.flows.ai !== undefined &&
      S.flows.ai.running === true);
  back.hidden ||= (Boolean(S.busy) && !canLeaveSources()) || S.done;
  /** @type {HTMLButtonElement} */
  const goButton = document.querySelector("#go");
  const label = answer();
  goButton.hidden = !(label || S.busy);
  if (S.busy) {
    goButton.disabled = true;
    goButton.innerHTML = `<span class="spin"></span>${escHtml(S.busy.label)}<span class="clock" data-since="${S.busy.since}"></span>`;
  } else {
    goButton.disabled = false;
    goButton.textContent = label ?? "";
  }
  /** @type {HTMLButtonElement} */
  const cancel = document.querySelector("#cancel");
  cancel.hidden = S.busy === null || S.busy.abort === null;
  /** @type {HTMLElement} */
  const status = document.querySelector("#status");
  status.hidden = !S.lost;
  status.textContent = S.lost
    ? "Life stopped answering. Right-click the Life icon in the taskbar → Quit Life, then open Life from the Start menu. This page picks up again by itself."
    : "";
  const drawnMark = body.querySelector(".mark");
  if (drawnMark && !drawnMark.firstChild) {
    drawnMark.innerHTML = S.markSvg;
  }
  wire();
  if (stepNow() === "pair" && S.link && !phoneOriginProblem()) {
    showQr();
  }
}
/** The step last drawn: only a new step plays the entrance, never a redraw of the same one. */
let drawnStep = "";
/** Each drawn block's markup as the step drew it (not as the page changed it since: a QR, the mark, a filled bar). */
let drawnSources = [];
let enterTimer = 0;
const escHtml = (text) =>
  String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

/** Draws `html` into `body`. A new step replaces everything and plays its entrance once; a redraw of the same step
 * replaces only the blocks whose markup changed, so nothing else flickers, replays or loses focus. */
function patch(body, html, entering) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const next = [...template.content.children];
  const nextSources = next.map((el) => el.outerHTML);
  const drawn = drawnSources;
  // The entrance is decoration only: it never plays in a hidden tab, and its class goes after 0.7 s whatever the
  // browser did with the animation, so a throttled or frozen timeline can never leave a step invisible.
  if (entering) {
    clearTimeout(enterTimer);
    body.classList.toggle("enter", !document.hidden);
    enterTimer = setTimeout(() => body.classList.remove("enter"), 700);
  }
  if (entering || next.length !== body.children.length) {
    body.replaceChildren(...next);
    drawnSources = nextSources;
    return;
  }
  for (const [i, el] of next.entries()) {
    if (drawn[i] !== nextSources[i]) {
      body.children[i].replaceWith(el);
    }
  }
  drawnSources = nextSources;
}

/** The long step's progress block, filled in place from the latest line: a `(NN%)` line fills the bar to that share,
 * any other line runs it as indeterminate with the line as its label. */
function fillProgress() {
  const block = document.querySelector("#progress");
  if (!block) {
    return;
  }
  const { label, pct } = progressOf(S.speechProgress);
  const longer = /longer than usual/i.test(label);
  block.classList.toggle("slow", longer);
  block.querySelector(".plabel").textContent = label;
  const bar = block.querySelector(".bar");
  /** @type {HTMLElement} */
  const fill = bar.querySelector("i");
  bar.classList.toggle("indet", pct === null);
  fill.style.width = pct === null ? "" : `${pct}%`;
  block.querySelector(".ppct").textContent =
    pct === null ? "" : `${Math.round(pct)}%`;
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
    const htmlEl = /** @type {HTMLElement} */ (el);
    htmlEl.hidden = now < Number(htmlEl.dataset.showAfter);
  }
}

/** An answer that runs a command: the foot says what is running and for how long, the answer can't be pressed twice,
 * and a command that waits on him elsewhere (a browser sign-in) can be cancelled. */
async function busy(label, run, cancellable = false) {
  if (S.busy) {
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

/** The state as one string: what a redraw depends on (the page's and the agents page's), so a poll that changed
 * nothing keeps his focus and his scroll. */
function snapshot() {
  return JSON.stringify([S, AGENTS, whatsapp.view], (key, value) =>
    key === "drawn" ||
    typeof value === "function" ||
    value instanceof AbortController
      ? undefined
      : value
  );
}
/** Every control of the step it draws: each a tap on one command or one answer. */
function wire() {
  const body = document.querySelector("#body");
  /** @type {NodeListOf<HTMLElement>} */
  const all = body.querySelectorAll(
    "[data-accounts],[data-web],[data-agent-add-account],[data-agent-cancel],[data-agent-drop],[data-agent-finish],[data-agent-install],[data-agent-keep],[data-agent-off],[data-agent-leave],[data-agent-remove],[data-agent-stay],[data-agent-on],[data-agent-sign-in],[data-agent-sign-out],[data-agent-update],[data-add-google],[data-pair-later],[data-refresh-folders],[data-review],[data-ai],[data-bk],[data-cancel],[data-code],[data-codex-cancel],[data-codex-model],[data-codex-models],[data-codex-remove],[data-codex-retry],[data-codex-update],[data-copy],[data-far],[data-lang],[data-speech],[data-retry],[data-save-origin],[data-skip],[data-skip-sources],[data-src],[data-voice-openrouter]"
  );
  for (const el of all) {
    el.onclick = () => tap(el);
  }
  const webInput = body.querySelector("#web-name");
  if (webInput instanceof HTMLInputElement) {
    webInput.oninput = () => {
      S.webName = webInput.value;
      S.webMessage = "";
      S.checkedName = "";
      const use = body.querySelector('[data-web="use"]');
      use?.remove();
      const status = body.querySelector('[role="status"]');
      if (status) {
        status.textContent = "";
      }
    };
  }
  const syncGo = () => {
    /** @type {HTMLButtonElement | null} */
    const goButton = document.querySelector("#go");
    if (!goButton) {
      return;
    }
    const label = answer();
    goButton.hidden = !label;
    goButton.textContent = label ?? "";
  };
  /** @type {HTMLInputElement | null} */
  const setupReport = body.querySelector("[data-setup-report]");
  if (setupReport !== null) {
    setupReport.onchange = () =>
      writeSetting("reporting.setup", setupReport.checked).then(draw);
  }
  /** @type {HTMLInputElement | null} */
  const name = body.querySelector("#name");
  if (name !== null) {
    name.oninput = () => {
      S.name = name.value;
      syncGo();
    };
  }
  /** @type {HTMLInputElement | null} */
  const email = body.querySelector("#email");
  if (email !== null) {
    email.oninput = () => {
      S.email = email.value;
    };
  }
  /** @type {HTMLInputElement | null} */
  const phone = body.querySelector("#phone");
  if (phone !== null) {
    phone.oninput = () => {
      S.phone = phone.value;
      syncGo();
    };
  }
  /** @type {HTMLInputElement | null} */
  const extraGoogle = body.querySelector("#extra-google");
  if (extraGoogle !== null) {
    extraGoogle.oninput = () => {
      S.extraGoogle = extraGoogle.value;
    };
  }
  /** @type {HTMLInputElement | null} */
  const origin = body.querySelector("#origin");
  if (origin !== null) {
    origin.oninput = () => {
      S.origin = origin.value;
    };
  }
}

async function readWebStatus() {
  const result = /** @type {{ code: number, out: string }} */ (
    /** @type {unknown} */ (await command(["web-address", "status"]))
  );
  S.web =
    result.code === 0
      ? /** @type {SetupWeb | null} */ (
          /** @type {unknown} */ (json(result.out))
        )
      : null;
  if (S.web === null) {
    S.webMessage = "Life couldn’t read the address. Reopen setup to try again.";
  }
}

function leaveAddress() {
  if (S.explicitStep === "address" && isFinished(S.app)) {
    finish();
  } else {
    go(1);
  }
}
/** @param {string} action */
async function webAction(action) {
  const name = S.webName;
  const random = action === "random";
  if (
    !random &&
    (!/^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/.test(name) || name.includes("--"))
  ) {
    S.webMessage =
      "Use 3 to 30 lowercase letters or digits, with single hyphens between them.";
    return;
  }
  if (action === "use" && S.checkedName !== name) {
    return;
  }
  const hasAddress = (S.web?.address ?? "") !== "";
  if (action === "save" && hasAddress) {
    return;
  }
  const checking = action === "check";
  const op = checking ? "check" : hasAddress ? "change" : "pick";
  const result = /** @type {{ code: number, out: string }} */ (
    /** @type {unknown} */ (
      await command(["web-address", op, ...(random ? [] : [name])])
    )
  );
  const reply =
    /** @type {{ status?: string, suggestions?: string[], done?: string | boolean, waiting?: string | boolean, refused?: string, error?: string } | null} */ (
      /** @type {unknown} */ (json(result.out.trim().split("\n").at(-1) ?? ""))
    );
  S.checkedName = "";
  if (checking && (reply?.status ?? "") !== "") {
    const status = reply?.status ?? "";
    if (status === "free" && S.webName === name) {
      S.checkedName = name;
    }
    S.webMessage =
      S.checkedName !== ""
        ? "Available. Confirm to use this name."
        : `Name unavailable (${status}). ${reply?.suggestions?.join(", ") ?? ""}`;
    return;
  }
  if (!checking) {
    await readWebStatus();
  }
  if (Boolean(reply?.done) || Boolean(reply?.waiting)) {
    S.webMessage = "";
    if (stepNow() === "address") {
      leaveAddress();
    }
    return;
  }
  S.webMessage =
    [reply?.refused, reply?.error].find(
      (value) => typeof value === "string" && value !== ""
    ) ?? "Life couldn’t confirm this name. Try again later.";
}

function tap(el) {
  if (canLeaveSources()) {
    return;
  }
  const data = /** @type {HTMLElement} */ (/** @type {unknown} */ (el)).dataset;
  if (data.web === "open" || data.accounts !== undefined) {
    const step = data.web === "open" ? "address" : "agents";
    S.done = false;
    reportStep(step);
    sessionStorage.removeItem("done");
    S.current = step;
    S.explicitStep = step;
    sessionStorage.setItem("step", step);
    sessionStorage.setItem("explicitStep", step);
    draw();
    return;
  }
  if (data.web !== undefined && data.web !== "") {
    const webAct = data.web;
    void busy("Checking the address…", () => webAction(webAct));
    return;
  }
  if (agentTap(/** @type {HTMLElement} */ (el))) {
    return;
  }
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
    return;
  }
  if (el.dataset.speech) {
    S.speechChoice = el.dataset.speech;
    S.saveWhy = "";
    draw();
    return;
  }
  if (el.dataset.cancel === "ai" && S.ai === "claude") {
    const flow = S.flows.ai;
    if (flow !== undefined) {
      const line = flow.lines?.[flow.at ?? 0];
      line?.controller?.abort();
    }
    return;
  }
  if (codex.isCodexTap(el)) {
    return;
  }
  if (el.dataset.pairLater !== undefined) {
    finish();
    return;
  }
  if (el.dataset.review !== undefined) {
    S.done = false;
    sessionStorage.removeItem("done");
    S.explicitStep = "";
    S.current = "computer";
    abortStreamsOutside("computer");
    sessionStorage.setItem("step", S.current);
    reportStep(stepNow());
    draw();
    return;
  }
  if (el.dataset.addGoogle !== undefined) {
    busy(
      "Finish signing in to Google in your browser…",
      connectAnotherGoogle,
      true
    );
  } else if (el.dataset.ai) {
    pickAi(el.dataset.ai);
  } else if (el.dataset.bk) {
    S.folder = S.folders.find((f) => f.path === el.dataset.bk) ?? null;
    draw();
  } else if (el.dataset.code !== undefined) {
    busy("Making a code…", showCode);
  } else if (el.dataset.copy !== undefined) {
    navigator.clipboard.writeText(S.backupKey ?? "");
  } else if (el.dataset.voiceOpenrouter !== undefined) {
    startVoiceFlow();
  } else if (el.dataset.far) {
    S.far = el.dataset.far;
    draw();
  } else if (el.dataset.lang) {
    if (
      S.langs[el.dataset.lang] &&
      Object.values(S.langs).filter(Boolean).length === 1
    ) {
      return;
    }
    S.langs[el.dataset.lang] = !S.langs[el.dataset.lang];
    draw();
  } else if (el.dataset.retry) {
    runFlow(el.dataset.retry);
  } else if (el.dataset.saveOrigin !== undefined) {
    busy("Saving the address…", saveOrigin);
  } else if (
    /** @type {HTMLElement} */ (el).dataset.refreshFolders !== undefined
  ) {
    void readFolders();
  } else if (
    /** @type {HTMLElement} */ (el).dataset.skipSources !== undefined
  ) {
    S.picked = {};
    S.rowWhy = {};
    go(1);
  } else if (el.dataset.skip !== undefined) {
    go(1);
  } else if (el.dataset.src) {
    toggleSource(el.dataset.src);
  }
}

// MARK: - The steps' answers

const canLeaveSources = () => stepNow() === "sources" && Boolean(S.busy?.abort);

function cancelAnswer() {
  S.busy?.abort?.abort();
  if (canLeaveSources()) {
    S.busy = null;
    S.picked.google = false;
    S.rowWhy.google = "Sign-in stopped. You can connect Google later.";
    draw();
  }
}

document.addEventListener("click", (event) => {
  const button =
    event.target instanceof Element ? event.target.closest("button") : null;
  if (button === null || button.hidden || button.disabled) {
    return;
  }
  if (button.id === "go") {
    answered();
  } else if (button.id === "back") {
    if (canLeaveSources()) {
      cancelAnswer();
    }
    go(-1);
  } else if (button.id === "cancel") {
    cancelAnswer();
  }
});
/** The foot's one answer, by the step it is on. */
async function answered() {
  if (S.busy) {
    return;
  }
  if (S.done) {
    closePage();
    return;
  }
  const id = stepNow();
  switch (id) {
    case "address": {
      if (
        S.web !== null &&
        (S.web.address ?? "") === "" &&
        S.web.customPick !== true &&
        (typeof S.web.customPick !== "string" || S.web.customPick === "")
      ) {
        await busy("Saving the address…", () => webAction("random"));
      } else {
        leaveAddress();
      }
      return;
    }
    case "agents": {
      if (S.app?.started === false) {
        go(-stepAt());
        return;
      }
      finish();
      return;
    }
    case "ai": {
      go(1);
      return;
    }
    case "backup": {
      if (S.backupKey) {
        S.backupKey = null;
        go(1);
        return;
      }
      await busy("Setting up the copy…", startBackup);
      return;
    }
    case "computer": {
      go(1);
      return;
    }
    case "far": {
      if (!hasEnabledSources()) {
        go(1);
        return;
      }
      await busy("Saving…", readFrom);
      return;
    }
    case "langs": {
      await busy("Saving…", startVoice);
      return;
    }
    case "pair": {
      go(-stepAt());
      return;
    }
    case "sources": {
      const fresh = sources().filter(
        (x) => S.picked[x.id] && x.state === "off"
      );
      if (fresh.length > 0) {
        await busy(
          fresh.some((x) => x.id === "google")
            ? "Finish signing in to Google in your browser…"
            : "Connecting…",
          connectAll,
          true
        );
      } else {
        go(1);
      }
      return;
    }
    case "you": {
      go(1);
      break;
    }
    default:
  }
}
/** A ticked source's row, only while it is off: a row that is on shows ticked and stays. */
function toggleSource(id) {
  const x = integrationWithId(id);
  if (x?.state !== "off") {
    return;
  }
  S.rowWhy[String(id)] = undefined;
  S.picked[id] = !S.picked[id];
  draw();
}
/** "Connect": Google's consent first, then every other ticked row becomes a source the helper reads. */
async function connectAll(signal) {
  const on = sources().filter((x) => S.picked[x.id] && x.state === "off");
  const added = [];
  for (const x of on) {
    if (x.id === "google") {
      const email = S.email.trim();
      if (!email) {
        S.rowWhy.google = "Life needs your email address to sign in to Google.";
        return;
      }
      const signedIn = await command(
        ["connect-google", email],
        undefined,
        undefined,
        signal
      );
      if (
        /** @type {AbortSignal | undefined} */ (/** @type {unknown} */ (signal))
          ?.aborted === true
      ) {
        return;
      }
      S.picked.google = false;
      if (signedIn.code !== 0) {
        S.rowWhy.google =
          signedIn.error ||
          "Google sign-in didn’t finish. You can try again later.";
        return;
      }
      S.rowWhy.google = undefined;
      // `connect-google` already enabled gmail, appointmentsCalendar and todoList.
    } else if (x.id.startsWith("source:")) {
      added.push(x.id.slice("source:".length));
    }
  }
  if (added.length > 0) {
    await writeSetting("sources", [
      ...(S.settings.sources ?? []),
      ...added.filter((a) => !(S.settings.sources ?? []).includes(a)),
    ]);
  }
  void readState()
    .then(draw)
    .catch(() => undefined);
}
/** Signs in one more Google account after the first is connected. */
async function connectAnotherGoogle(signal) {
  const address = S.extraGoogle.trim();
  if (!address.includes("@")) {
    S.rowWhy.google = "Enter a Google email address to connect.";
    draw();
    return;
  }
  const signedIn = await command(
    ["connect-google", address],
    undefined,
    undefined,
    signal
  );
  if (
    /** @type {AbortSignal | undefined} */ (/** @type {unknown} */ (signal))
      ?.aborted === true
  ) {
    return;
  }
  if (signedIn.code !== 0) {
    S.rowWhy.google = signedIn.error || "Google sign-in didn't finish.";
    draw();
    return;
  }
  S.rowWhy.google = undefined;
  S.extraGoogle = "";
  void readState()
    .then(draw)
    .catch(() => undefined);
}
/** One setting changed through the helper's gate, which keeps its defaults; what it said when it refused is kept for the step that asked. */
async function writeSetting(key, value) {
  const wrote = await command([
    "settings",
    "set",
    key,
    JSON.stringify(value),
    "--setup",
  ]);
  await readState(true);
  if (wrote.code !== 0) {
    S.saveWhy = wrote.error
      ? `Life couldn't save that: ${wrote.error}`
      : "Life couldn't save that.";
    return false;
  }
  S.saveWhy = "";
  return true;
}
/** "How far back" answered: the day he picked goes into the settings, which the night reads from there on. */
async function readFrom() {
  const from = picked()?.from;
  if (!from) {
    return;
  }
  if (!(await writeSetting("backfillFrom", from))) {
    draw();
    return;
  }
  go(1);
}

async function startVoice() {
  S.saveWhy = "";
  const local =
    S.computer !== null &&
    S.computer !== false &&
    Boolean(S.computer.speech) &&
    S.speechChoice !== "mai";
  const model = S.speechChoice || "ultra";
  const names = JSON.stringify(
    Object.keys(S.langs).filter((name) => S.langs[name])
  );
  const saved = await command([
    "setup-languages",
    names,
    local ? "local" : "mai",
  ]);
  if (saved.code !== 0) {
    S.saveWhy = saved.error || "Life could not save that.";
    draw();
    return;
  }
  const listed = S.settings.sources ?? [];
  if (
    !(
      listed.includes("voice") ||
      (await writeSetting("sources", [...listed, "voice"]))
    )
  ) {
    draw();
    return;
  }
  if (local) {
    const install = await command(["install-speech", model]);
    if (install.code !== 0) {
      S.saveWhy = install.error || "Life could not start speech setup.";
      draw();
      return;
    }
  }
  go(1);
}
// MARK: - Agent accounts

/** Whether an answer's command runs now (the page's `S` declares no shape). */
const isBusyNow = () => Boolean(/** @type {{ busy?: unknown }} */ (S).busy);

/** One ask of his agent accounts on the embedded T3 (`agent-service providers`, the ask on stdin): T3's answer, or
 * null with why in `AGENTS.why`. A failed read (the poll) says why only while no accounts show, so a passing hiccup
 * never sits under healthy rows.
 * @param {Record<string, unknown>} ask
 * @returns {Promise<unknown>} */
async function providersAsk(ask, isRead = false) {
  const out = /** @type {{ code: number, error?: string, out: string }} */ (
    await command(["agent-service", "providers"], JSON.stringify(ask))
  );
  if (out.code !== 0) {
    if (!isRead || AGENTS.rows === undefined) {
      AGENTS.why =
        [out.error, out.out.trim()].find(
          (why) => why !== undefined && why !== ""
        ) ?? "Life could not reach your agents.";
    }
    return null;
  }
  return parsedOf(out.out);
}
/** How many taps on the agents page have asked T3 for a change: a poll's list read before one is older than its answer. */
let agentTaps = 0;

// The helper owns sign-in. Remember only which account this tab asked for, never the URL or code.
/** @param {typeof AGENTS.signIn} flow */
function setSignIn(flow) {
  AGENTS.signIn = flow;
  if (flow) {
    sessionStorage.setItem("signingIn", flow.instanceId);
  } else {
    sessionStorage.removeItem("signingIn");
  }
}

async function loadAccounts() {
  const instanceId = sessionStorage.getItem("signingIn");
  if (instanceId !== null && instanceId !== "" && AGENTS.signIn === undefined) {
    AGENTS.signIn = { instanceId, step: { phase: "starting" } };
    await readAgentSignIn();
  }
  await readAgents(true);
  draw();
}
/** The accounts as T3 lists them now; a sign-in he started ends once T3 says that account is signed in. A poll's list
 * is dropped when a tap asked T3 for a change while it was read, so an older list never overwrites a newer one. */
async function readAgents(isPoll = false) {
  const taps = agentTaps;
  if (isPoll && isBusyNow()) {
    return;
  }
  const rows = await providersAsk({ op: "list" }, true);
  if (!isAgentRows(rows) || (isPoll && taps !== agentTaps)) {
    return;
  }
  // A first list after none could be read (agents were off) clears why; a tap's failure stays.
  if (AGENTS.rows === undefined) {
    AGENTS.why = "";
  }
  AGENTS.rows = rows;
  const flow = AGENTS.signIn;
  if (
    flow !== undefined &&
    rows.some((a) => a.instanceId === flow.instanceId && a.signedIn)
  ) {
    setSignIn(undefined);
  }
}
/** The tab reserved on his Sign in tap (a browser blocks a later open), kept until T3 names the page or the sign-in
 * ends.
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
  if (flow === undefined || isBusyNow()) {
    return;
  }
  const step = await providersAsk(
    { instanceId: flow.instanceId, op: "sign-in-state" },
    true
  );
  // A failed read ends nothing: only a step T3 returned does.
  if (isAgentStep(step) && AGENTS.signIn === flow && !isBusyNow()) {
    showSignIn(flow.instanceId, step);
  }
}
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
  if (isBusyNow()) {
    return true;
  }
  const run = agentRunOf(d);
  if (run === undefined) {
    return true;
  }
  agentTaps += 1;
  busy("Asking your agents…", async () => {
    // A tap starts afresh; what went wrong stays until his next one, never cleared by a read.
    AGENTS.why = "";
    await run();
    await readAgents();
  }).catch(reportAgentTapFailure);
  return true;
}
/** A tap whose ask failed outside T3's answer (the page lost its server): said on the page.
 * @param {unknown} error */
function reportAgentTapFailure(error) {
  AGENTS.why = String(error);
  draw();
}

/** Where a cloud copy could go (`backup folders`), the first one picked. */
async function readFolders() {
  if (S.checkingFolders) {
    return;
  }
  S.checkingFolders = true;
  S.backupWhy = "";
  draw();
  const out = await command(["backup", "folders"]);
  S.checkingFolders = false;
  S.checkedFolders = true;
  if (out.code === 0) {
    S.folders = json(out.out) ?? [];
    S.backupWhy = "";
  } else {
    S.folders = [];
    S.backupWhy =
      "Life couldn’t check your cloud folders. Check drive access and try again.";
  }
  S.folder =
    S.folders.find((f) => f.path === S.folder?.path) ?? S.folders.at(0) ?? null;
  draw();
}
/** "Back up here": the helper mints the key and prints it once; that key is the page's whole body until he saved it. */
async function startBackup() {
  if (!S.folder) {
    go(1);
    return;
  }
  const made = await command(["backup", "start", S.folder.path]);
  if (made.code !== 0) {
    S.saveWhy = made.error || "Life couldn't make its copy there.";
    draw();
    return;
  }
  S.saveWhy = "";
  S.backupKey = made.out.trim();
  S.hasBackup = true;
  draw();
}

// MARK: - The flows (lines that tick themselves)
/** Runs a flow from its current line: each line once, in order, and a failed line stops it until its fix runs it again. */
async function runFlow(id) {
  await runFlowSteps(S.flows[id], {
    before:
      id === "ai" && S.needsAI
        ? async () => {
            const args = aiCommand();
            const begun = args ? await command(args) : { code: -1, error: "" };
            if (begun.code !== 0) {
              return begun.error || "Life couldn't start on this PC.";
            }
            S.needsAI = false;
            await readState();
            return "";
          }
        : undefined,
    draw,
    onStartLine: () => {
      S.openedUrl = "";
    },
  });
  await readState();
  draw();
}
/** Opens `page` in his browser: a flow's sign-in or payment, where his passwords and 1Password are. */
function openPage(page) {
  S.openedUrl = page;
  window.open(page, "_blank", "noreferrer");
}
/** Waits for `test` to hold, reading again every 3 seconds: the credits' balance, then DeepSeek's first word. */
async function waitFor(test, seconds) {
  for (let waited = 0; waited < seconds; waited += 3) {
    await readState();
    if (test()) {
      return true;
    }
    await new Promise((done) => setTimeout(done, 3000));
  }
  return false;
}
function aiLines(choice) {
  if (choice === "codex") {
    return codex.codexLines();
  }
  if (choice === "claude") {
    return createClaudeLines({ command, draw });
  }
  const lines = [];
  if (choice === "openrouter") {
    lines.push(
      {
        fix: "Try again",
        run: async () => (await command(["sign-in", "openrouter"])).code === 0,
        t: "Sign in to OpenRouter, or make an account",
        wait: "Waiting for you to allow Life…",
        why: "You didn't allow Life on OpenRouter.",
      },
      {
        fix: "Open the payment again",
        run: async () => {
          openPage(OPENROUTER_CREDITS);
          return await waitFor(creditsDone, 600);
        },
        t: "Add $10 of credits to start",
        wait: "Waiting for your credits…",
        why: "No credits yet: the payment didn't go through.",
      },
      {
        fix: "Try again",
        run: () => waitFor(() => aiIntegration()?.state === "working", 120),
        t: "A first word with DeepSeek",
        wait: "Asking…",
        why: "DeepSeek didn't answer yet.",
      }
    );
  }
  return lines;
}
/** He picked how Life thinks: the flow's lines, then the command it starts with. A tap while the flow runs changes nothing. */
function pickAi(choice) {
  if (
    (S.flows.ai !== undefined && S.flows.ai.running === true) ||
    aiPicks().every((pick) => pick.id !== choice)
  ) {
    return;
  }
  S.openedUrl = "";
  S.ai = choice;
  S.needsAI = true;
  S.flows.ai = {
    at: 0,
    cancellable: choice === "codex",
    done: false,
    lines: aiLines(choice),
    running: false,
    why: "",
  };
  runFlow("ai");
}
/** "Connect OpenRouter": runs Life's existing OpenRouter sign-in/key flow (`sign-in openrouter`), even on Claude/Codex. */
function startVoiceFlow() {
  S.flows.voice = {
    at: 0,
    done: false,
    lines: [
      {
        fix: "Try again",
        run: async () => {
          const signedIn = await command(["sign-in", "openrouter"]);
          if (signedIn.code !== 0) {
            return false;
          }
          await readVoiceKey();
          return S.voiceKeySet;
        },
        t: "Sign in to OpenRouter, or make an account",
        wait: "Waiting for you to allow Life…",
        why: "You didn't allow Life on OpenRouter.",
      },
    ],
    running: false,
    why: "",
  };
  runFlow("voice");
}
/** What voice says of itself (`life voice status`): whether an OpenRouter key is configured and ready to reuse. */
async function readVoiceKey() {
  const out = await command(["voice", "status"]);
  S.voiceKeySet = json(out.out)?.openRouterKey === true;
  if (S.voiceKeySet) {
    S.flows.voiceDone = {
      at: 1,
      done: true,
      lines: [
        {
          t: "OpenRouter key ready (reusing your existing OpenRouter key)",
          wait: "",
        },
      ],
      running: false,
      why: "",
    };
  }
}

// MARK: - His phone
/** Validates and saves a remote HTTPS connector origin so the phone QR becomes reachable. */
async function saveOrigin() {
  const raw = S.origin.trim();
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    S.originWhy =
      "Enter a full https:// address, like https://life.example.com.";
    draw();
    return;
  }
  if (parsed.protocol !== "https:") {
    S.originWhy =
      "Use a reachable https:// address (not http:// or 127.0.0.1).";
    draw();
    return;
  }
  S.originWhy = "";
  const out = await command([
    "settings",
    "set",
    "connector.origin",
    JSON.stringify(parsed.origin),
    "--setup",
  ]);
  if (out.code !== 0) {
    S.originWhy = out.error || "Life couldn't save that address.";
    draw();
    return;
  }
  S.origin = parsed.origin;
  await readState();
  draw();
}

/** A fresh pairing link (`pair --link`) on his tap: its QR, the code in it, and gone after its 5 minutes. */
async function showCode() {
  if (!started()) {
    return;
  }
  const problem = phoneOriginProblem();
  if (problem) {
    S.saveWhy = problem;
    draw();
    return;
  }
  const out = await command(["pair", "--link"]);
  const link = out.out.trim();
  if (out.code !== 0 || !link) {
    S.saveWhy = out.error || "Life couldn't make a code.";
    draw();
    return;
  }
  S.saveWhy = "";
  // A fresh code starts the wait again: the "Not paired yet" help comes 3 minutes after it.
  S.pairSince = pageNow();
  S.link = link;
  S.code = new URL(link).searchParams.get("code") ?? "";
  draw();
  clearTimeout(S.codeTimer);
  S.codeTimer = setTimeout(hideCode, 300_000);
}

function hideCode() {
  clearTimeout(S.codeTimer);
  S.link = "";
  S.code = "";
  draw();
}
/** The QR itself, drawn by the page's own server (`GET /qr`, behind the key): creams between the squares. */
async function showQr() {
  /** @type {HTMLElement | null} */
  const box = document.querySelector("#qr");
  if (!box || box.firstChild) {
    return;
  }
  const reply = await fetch(`/qr?text=${encodeURIComponent(S.link)}`, {
    headers: { authorization: `Bearer ${S.key}` },
  });
  if (reply.ok) {
    box.innerHTML = await reply.text();
  }
}
/** The pairing step ends the setup: his phone paired, the page shows the closing screen and stays open. */
function watchPhone() {
  // Only once the page entered its step (`start`): `enterPair` must first note a phone paired before he came here
  // (the tray's "Pair an app…" for a second app), or that phone would end the setup at once.
  if (!S.started || stepNow() !== "pair" || S.done) {
    return;
  }
  if (notePhoneOnPairStep(S.app)) {
    finish();
  }
}

/** Setup is over (his phone paired, or he chose to pair later): the closing screen, reported as the `done` step. */
function finish() {
  abortStreamsOutside("done");
  hideCode();
  S.done = true;
  S.explicitStep = "";
  sessionStorage.removeItem("step");
  sessionStorage.removeItem("explicitStep");
  // A reload keeps the closing screen, also when he chose to pair later.
  sessionStorage.setItem("done", "1");
  reportStep("done");
  draw();
}

/** "Done": closes the tab; a tab his browser opened itself cannot be closed by the page, so it says the tab is his to close. */
function closePage() {
  window.close();
  setTimeout(() => {
    const closed = document.querySelector("#closed");
    if (closed && !window.closed) {
      closed.hidden = false;
    }
  }, 300);
}

// MARK: - Reading again, and starting
/** The window opened: what this PC is, drawn at once, then the helper's answers, and a read every 3 seconds after. */
async function start() {
  // Draw the accounts and follow sign-in even if the PC or integration checks stall.
  const accounts = S.explicitStep === "agents";
  if (accounts) {
    S.started = true;
    draw();
    reportStep("agents");
    setTimeout(poll, 3000);
    void readJson("/app")
      .then(takeApp)
      .then(draw)
      .catch(() => undefined);
  }
  // Pairing from the tray needs only the local app and settings. The other checks can take a minute.
  const pairing = S.explicitStep === "pair";
  if (pairing) {
    await readState(true);
    enterPair(S.app);
    S.started = true;
    draw();
  }
  const [computer, drawnMark] = await Promise.all([
    command(
      ["computer"],
      undefined,
      undefined,
      AbortSignal.timeout(READ_TIMEOUT_MS)
    ),
    fetch("/life-l.svg", { signal: AbortSignal.timeout(READ_TIMEOUT_MS) })
      .then((reply) => (reply.ok ? reply.text() : ""))
      .catch(() => ""),
  ]);
  S.markSvg = drawnMark;
  S.computer = computer.code === 0 ? (json(computer.out) ?? false) : false;
  draw();
  reportStep(stepNow());
  if (!pairing && !accounts) {
    await Promise.all([readState(), readVoiceKey()]);
  } else {
    void readVoiceKey()
      .then(draw)
      .catch(() => undefined);
  }
  if (
    S.computer !== null &&
    S.computer !== false &&
    Boolean(S.computer.speech) &&
    typeof S.computer.speech === "object" &&
    S.speechChoice === ""
  ) {
    S.speechChoice =
      S.settings.voice?.transcriber === "mai"
        ? "mai"
        : (S.app?.speechJob?.model ??
          S.computer.speech.model ??
          S.computer.speech.recheck ??
          "ultra");
  }
  if (stepNow() === "backup") {
    await readFolders();
  }
  if (!pairing && stepNow() === "pair") {
    enterPair(S.app);
  }
  // A finished install (the tray's "Set up Life…") opens on the closing screen; "Pair an app…" names its step.
  if (
    !pairing &&
    !accounts &&
    (sessionStorage.getItem("explicitStep") ?? "") === "" &&
    isFinished(S.app)
  ) {
    S.done = true;
  }
  S.started = true;
  draw();
  setInterval(tick, 1000);
  if (!accounts) {
    void poll();
  }
}
/** The state again, one read after another, so a slow read never stacks up behind another. */
async function poll() {
  if (shownStep() === "agents") {
    await readAgentSignIn();
    await readAgents(true);
  } else {
    await readState(shownStep() === "pair");
  }
  if (!(document.activeElement instanceof HTMLInputElement)) {
    draw();
  }
  setTimeout(poll, 3000);
}
/** The key and the step from the page's own address (`/#<key>&step=pair`), then neither in the address bar. */
function takeAddress() {
  const parts = location.hash.slice(1).split("&").filter(Boolean);
  const key = parts[0]?.includes("=") ? "" : (parts[0] ?? "");
  const step = parts.find((p) => p.startsWith("step="))?.slice(5) ?? "";
  if (key) {
    sessionStorage.removeItem("explicitStep");
    sessionStorage.setItem("key", key);
  }
  if (step && STEPS.includes(step)) {
    S.done = false;
    sessionStorage.removeItem("done");
    sessionStorage.setItem("explicitStep", step);
    sessionStorage.setItem("step", step);
  }
  if (location.hash) {
    history.replaceState(null, "", location.pathname);
  }
}

// A browser can reuse this tab for a link whose fragment alone changed.
addEventListener("hashchange", () => {
  if (location.hash) {
    takeAddress();
    location.reload();
  }
});
takeAddress();
S.key = sessionStorage.getItem("key") ?? "";
S.current = savedStepOf(sessionStorage.getItem("step")) ?? "computer";
S.explicitStep = savedStepOf(sessionStorage.getItem("explicitStep")) ?? "";
S.langs[memoryLanguage()] = true;
start();
