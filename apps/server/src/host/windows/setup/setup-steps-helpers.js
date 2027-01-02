// Pure step answer, flow, progress, and card helpers for the Windows setup page (`setup-steps.js`).

import pageNow from "../page-clock.js";
import { addressAnswerOf } from "./setup-address.js";
import { AGENTS, CANCELLED, esc, mark } from "./setup-agents.js";
import { formatSavedAt } from "./setup-move.js";
import { isBackupSet, isKeyUnread } from "./setup-state.js";

/**
 * @typedef {import("./setup-state.js").ActivityPhone} ActivityPhone
 * @typedef {import("./setup-state.js").ActivityScan} ActivityScan
 * @typedef {import("./setup-state.js").SetupFlowLine} SetupFlowLine
 * @typedef {import("./setup-state.js").SetupPageState} SetupPageState
 * @param {ActivityScan} scan
 * @param {ActivityPhone[]} phones
 */
export function activityScanPage(scan, phones) {
  const back =
    '<button type="button" class="chip" data-activity-scan="back">Back to pairing</button>';
  if (scan.phase === "choose" && scan.choices) {
    const rows = scan.choices
      .map((phone, index) => {
        const connected = formatSavedAt(phone.lastUsedAt);
        return `<button type="button" class="opt" data-activity-scan="${index}"><span><b>iPhone</b><small>${connected === "" ? "Last connection unknown" : `Last connected ${esc(connected)}`}</small></span></button>`;
      })
      .join("");
    return `${mark()}<h2 class="q">Which iPhone?</h2><div class="opts">${rows}</div><div class="chips">${back}</div>`;
  }
  const other = phones.some((phone) => phone.clientId !== scan.clientId)
    ? '<button type="button" class="chip" data-activity-scan="other">Other iPhone</button>'
    : "";
  let body = '<p class="lead" role="status">No code needed</p>';
  if (scan.phase === "loading") {
    body =
      '<div class="num" role="status"><span class="spin"></span>Preparing code…</div>';
  } else if (scan.phase === "ready") {
    body =
      '<p class="lead">On your iPhone, open Life. Go to Settings, Computer, Connection, Lock Screen updates, then scan this code.</p><div class="qrw"><div class="qr" id="activity-qr" role="img" aria-label="Lock Screen updates code"></div><div class="say">Works once, for 5 minutes. Your iPhone stays paired.</div></div>';
  } else if (scan.phase === "expired" || scan.phase === "failed") {
    const expired = scan.phase === "expired";
    body = `<div class="tile"><div class="say" role="status">${expired ? "Code expired." : "Couldn’t load the code."}</div><button type="button" class="chip" data-activity-scan="retry">${expired ? "Show new code" : "Try again"}</button></div>`;
  }
  return `${mark()}<h2 class="q">Lock Screen updates</h2>${body}<div class="chips">${other}${back}</div>`;
}

/** Each Claude attempt owns its command, and the helper alone says when it waited too long. Retry starts on the failed
 * line with a fresh signal.
 * @param {{ command: (args: string[], input?: string, onLine?: (line: string) => void, signal?: AbortSignal) => Promise<{ aborted?: boolean, code: number, error?: string }>, draw: () => void }} ctx */
export const createClaudeLines = ({ command, draw }) => {
  /** @type {SetupFlowLine} */
  const install = {
    fix: "Try again",
    run: () => run(install, ["sign-in", "claude", "install"]),
    t: "Claude Code on this PC",
    wait: "Checking…",
    why: "Life couldn’t install Claude Code.",
  };
  /** @type {SetupFlowLine} */
  const login = {
    fix: "Try again",
    help: "Finish signing in with Claude Pro or Max in your browser. If no tab opens, use the link below when it appears.",
    run: () => run(login, ["sign-in", "claude"]),
    t: "Sign in to Claude",
    wait: "Waiting for Claude…",
    why: "Claude didn’t confirm your sign-in.",
  };
  /** @param {SetupFlowLine} line @param {string[]} args */
  const run = async (line, args) => {
    const controller = new AbortController();
    line.controller = controller;
    draw();
    try {
      const out = await command(
        args,
        undefined,
        (text) => {
          if (text === "installing") {
            install.wait = "Installing…";
            draw();
          } else if (text === "reused" && line === login) {
            login.t = "Using your signed-in Claude account";
            login.wait = "Verified";
            draw();
          }
        },
        controller.signal
      );
      if (controller.signal.aborted || out.aborted === true) {
        return { ok: false, why: CANCELLED };
      }
      const { error } = /** @type {{ error?: string }} */ (out);
      return out.code === 0
        ? { ok: true }
        : {
            ok: false,
            why: error === undefined || error === "" ? line.why : error,
          };
    } finally {
      if (line.controller === controller) {
        line.controller = undefined;
      }
    }
  };
  return [install, login];
};

/** Runs a setup flow's lines in order; sets `flow.done = true` once every line passes so Continue / key fields unlock.
 * @param {{ at: number, cancelled?: boolean, done: boolean, lines: { run?: () => Promise<unknown>, since?: number, why?: string }[], runId?: number, running: boolean, why: string } | undefined} flow
 * @param {{ before?: (() => Promise<string | undefined>) | undefined, draw: () => void, onStartLine?: ((line?: unknown) => void) | undefined }} ctx */
export async function runFlowSteps(flow, { before, draw, onStartLine }) {
  if (!flow || flow.running) {
    return false;
  }
  const runId = (flow.runId ?? 0) + 1;
  flow.runId = runId;
  const isCurrent = () => flow.runId === runId;
  const isCancelled = () => flow.cancelled === true;
  flow.running = true;
  flow.done = false;
  flow.cancelled = false;
  flow.why = "";
  draw();
  if (before) {
    // A cancel can't stop `init` once it runs: it takes effect when the command ended, and no sign-in follows.
    const failed = await before();
    if (!isCurrent()) {
      return false;
    }
    const why = (failed ?? "") === "" && isCancelled() ? CANCELLED : failed;
    if (why !== undefined && why !== "") {
      flow.why = why;
      flow.running = false;
      draw();
      return false;
    }
  }
  while (flow.at < flow.lines.length) {
    const line = flow.lines[flow.at];
    line.since = pageNow();
    onStartLine?.();
    const outcome = await line.run();
    if (!isCurrent()) {
      return false;
    }
    const isOk =
      typeof outcome === "object" && outcome !== null && "ok" in outcome
        ? outcome.ok === true
        : Boolean(outcome);
    if (!isOk) {
      const why =
        typeof outcome === "object" && outcome !== null && "why" in outcome
          ? outcome.why
          : "";
      flow.why = typeof why === "string" && why !== "" ? why : (line.why ?? "");
      flow.running = false;
      draw();
      return false;
    }
    flow.at += 1;
    draw();
  }
  flow.done = true;
  flow.running = false;
  draw();
  return true;
}

/** What connecting would do on Step 5, and what is left to finish once nothing more can be done here.
 * @param {{ id: string, state: string }[]} list
 * @param {Record<string, boolean | undefined>} picked */
export function sourcesAnswerOf(list, picked) {
  const on = list.filter((x) => picked[x.id] === true && x.state === "off");
  const ticked = list.filter((x) => picked[x.id] === true || x.state !== "off");
  if (ticked.length === 0) {
    return "Skip for now";
  }
  if (on.length === 1 && on[0]?.id === "google") {
    return "Connect Google";
  }
  if (on.length > 0) {
    return `Connect ${on.length}`;
  }
  const pending = ticked.filter((x) => x.state !== "working").length;
  return pending > 0 ? `Continue, finish ${pending} later` : "Continue";
}

/** @param {{ FAR: string[], aiIntegration: typeof import("./setup-state.js").aiIntegration,
 * hasEnabledSources: () => boolean, picked: typeof import("./setup-state.js").picked }} ctx */
const farAnswerOf = ({ FAR, aiIntegration, hasEnabledSources, picked }) => {
  if (!hasEnabledSources()) {
    return "Continue";
  }
  const choices = aiIntegration()?.howFarBack?.choices ?? [];
  const at = choices.findIndex((c) => c.from === picked()?.from);
  return at !== -1 ? FAR[at] : null;
};

/** The choices while the picked one is being saved: seen, never pressed.
 * @param {unknown} S */
export const savingLook = (S) =>
  (/** @type {{ busy?: unknown }} */ (S).busy ?? null) === null ? "" : " inert";

/** @param {string[]} words */
export const listOf = (words) =>
  new Intl.ListFormat("en", { type: "conjunction" }).format(words);

/** @param {unknown} raw */
const backupAnswerOf = (raw) => {
  const S = /** @type {{ backupKey?: string | null, folders?: unknown[] }} */ (
    raw
  );
  if ((S.backupKey ?? "") !== "") {
    return "I saved it";
  }
  if (isKeyUnread(S)) {
    return null;
  }
  if (isBackupSet(S)) {
    return "Continue";
  }
  if ((S.folders?.length ?? 0) === 0) {
    return null;
  }
  return "Back up here";
};

/** The ticked languages this PC's own speech doesn't cover.
 * @param {unknown} rawState */
export const cloudOnlyLanguagesOf = (rawState) => {
  const { computer, langs } =
    /** @type {{ computer?: { localLanguages?: string[] } | false | null, langs: Record<string, boolean | undefined> }} */ (
      rawState
    );
  const local =
    computer !== false && computer !== null && computer !== undefined
      ? (computer.localLanguages ?? [])
      : [];
  return Object.keys(langs).filter(
    (name) => langs[name] === true && !local.includes(name)
  );
};

/** Where recordings are transcribed on the choice shown. The mixed one is his own tap, and only while a language he
 * ticked needs it: this PC alone never becomes the cloud.
 * @param {unknown} rawState
 * @returns {"local" | "hybrid" | "mai"} */
export const speechScopeOf = (rawState) => {
  const { computer, isCloudForOthers, speechChoice } =
    /** @type {{ computer?: { speech?: unknown } | false | null, isCloudForOthers?: boolean, speechChoice: string }} */ (
      rawState
    );
  const hasSpeech =
    computer !== false &&
    computer !== null &&
    computer !== undefined &&
    computer.speech !== false &&
    computer.speech !== null &&
    computer.speech !== undefined;
  if (!hasSpeech || speechChoice === "mai") {
    return "mai";
  }
  return isCloudForOthers === true && cloudOnlyLanguagesOf(rawState).length > 0
    ? "hybrid"
    : "local";
};

/** The mixed choice's words: which languages leave this PC, and which stay.
 * @param {unknown} rawState */
export const mixedSpeechHtml = (rawState) => {
  const { computer } =
    /** @type {{ computer: { localLanguages: string[] } }} */ (rawState);
  const list = new Intl.ListFormat("en");
  const named = cloudOnlyLanguagesOf(rawState).filter((l) => l !== "Other");
  const cloud =
    named.length === 0
      ? "Unsupported languages"
      : `${list.format(named)} and other unsupported languages`;
  return `<div class="say"><b>${esc(cloud)}</b> use cloud transcription, even if not selected. <b>${esc(list.format(computer.localLanguages))}</b> stay on this PC.</div><div class="priv">Sent to Microsoft Azure via OpenRouter, charged by use. Audio isn’t normally stored after processing. Vocabulary hints may include names.</div>`;
};

/** @param {SetupPageState} S */
const langsAnswerOf = (S) => {
  if (speechScopeOf(S) === "hybrid") {
    if (!S.voiceKeySet) {
      return null;
    }
    return S.saveWhy !== "" ? "Try again" : "Use local and cloud transcription";
  }
  if (
    S.computer !== false &&
    S.computer !== null &&
    S.computer !== undefined &&
    S.computer.speech !== false &&
    S.computer.speech !== null &&
    S.computer.speech !== undefined &&
    S.speechChoice !== "mai"
  ) {
    if (S.saveWhy !== "") {
      return "Try again";
    }
    if (
      typeof S.computer.speech === "object" &&
      S.speechChoice === S.computer.speech.recheck
    ) {
      return "Check this model";
    }
    return typeof S.computer.speech === "object" &&
      S.speechChoice === S.computer.speech.model
      ? "Use this model"
      : "Install on this PC";
  }
  return S.voiceKeySet ? "Use cloud transcription" : null;
};

/** @param {{ S: SetupPageState, aiIntegration?: () => { state?: string } | undefined }} ctx */
const aiStepAnswerOf = ({ S, aiIntegration }) => {
  if (S.confirmingDeepSeek === true) {
    return "Continue with OpenRouter";
  }
  if (S.flows.ai?.done === true) {
    return "Continue";
  }
  if (S.app?.started === false && S.flows.ai === undefined) {
    if (S.agentAccess === "full") {
      return "Allow Full Access";
    }
    if (S.agentAccess === "ask") {
      return "Ask me first";
    }
    return "Choose one";
  }
  if (
    S.app?.started === true &&
    S.flows.ai?.running !== true &&
    (S.needsAI !== true || S.keepsAI === true || !(S.flows.ai?.why ?? "")) &&
    aiIntegration?.()?.state === "working"
  ) {
    return "Continue";
  }
  return null;
};

/** @param {unknown} rawState */
const computerAnswerOf = (rawState) => {
  const { app, moveSources } =
    /** @type {{ app?: { started?: boolean } | null, moveSources?: unknown[] }} */ (
      rawState
    );
  return app?.started !== true && (moveSources?.length ?? 0) > 0
    ? null
    : "Start";
};

/**
 * @typedef {{
 *   FAR: string[],
 *   S: SetupPageState,
 *   aiIntegration: typeof import("./setup-state.js").aiIntegration,
 *   hasEnabledSources: () => boolean,
 *   picked: typeof import("./setup-state.js").picked
 * }} StepAnswerCtx
 * @type {Record<string, ((ctx: StepAnswerCtx) => string | null) | undefined>}
 */
const STEP_ANSWERS = {
  address: ({ S }) =>
    addressAnswerOf(/** @type {Parameters<typeof addressAnswerOf>[0]} */ (S)),
  agents: () => (AGENTS.signIn ? null : "Done"),
  ai: aiStepAnswerOf,
  backup: ({ S }) => backupAnswerOf(S),
  computer: ({ S }) => computerAnswerOf(S),
  done: ({ S }) => (S.app?.phonePaired === true ? "Done" : "Show Life"),
  far: farAnswerOf,
  langs: ({ S }) => langsAnswerOf(S),
  identity: () => "That’s me",
};

/** The one cream answer at the foot for `id`, or null while the step has nothing to answer (sources handled in setup-steps.js).
 * @param {string} id
 * @param {StepAnswerCtx} ctx
 * @returns {string | null} */
export function nonSourcesStepAnswerOf(id, ctx) {
  if ((id === "pair" || id === "agents") && ctx.S.app?.started === false) {
    return "Set up Life…";
  }
  if (id === "agents" && ctx.S.flows.ai?.running === true) {
    return null;
  }
  return STEP_ANSWERS[id]?.(ctx) ?? null;
}

/** How long the pairing step waits before it says what to check. */
export const PAIR_LATE_MS = 180_000;

/** A progress line as the page shows it: a line ending in `(NN%)` is that share done, its text before it the label;
 * any other line is a label alone (an indeterminate bar). */
export function progressOf(line) {
  const text = String(line ?? "").trim();
  const match = /^(.*?)\s*\((\d{1,3}(?:\.\d+)?)%\)$/.exec(text);
  if (!match) {
    return { label: text, pct: null };
  }
  return {
    label: match[1].trim(),
    pct: Math.max(0, Math.min(100, Number(match[2]))),
  };
}

/** How long something has run, as `m:ss` (or `h:mm:ss`). */
export function elapsedOf(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const s = String(total % 60).padStart(2, "0");
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** A clock the page ticks every second (`setup.js`), counting from `since`.
 * @param {number | undefined} since */
export const elapsedClock = (since) =>
  since !== undefined && since > 0
    ? `<span class="clock" data-since="${Number(since)}"></span>`
    : "";

/** A long step's progress: its frame is fixed for the whole run, and `setup.js` fills the label and the bar from each
 * line in place, so a new line never redraws the block or restarts its bar.
 * @param {number | undefined} since */
export const progressBlock = (since) =>
  `<div class="tile progress" id="progress" role="status" aria-live="polite"><div class="plabel"></div><div class="bar indet"><i></i></div><div class="pmeta"><span class="ppct"></span>${elapsedClock(since)}</div></div>`;

/**
 * @param {{ state?: string, line?: string, since?: number } | null | undefined} job
 */
export function speechStatusOf(job) {
  if (job === null || job === undefined) {
    return "";
  }
  if (job.state === "running") {
    return `${progressBlock(job.since)}<div class="chips"><button class="chip" type="button" data-cancel="speech">Cancel speech setup</button></div>`;
  }
  return `<div class="say">${esc(job.line ?? "")}</div>${job.state === "installed" ? "" : '<button type="button" class="chip" data-cancel="retry-speech">Retry speech setup</button>'}`;
}

/** A source's state as the row shows it.
 * @param {{ state: string }} x */
export function srcState(x) {
  /** @type {Record<string, string | undefined>} */
  const dots = { broken: "!", connecting: "spin", working: "✓" };
  const dot = dots[x.state];
  if (dot === "✓") {
    return '<span class="ok">✓</span>';
  }
  if (dot === "!") {
    return '<span class="flag">!</span>';
  }
  if (dot === "spin") {
    return '<span class="spin"></span>';
  }
  return x.state === "waiting_on_user" ? '<span class="ai">Waiting</span>' : "";
}

/** @typedef {{ controller?: AbortController, fix?: string, help?: string, since?: number, t: string, wait?: string }} FlowLine
 * @typedef {{ at: number, cancellable?: boolean, cancelled?: boolean, done: boolean, lines: FlowLine[], running: boolean, why: string }} Flow */
/** @param {Flow} flow
 * @param {string} id
 * @param {FlowLine} line
 * @param {number} i */
const flowLineHtml = (flow, id, line, i) => {
  const now = i === flow.at && !flow.done;
  const cls =
    i < flow.at || flow.done ? "done" : now ? (flow.why ? "bad" : "now") : "";
  const cancel =
    now &&
    !flow.why &&
    flow.cancelled !== true &&
    (line.controller !== undefined || flow.cancellable === true)
      ? `<button type="button" class="chip sm" data-cancel="${id}">Cancel</button>`
      : "";
  const right =
    now && !flow.why
      ? `<small><span class="spin"></span>${esc(line.wait)}${elapsedClock(line.since)}${cancel}</small>`
      : "";
  const why =
    now && flow.why
      ? `<span class="why">${esc(flow.why)}${line.fix !== undefined && line.fix !== "" ? `<button type="button" class="chip sm" data-retry="${id}">${esc(line.fix)}</button>` : ""}</span>`
      : "";
  const help =
    now &&
    line.controller !== undefined &&
    line.help !== undefined &&
    line.help !== ""
      ? `<span class="priv">${esc(line.help)}</span>`
      : "";
  return `<li class="${cls}">${esc(line.t)}${right}${help}${why}</li>`;
};

/** A step's lines that tick themselves: what it runs, the one running, and, when one failed, its why and fix.
 * @param {unknown} S
 * @param {string} id */
export function flowLines(S, id) {
  const { flows, openedUrl, popupBlocked } =
    /** @type {{ flows: Record<string, Flow | undefined>, openedUrl?: string, popupBlocked?: boolean }} */ (
      /** @type {unknown} */ (S)
    );
  const flow = flows[id];
  if (!flow) {
    return "";
  }
  const lines = flow.lines.map((line, i) => flowLineHtml(flow, id, line, i));
  const openedText =
    popupBlocked === true
      ? "Your browser blocked the sign-in tab."
      : "Opened in your browser.";
  const opened =
    flow.running && typeof openedUrl === "string" && openedUrl !== ""
      ? `<div class="opened">${openedText} <a href="${esc(openedUrl)}" target="_blank" rel="noreferrer">Open it again</a></div>`
      : "";
  return `<ol class="steps">${lines.join("")}</ol>${opened}`;
}

/** @type {Record<string, { name: string, tone: string }[] | undefined>} */
const PROVIDER_MARKS = {
  both: [
    { name: "claude", tone: "flag" },
    { name: "openrouter", tone: "ai" },
  ],
  claude: [{ name: "claude", tone: "flag" }],
  codex: [{ name: "openai", tone: "fg" }],
  openrouter: [{ name: "openrouter", tone: "ai" }],
};

/** @param {string} providerId */
const providerMarksHtml = (providerId) => {
  const list = PROVIDER_MARKS[providerId];
  if (list === undefined) {
    return "";
  }
  const spans = list
    .map(
      (m) =>
        `<span class="opt-mark tone-${m.tone}" style="--mark-url:url('/marks/providers/${m.name}.svg')"></span>`
    )
    .join("");
  return `<span class="opt-marks" aria-hidden="true">${spans}</span>`;
};

/** Maps a discovered cloud backup folder's display name to its local brand mark URL.
 * @param {string} folderName */
export const cloudFolderIconUrlOf = (folderName) => {
  const lower = folderName.toLowerCase();
  if (lower.includes("onedrive")) {
    return "/marks/networks/onedrive.svg";
  }
  if (lower.includes("google")) {
    return "/marks/networks/google-drive.svg";
  }
  if (lower.includes("icloud")) {
    return "/marks/networks/icloud.svg";
  }
  return "";
};

/** Where an AI card stands: what a tap does, or whether Life uses it. A setup that failed or was cancelled leaves `ai`
 * set, so only a finished flow or a saved engine that works reads "In use".
 * @param {unknown} rawState
 * @param {string | undefined} aiState the memory AI's own state in `/integrations`
 * @param {string} id
 * @returns {"In use" | "Set up" | "Setting up"} */
export function aiCardStatusOf(rawState, aiState, id) {
  const { ai, app, flows, needsAI, settings } =
    /** @type {{ ai: string | null, app: { started?: boolean } | null, flows: { ai?: { done?: boolean, running?: boolean } }, needsAI?: boolean, settings?: { engine?: string } | null }} */ (
      rawState
    );
  if (ai === id) {
    if (flows.ai?.running === true) {
      return "Setting up";
    }
    return flows.ai?.done === true && aiState !== "broken"
      ? "In use"
      : "Set up";
  }
  // Until the new pick's own command worked, the saved engine is still the one Life uses.
  const isSaved =
    app?.started === true &&
    settings?.engine === id &&
    (ai === null || needsAI === true);
  return isSaved && aiState === "working" ? "In use" : "Set up";
}

const STATUS_TONES = { "In use": "ok", "Set up": "ai", "Setting up": "" };

/** An AI account's card: the same card with no radio, since a tap starts a setup. The one card left after a failure
 * says nothing of itself: the line below it says how to go on.
 * @param {{ id: string, fig?: string, figSmall?: string, line: string, name: string }} pick
 * @param {"In use" | "Set up" | "Setting up"} status
 * @param {boolean} isCollapsed */
export const aiCard = (pick, status, isCollapsed) => {
  const words =
    isCollapsed && status === "Set up"
      ? ""
      : ` <span class="state ${STATUS_TONES[status]}">${status}</span>`;
  return optionCard({
    data: `data-ai="${pick.id}"${isCollapsed ? " disabled" : ""}`,
    fig: pick.fig,
    figSmall: pick.figSmall,
    isInUse: status !== "Set up",
    providerId: pick.id,
    text: pick.line,
    title: pick.name,
    words,
  });
};

/** The first three AI cards, and the rest under More options, as on the Mac.
 * @param {string[]} cards */
export const aiCardsHtml = (cards) =>
  `<div class="opts">${cards.slice(0, 3).join("")}</div>${cards.length > 3 ? `<details class="more-opts"><summary>More options</summary><div class="opts">${cards.slice(3).join("")}</div></details>` : ""}`;

/** An option card: a radio (but on an AI card), optional provider/storage mark, its name, one line of facts and what it costs.
 * @param {{ chosen?: string, data: string, fig?: string, figSmall?: string, iconUrl?: string, isInUse?: boolean, pick?: boolean, providerId?: string, text: string, title: string, words?: string }} o */
export function optionCard(o) {
  const fig =
    o.fig !== undefined && o.fig !== ""
      ? `<span class="fig">${esc(o.fig)}${o.figSmall !== undefined && o.figSmall !== "" ? `<small>${esc(o.figSmall)}</small>` : ""}</span>`
      : "";
  const pick = o.pick === true ? " <em>Life's pick</em>" : "";
  const { iconUrl, providerId } = o;
  const marks =
    typeof providerId === "string" && providerId !== ""
      ? providerMarksHtml(providerId)
      : typeof iconUrl === "string" && iconUrl !== ""
        ? `<img class="net-mark" src="${esc(iconUrl)}" alt="" aria-hidden="true">`
        : "";
  const isChoice = o.words === undefined;
  const kind = isChoice
    ? `class="opt" role="radio" ${o.data} aria-checked="${o.chosen ?? "false"}"><i></i>`
    : `class="opt${o.isInUse === true ? " on" : ""}" ${o.data}>`;
  return `<button type="button" ${kind}${marks}<span><b>${esc(o.title)}${pick}${o.words ?? ""}</b><small>${esc(o.text)}</small></span>${fig}</button>`;
}

export default null;
