// Pure HTML renderers and phone validation for the Windows setup page (`setup.js`).

import pageNow from "../page-clock.js";
import { addressAnswerOf, addressHtml } from "./setup-address.js";
import {
  AGENTS,
  agentsPage,
  aiReadinessOf,
  aiReadinessTileOf,
  CANCELLED,
  codexControls,
  esc,
  mark,
  whyLine,
} from "./setup-agents.js";
import { formatSavedAt, movePageHtml, welcomeMoveHtml } from "./setup-move.js";

/**
 * @typedef {{clientId: string, lastUsedAt?: string}} ActivityPhone
 * @typedef {{phase: "choose" | "loading" | "ready" | "expired" | "failed" | "done", clientId?:string, choices?:ActivityPhone[]}} ActivityScan
 * @param {ActivityScan} scan
 * @param {ActivityPhone[]} phones
 */
function activityScanPage(scan, phones) {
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

export const E164 = /^\+\d{6,15}$/;
export const cleanPhone = (raw) =>
  String(raw ?? "")
    .trim()
    .replaceAll(/[\s().-]+/g, "");
export const invalidPhone = (raw) =>
  String(raw ?? "").trim() !== "" && !E164.test(cleanPhone(raw));

/** Each Claude attempt owns its command, and the helper alone says when it waited too long. Retry starts on the failed
 * line with a fresh signal. */
export const createClaudeLines = ({ command, draw }) => {
  const install = {
    fix: "Try again",
    run: () => run(install, ["sign-in", "claude", "install"]),
    t: "Claude Code on this PC",
    wait: "Checking…",
    why: "Life couldn’t install Claude Code.",
  };
  const login = {
    fix: "Try again",
    help: "Finish signing in with Claude Pro or Max in your browser. If no tab opens, use the link below when it appears.",
    run: () => run(login, ["sign-in", "claude"]),
    t: "Sign in to Claude",
    wait: "Waiting for Claude…",
    why: "Claude didn’t confirm your sign-in.",
  };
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
      if (controller.signal.aborted || out.aborted) {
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
 * @param {{ at: number, cancelled?: boolean, done: boolean, lines: { run: () => Promise<unknown>, since?: number, why?: string }[], runId?: number, running: boolean, why: string } | undefined} flow
 * @param {{ before?: (() => Promise<string | undefined>) | undefined, draw: () => void, onStartLine?: ((line: unknown) => void) | undefined }} ctx */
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
    if (why) {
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
      typeof outcome === "object" && outcome !== null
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
  const on = list.filter((x) => picked[x.id] && x.state === "off");
  const ticked = list.filter((x) => picked[x.id] || x.state !== "off");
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
const savingLook = (S) =>
  (/** @type {{ busy?: unknown }} */ (S).busy ?? null) === null ? "" : " inert";

/** @param {string[]} words */
const listOf = (words) =>
  new Intl.ListFormat("en", { type: "conjunction" }).format(words);

/** A recovery key waits for him, and the page doesn't have it: nothing is done yet, and nothing may be started. */
export const isKeyUnread = (S) => {
  const { app, backupKey, busy } =
    /** @type {{ app?: { backupKeyUnsaved?: boolean } | null, backupKey: string | null, busy: unknown }} */ (
      S
    );
  return (
    app?.backupKeyUnsaved === true && (backupKey ?? "") === "" && busy === null
  );
};

/** A backup is set already (never while one is being made): there is nothing to start, and starting one would fail.
 * @param {unknown} S */
export const isBackupSet = (S) => {
  const { backupKey, busy, settings } =
    /** @type {{ backupKey: string | null, busy: unknown, settings?: { backup?: { repository?: string } } | null }} */ (
      S
    );
  return (
    settings?.backup?.repository !== undefined &&
    (backupKey ?? "") === "" &&
    busy === null &&
    !isKeyUnread(S)
  );
};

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
const cloudOnlyLanguagesOf = (rawState) => {
  const { computer, langs } =
    /** @type {{ computer?: { localLanguages?: string[] } | false | null, langs: Record<string, boolean | undefined> }} */ (
      rawState
    );
  const local = (computer || undefined)?.localLanguages ?? [];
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
  if (!(computer || undefined)?.speech || speechChoice === "mai") {
    return "mai";
  }
  return isCloudForOthers === true && cloudOnlyLanguagesOf(rawState).length > 0
    ? "hybrid"
    : "local";
};

/** The mixed choice's words: which languages leave this PC, and which stay.
 * @param {unknown} rawState */
const mixedSpeechHtml = (rawState) => {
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

const langsAnswerOf = (S) => {
  if (speechScopeOf(S) === "hybrid") {
    if (!S.voiceKeySet) {
      return null;
    }
    return S.saveWhy ? "Try again" : "Use local and cloud transcription";
  }
  if (S.computer?.speech && S.speechChoice !== "mai") {
    if (S.saveWhy) {
      return "Try again";
    }
    if (S.speechChoice === S.computer.speech.recheck) {
      return "Check this model";
    }
    return S.speechChoice === S.computer.speech.model
      ? "Use this model"
      : "Install on this PC";
  }
  return S.voiceKeySet ? "Use cloud transcription" : null;
};

const sourcesStepAnswerOf = (S, sources) => {
  const { picked, settings } =
    /** @type {{ picked: Record<string, boolean | undefined>, settings?: { sources?: string[] } }} */ (
      /** @type {unknown} */ (S)
    );
  const list = /** @type {{ id: string, state: string }[]} */ (sources());
  const label = sourcesAnswerOf(list, picked);
  return label === "Skip for now" &&
    settings?.sources?.includes("whatsapp") === true
    ? "Continue"
    : label;
};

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
      return "Use Ask me first";
    }
    return "Choose one";
  }
  if (
    S.app?.started === true &&
    S.flows.ai?.running !== true &&
    (S.needsAI !== true || S.keepsAI === true || !S.flows.ai?.why) &&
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
  sources: ({ S, sources }) => sourcesStepAnswerOf(S, sources),
  identity: () => "That’s me",
};

/** The one cream answer at the foot for `id`, or null while the step has nothing to answer. */
export function stepAnswerOf(id, ctx) {
  if ((id === "pair" || id === "agents") && ctx.S.app?.started === false) {
    return "Set up Life…";
  }
  if (id === "agents" && ctx.S.flows?.ai?.running === true) {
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

/** A clock the page ticks every second (`setup.js`), counting from `since`. */
export const elapsedClock = (since) =>
  since ? `<span class="clock" data-since="${Number(since)}"></span>` : "";

/** A long step's progress: its frame is fixed for the whole run, and `setup.js` fills the label and the bar from each
 * line in place, so a new line never redraws the block or restarts its bar. */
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

/** A source's state as the row shows it. */
export function srcState(x) {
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
    (line.controller || flow.cancellable)
      ? `<button type="button" class="chip sm" data-cancel="${id}">Cancel</button>`
      : "";
  const right =
    now && !flow.why
      ? `<small><span class="spin"></span>${esc(line.wait)}${elapsedClock(line.since)}${cancel}</small>`
      : "";
  const why =
    now && flow.why
      ? `<span class="why">${esc(flow.why)}${line.fix ? `<button type="button" class="chip sm" data-retry="${id}">${esc(line.fix)}</button>` : ""}</span>`
      : "";
  const help =
    now && line.controller && line.help
      ? `<span class="priv">${esc(line.help)}</span>`
      : "";
  return `<li class="${cls}">${esc(line.t)}${right}${help}${why}</li>`;
};

/** A step's lines that tick themselves: what it runs, the one running, and, when one failed, its why and fix.
 * @param {string} id */
export function flowLines(S, id) {
  const { flows } = /** @type {{ flows: Record<string, Flow | undefined> }} */ (
    /** @type {unknown} */ (S)
  );
  const flow = flows[id];
  if (!flow) {
    return "";
  }
  const lines = flow.lines.map((line, i) => flowLineHtml(flow, id, line, i));
  const openedText =
    S.popupBlocked === true
      ? "Your browser blocked the sign-in tab."
      : "Opened in your browser.";
  const opened =
    flow.running && S.openedUrl
      ? `<div class="opened">${openedText} <a href="${esc(S.openedUrl)}" target="_blank" rel="noreferrer">Open it again</a></div>`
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
const cloudFolderIconUrlOf = (folderName) => {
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

/** Maps a source integration id to its local brand mark URL.
 * @param {string} sourceId */
const sourceIconUrlOf = (sourceId) => {
  if (sourceId === "google") {
    return "/marks/networks/google.svg";
  }
  if (sourceId === "whatsapp") {
    return "/marks/networks/whatsapp.png";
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
const aiCard = (pick, status, isCollapsed) => {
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
const aiCardsHtml = (cards) =>
  `<div class="opts">${cards.slice(0, 3).join("")}</div>${cards.length > 3 ? `<details class="more-opts"><summary>More options</summary><div class="opts">${cards.slice(3).join("")}</div></details>` : ""}`;

/** An option card: a radio (but on an AI card), optional provider/storage mark, its name, one line of facts and what it costs.
 * @param {{ chosen?: string, data: string, fig?: string, figSmall?: string, iconUrl?: string, isInUse?: boolean, pick?: boolean, providerId?: string, text: string, title: string, words?: string }} o */
export function optionCard(o) {
  const fig = o.fig
    ? `<span class="fig">${esc(o.fig)}${o.figSmall ? `<small>${esc(o.figSmall)}</small>` : ""}</span>`
    : "";
  const pick = o.pick ? " <em>Life's pick</em>" : "";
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

/** Minimal pending-approvals panel for Windows when no phone is paired.
 * @param {unknown} rawState */
function approvalsPanelHtml(rawState) {
  const { approvalBusy, approvalWhy, approvals } =
    /** @type {{ approvalBusy?: string, approvalWhy?: Record<string, string | undefined>, approvals?: { context?: string, continuedAt?: string, id: string, options?: { id: string, label: string }[], question: string, state: string }[] }} */ (
      rawState
    );
  const list = Array.isArray(approvals)
    ? approvals.filter(
        (item) =>
          item.state === "open" ||
          ((item.state === "lapsed" || item.state === "withdrawn") &&
            !item.continuedAt)
      )
    : [];
  if (list.length === 0) {
    return "";
  }
  const cards = list
    .map((item) => {
      const isBusy = approvalBusy === item.id;
      const context =
        typeof item.context === "string" && item.context !== ""
          ? `<div class="say approval-context">${esc(item.context)}</div>`
          : "";
      const actions =
        item.state === "open"
          ? `<div class="chips chips-start">${(item.options ?? [])
              .map(
                (opt, idx) =>
                  `<button type="button" class="chip${idx === 0 ? " approval-primary" : " quiet"}" data-approval-answer data-approval-id="${esc(item.id)}" data-approval-option="${esc(opt.id)}"${isBusy ? " disabled" : ""}>${esc(opt.label)}</button>`
              )
              .join("")}</div>`
          : `<div class="priv">The task stopped before you answered.</div><div class="chips chips-start"><button type="button" class="chip approval-primary" data-approval-continue data-approval-id="${esc(item.id)}"${isBusy ? " disabled" : ""}>Continue task</button></div>`;
      return `<div class="tile approval-card" data-approval-card="${esc(item.id)}"><b>${esc(item.question)}</b>${context}${actions}${whyLine(approvalWhy?.[item.id])}</div>`;
    })
    .join("");
  return `<div class="approvals-panel" data-approvals-panel><h3 class="grp">Waiting for your OK</h3>${cards}</div>`;
}

/** Builds each setup step's HTML renderer from shared state `S` and host helpers. */
export function createStepsUI(ctx) {
  const {
    AI_PICKS,
    LANGS,
    aiIntegration,
    aiPicks,
    computerScreenPage,
    hasEnabledSources,
    integrationWithId,
    messagingPage,
    phoneOriginProblem,
    picked,
    provider,
    sources,
    voicePage,
  } = ctx;
  const S = ctx.S ?? ctx.state;
  /** The memory AI's cards and what the picked one runs: setup's own step, and part of AI accounts once Life is set up,
   * where every card stays in sight.
   * @param {boolean} isInAccounts */
  const memoryControls = (isInAccounts) => {
    const { aiInterrupted, app, flows, keepsAI, needsAI, settings } =
      /** @type {{ aiInterrupted?: string, app: { started?: boolean } | null, flows: { ai?: Flow }, keepsAI: boolean, needsAI: boolean, settings?: { aiDeferred?: boolean, engine?: string } }} */ (
        /** @type {unknown} */ (S)
      );
    const running = flows.ai?.running === true;
    const isSigningIn = isInAccounts && AGENTS.signIn !== undefined;
    const picks =
      /** @type {{ id: string, fig?: string, figSmall?: string, line: string, name: string }[]} */ (
        /** @type {unknown} */ (
          typeof aiPicks === "function" ? aiPicks() : (AI_PICKS ?? [])
        )
      );
    const selected =
      S.confirmingDeepSeek === true
        ? "openrouter"
        : (S.ai ?? (app?.started === true ? settings?.engine : null));
    const readAiIntegration =
      /** @type {(() => { problem?: string, state?: string } | undefined) | undefined} */ (
        /** @type {unknown} */ (aiIntegration)
      );
    /** @param {string} id */
    const statusOf = (id) =>
      aiCardStatusOf(S, readAiIntegration?.()?.state, id);
    const activePick =
      S.confirmingDeepSeek === true
        ? picks.find((p) => p.id === "openrouter")
        : !isInAccounts &&
            flows.ai !== undefined &&
            S.ai !== null &&
            S.ai !== ""
          ? picks.find((p) => p.id === S.ai)
          : undefined;
    const isFreshChoice =
      !isInAccounts &&
      app?.started === false &&
      flows.ai === undefined &&
      S.confirmingDeepSeek !== true;
    const cards =
      activePick !== undefined
        ? aiCardsHtml([aiCard(activePick, statusOf(activePick.id), true)])
        : aiCardsHtml(
            picks.map((pick) =>
              isFreshChoice
                ? optionCard({
                    chosen: String(S.pendingAi === pick.id),
                    data: `data-ai="${pick.id}"${running || isSigningIn ? " disabled" : ""}`,
                    fig: pick.fig,
                    figSmall: pick.figSmall,
                    providerId: pick.id,
                    text: pick.line,
                    title: pick.name,
                  })
                : aiCard(pick, statusOf(pick.id), running || isSigningIn)
            )
          );
    const changeAccount =
      activePick !== undefined && S.confirmingDeepSeek !== true && !running
        ? '<div class="chips chips-start"><button type="button" class="chip sm quiet" data-ai-change>Change account</button></div>'
        : "";
    const confirmDeepSeek =
      S.confirmingDeepSeek === true
        ? `<div class="tile" data-deepseek-disclosure><div class="kv"><b>OpenRouter runs everything, pay as you go</b><span>OpenRouter</span></div><div class="say">One account and one credit for memory, voice, Ask Life and agents.</div><div class="say">Life sets a $20 monthly spending cap on your key (adjustable on OpenRouter any time). Models that may keep a copy are marked before you choose.</div><div class="chips">${isInAccounts ? '<button type="button" class="chip sm" data-ai-confirm="openrouter">Continue with OpenRouter</button>' : ""}<button type="button" class="chip sm quiet" data-ai-cancel-confirm>Cancel</button></div></div>`
        : "";
    const interruptedLabel =
      aiInterrupted === "codex"
        ? "ChatGPT"
        : aiInterrupted === "openrouter"
          ? "OpenRouter"
          : aiInterrupted === "claude"
            ? "Claude"
            : aiInterrupted === "both"
              ? "Claude and OpenRouter"
              : "AI";
    const interrupted =
      (aiInterrupted ?? "") !== "" && flows.ai === undefined
        ? `<div class="tile" data-ai-interrupted><div class="why">${esc(interruptedLabel)} sign-in was interrupted when this page reloaded.</div><div class="chips"><button type="button" class="chip sm" data-resume-ai="${esc(aiInterrupted)}">Try again</button></div></div>`
        : "";
    const orState =
      /** @type {{ ai?: string | null, openRouterKey?: string, openRouterKeyWhy?: string, savingOpenRouterKey?: boolean }} */ (
        /** @type {unknown} */ (S)
      );
    const openRouterIdx = orState.ai === "both" ? 2 : 0;
    const showsOpenRouterKeyFallback =
      (orState.ai === "openrouter" || orState.ai === "both") &&
      flows.ai !== undefined &&
      flows.ai.at === openRouterIdx &&
      flows.ai.done !== true;
    const openRouterKey = orState.openRouterKey ?? "";
    const savingKey = orState.savingOpenRouterKey === true;
    const openRouterKeyFallback = showsOpenRouterKeyFallback
      ? `<details class="more-opts"><summary>Paste an API key instead</summary><div class="say">If OpenRouter browser sign-in is blocked by verification, paste an API key from openrouter.ai/keys.</div><div class="field"><input type="password" data-openrouter-key-input value="${esc(openRouterKey)}" placeholder="sk-or-v1-…" autocomplete="off"></div><div class="chips chips-start"><button type="button" class="chip sm" data-openrouter-key-save${savingKey || openRouterKey.trim() === "" ? " disabled" : ""}>${savingKey ? "Saving…" : "Use key"}</button></div>${whyLine(orState.openRouterKeyWhy ?? "")}</details>`
      : "";
    const flow =
      flows.ai !== undefined
        ? `<div class="tile">${isInAccounts ? flowLines(S, "ai").replace("press Change account", "pick another account") : flowLines(S, "ai")}${openRouterKeyFallback}</div>`
        : "";
    const readiness =
      isInAccounts || S.confirmingDeepSeek === true
        ? ""
        : aiReadinessTileOf(S, readAiIntegration?.());
    const later =
      activePick !== undefined &&
      app?.started === true &&
      (flows.ai?.why ?? "") !== "" &&
      !running &&
      (!needsAI || keepsAI) &&
      readAiIntegration?.()?.state !== "working"
        ? `<div class="chips"><button type="button" class="chip" data-skip>Set up ${esc(activePick.name)} later</button></div><div class="priv">You can pair your phone now. ${keepsAI ? "" : `Memory needs ${esc(activePick.name)}. `}Return to setup from the Life tray icon to sign in.</div>`
        : "";
    const codex = codexControls(S);
    const privacy =
      selected === "openrouter" || selected === "both"
        ? `<div class="priv">On OpenRouter, what you send isn’t normally stored. Some models are marked “May keep a copy”. Life caps your key at $20 a month; change it on OpenRouter any time.</div>`
        : "";
    const deferredAccess =
      app?.started === true && settings?.aiDeferred === true
        ? '<div class="say">Connecting AI can turn on agents with Full Access to your files and apps. It won’t turn on reply drafts. You can change both in Settings.</div>'
        : "";
    return `${deferredAccess}${cards}${changeAccount}${confirmDeepSeek}${interrupted}${flow}${readiness}${later}${codex}${privacy}`;
  };
  return {
    /** The voice step keeps its own state (`setup-voice.js`). */
    messaging: () => /** @type {() => string} */ (messagingPage)(),
    voice: () => /** @type {() => string} */ (voicePage)(),
    agents: () => agentsPage(S, memoryControls(true)),
    ai() {
      const {
        agentAccess,
        app,
        busy,
        flows,
        ai,
        confirmingDeepSeek,
        saveWhy,
        settings,
        draftReplies,
      } =
        /** @type {{ agentAccess?: string | null, app?: { started?: boolean } | null, settings?: { aiDeferred?: boolean, engine?: string }, ai?: string | null, draftReplies?: boolean, confirmingDeepSeek?: boolean, saveWhy?: string, busy?: unknown, flows?: { ai?: Flow } }} */ (
          /** @type {unknown} */ (S)
        );
      const canEdit =
        (busy === null || busy === undefined) && flows?.ai?.running !== true;
      const accessLocked = !canEdit || flows?.ai !== undefined;
      const edit =
        app?.started === false && canEdit
          ? '<button type="button" class="chip quiet" data-edit-details>Edit details</button>'
          : "";
      const defer =
        edit !== "" && ai === null && confirmingDeepSeek !== true
          ? `<div class="say">Set up later skips agents and drafts. Memory and Ask Life wait until you connect AI.</div><div class="chips"><button type="button" class="chip" data-defer-ai>Set up later</button></div>${whyLine(saveWhy)}`
          : "";
      const accessChoice =
        app?.started === false
          ? `<div class="agent-access-group"><h3 class="grp">What can agents do without asking?</h3><div class="opts agent-access-opts" role="radiogroup" aria-label="Agent access"${accessLocked ? " inert" : ""}>${optionCard({
              chosen: String(agentAccess === "full"),
              data: `data-agent-access="full"${accessLocked ? " disabled" : ""}`,
              text: "Agents run commands, change files and use your apps without asking.",
              title: "Full Access",
            })}${optionCard({
              chosen: String(agentAccess === "ask"),
              data: `data-agent-access="ask"${accessLocked ? " disabled" : ""}`,
              text: "Agents ask before each command, file change or app action.",
              title: "Ask me first",
            })}</div></div>`
          : "";
      const freshAI =
        app?.started === false
          ? `${accessChoice}<div><label class="toggle-row"><strong>Draft my replies</strong><input class="switch" type="checkbox" role="switch" data-draft-replies aria-describedby="draft-note"${draftReplies === false ? "" : " checked"}${canEdit ? "" : " disabled"}></label><div class="toggle-note" id="draft-note">When you owe someone a reply, Life prepares a draft for you to review. Your AI provider reads the chat and related details to write it. Life sends it only after you approve. You can change this later in Settings.</div></div>`
          : "";
      const unfinishedProvider =
        app?.started === true &&
        settings?.aiDeferred !== true &&
        ai === null &&
        confirmingDeepSeek !== true &&
        flows?.ai === undefined &&
        aiIntegration?.()?.state !== "working"
          ? `<div class="tile" data-ai-unfinished><div class="say">Your AI sign-in wasn’t finished. Resume signing in or set up AI later without repeating setup.</div><div class="chips chips-start">${typeof settings?.engine === "string" && settings.engine !== "" ? `<button type="button" class="chip sm" data-resume-ai="${esc(settings.engine)}">Resume sign-in</button>` : ""}<button type="button" class="chip sm quiet" data-skip>Set up later</button></div></div>`
          : "";
      return `${mark()}${edit}<h2 class="q">Which AI should Life use?</h2><p class="lead">It runs your memory, voice, Ask Life and agents.</p>${freshAI}${unfinishedProvider}${memoryControls(false)}${defer}`;
    },
    backup() {
      const { backupKey, checkedBackup, hasBackup, saveWhy, settings } =
        /** @type {{ backupKey: string | null, checkedBackup: boolean, hasBackup: boolean, saveWhy: string, settings: { backup?: { repository: string } | null } }} */ (
          /** @type {unknown} */ (S)
        );
      if (typeof backupKey === "string" && backupKey !== "") {
        return `${mark()}<h2 class="q">Keep this key somewhere safe</h2><p class="lead">Save this key outside this PC and outside your backup folder, such as in a password manager or on paper. Life shows it until you say you saved it.</p><div class="key">${esc(backupKey)}</div><div class="chips"><button type="button" class="chip" data-copy>Copy</button></div><div class="priv">Without this key nobody can read the copy: not ${esc(provider())}, not Life's developer.</div>${whyLine(saveWhy)}`;
      }
      if (isKeyUnread(S)) {
        const { isKeyReadFailed } =
          /** @type {{ isKeyReadFailed: boolean }} */ (
            /** @type {unknown} */ (S)
          );
        return `${mark()}<h2 class="q">Your recovery key</h2><p class="lead">Save this key outside this PC and outside your backup folder. Life shows it until you say you saved it.</p><div class="num" role="status"><span class="spin"></span>${isKeyReadFailed ? "Life couldn’t show your recovery key. Trying again…" : ""}</div>`;
      }
      if (isBackupSet(S)) {
        const backupInt = integrationWithId?.("backup");
        const isUnreachable = checkedBackup && !hasBackup;
        const statusLead = !checkedBackup
          ? "Checking your backup folder."
          : isUnreachable
            ? "Backup is configured, but Life can’t verify it right now."
            : backupInt?.state === "working" && backupInt?.holds
              ? `Encrypted backup is verified (${backupInt.holds}). Copies run while this PC is awake.`
              : "Encrypted backup is verified and ready. Copies run while this PC is awake.";
        return `${mark()}<h2 class="q">Life already keeps a copy</h2><p class="lead">${esc(statusLead)}</p>${isUnreachable ? whyLine(`Life can’t open it right now. Check that ${settings.backup?.repository ?? "its folder"} is still there.`) : ""}`;
      }
      if (S.folders.length === 0) {
        const folderState =
          /** @type {{ backupWhy?: string, checkedFolders?: boolean, checkingFolders?: boolean }} */ (
            /** @type {unknown} */ (S)
          );
        const cloudServices =
          '<div class="cloud-list"><div class="cloud-item"><img class="net-mark" src="/marks/networks/onedrive.svg" alt="" aria-hidden="true"><span>OneDrive</span></div><div class="cloud-item"><img class="net-mark" src="/marks/networks/google-drive.svg" alt="" aria-hidden="true"><span>Google Drive</span></div></div>';
        const body =
          folderState.checkingFolders === true ||
          folderState.checkedFolders !== true
            ? '<div class="tile"><div class="num"><span class="spin"></span>Looking for cloud folders…</div></div>'
            : `<div class="tile">${folderState.backupWhy !== undefined && folderState.backupWhy !== "" ? whyLine(folderState.backupWhy) : '<div class="say">No cloud folder found yet.</div>'}<div class="say">Sign in to either service on this PC. Life checks again automatically.</div>${cloudServices}<div class="chips chips-start"><button type="button" class="chip" data-refresh-folders>Check again</button></div></div><div class="priv">Only a locked copy goes there, never its key. Or skip now and set up backup later in Life on your phone after pairing.</div>`;
        return `${mark()}<h2 class="q">Where should Life keep a copy?</h2><p class="lead">Choose a folder for encrypted backups. Backups run while this PC is awake, with normal sleep left on.</p>${body}${whyLine(S.saveWhy)}`;
      }
      const folders = /** @type {{ name: string, path: string }[]} */ (
        /** @type {unknown} */ (S.folders)
      );
      const cards = folders
        .map((folder) =>
          optionCard({
            chosen: String(S.folder?.path === folder.path),
            data: `data-bk="${esc(folder.path)}"`,
            fig: "",
            iconUrl: cloudFolderIconUrlOf(folder.name),
            text: "Found on this PC",
            title: folder.name,
          })
        )
        .join("");
      return `${mark()}<h2 class="q">Where should Life keep a copy?</h2><p class="lead">Choose a folder for encrypted backups. Backups run while this PC is awake, with normal sleep left on.</p><div class="opts" role="radiogroup" aria-label="Backup folder"${savingLook(S)}>${cards}</div>${savingLook(S) !== "" ? '<div class="kv"><div class="num"><span class="spin"></span>Creating encrypted backup…</div><button type="button" class="chip sm" data-stop-backup>Stop waiting</button></div>' : ""}<div class="tile"><div class="say">Life writes an encrypted copy locally first, then your cloud folder syncs only the locked files.</div></div><div class="priv">Only a locked copy goes there, never its key. Or skip now and set up backup later in Life on your phone after pairing.</div>${whyLine(S.saveWhy)}`;
    },
    computer() {
      const pc = S.computer;
      const pcBody = pc
        ? `<div class="say">${pc.speech ? "This PC can transcribe recordings offline." : pc.capable ? "This PC can transcribe recordings locally." : "This build doesn’t include local transcription. If you turn on cloud transcription, whole recordings go to Microsoft Azure via OpenRouter. Audio isn’t normally stored after processing."}</div>`
        : pc === false
          ? `<div class="say">Life couldn’t read this PC’s specs. You can still go on.</div><div class="chips chips-start"><button type="button" class="chip sm" data-retry-computer${S.checkingComputer === true ? " disabled" : ""}>${S.checkingComputer === true ? "Checking…" : "Check again"}</button></div>`
          : "";
      const reporting =
        /** @type {{ reportSaving: boolean, reportFailed: boolean, reportWanted: boolean | null }} */ (
          /** @type {unknown} */ (S)
        );
      const reportChecked =
        typeof reporting.reportWanted === "boolean"
          ? reporting.reportWanted
          : Boolean(S.settings.reporting?.setup);
      const reportErr = reporting.reportFailed
        ? `<div class="why-row">${whyLine("Life couldn’t confirm the save. Sharing may still be on. Check again after restarting.")}<button type="button" class="chip sm" data-retry-report${reporting.reportSaving ? " disabled" : ""}>Try again</button></div>`
        : "";
      const moveState =
        /** @type {import("./setup-move.js").MoveUiState & { app?: { phonePaired?: boolean } | null }} */ (
          /** @type {unknown} */ (S)
        );
      const access =
        /** @type {{app?: { startupRegistration?: string, started?: boolean }, busy?: object | null}} */ (
          /** @type {unknown} */ (S)
        );
      const startup = access.app?.startupRegistration;
      const login =
        startup === "registered"
          ? "Registered"
          : startup === "off"
            ? "Off"
            : startup === "failed"
              ? "Couldn’t update startup. Life will try again."
              : "Checking…";
      // The supervisor writes setup.url in Life's own folder before it opens this page.
      const checks =
        access.app?.started === false && startup !== undefined
          ? `<div class="tile"><div class="kv"><span>Life’s setup folder</span><b>Can save files</b></div><div class="kv"><span>Start at sign-in</span><b>${login}</b></div></div>`
          : "";
      const encryption =
        /** @type {{app?: { storageEncryption?: { state: string, cannotEncrypt?: string } }}} */ (
          /** @type {unknown} */ (S)
        ).app?.storageEncryption;
      const encrypted =
        encryption?.state !== "off" && encryption?.state !== "on"
          ? ""
          : `<div class="say">${esc(
              encryption.state === "off"
                ? (encryption.cannotEncrypt ??
                    "Life’s files aren’t encrypted yet. Life does it by itself after your first backup.")
                : "Life’s files are encrypted. If Windows asks you to back up your encryption key, you can close it. Life keeps a copy."
            )}</div>`;
      const report =
        moveState.app?.phonePaired === true
          ? ""
          : `<div><label class="toggle-row">Share setup progress<input class="switch" type="checkbox" role="switch" data-setup-report${access.busy || reporting.reportSaving ? " disabled" : ""}${reportChecked && !reporting.reportFailed ? " checked" : ""}></label><div class="toggle-note">If setup gets stuck, Life’s developer sees which step and can fix it for the next person. Runs from Start until your phone is paired. Sends steps, outcomes and wait times through PostHog EU, which sees your IP address and a random ID. Never your answers or accounts.</div>${reportErr}</div>`;
      return `${mark()}<h2 class="q">Welcome to Life</h2><p class="lead">Life keeps your memory on this PC. You can review sharing in Settings → Privacy.</p>${report}<div class="tile"><div class="kv"><span>This PC</span><b>${esc(pc?.line ?? (pc === false ? "Couldn’t read this PC" : "Reading this PC…"))}</b></div>${pcBody}${encrypted}</div>${checks}${welcomeMoveHtml(moveState)}`;
    },
    computer_screen: () => /** @type {() => string} */ (computerScreenPage)(),
    move: () =>
      movePageHtml(
        /** @type {import("./setup-move.js").MoveUiState} */ (
          /** @type {unknown} */ (S)
        )
      ),
    far() {
      const history =
        /** @type {{ farSince?: number, farTimedOut: boolean, checkingFar?: boolean,
         * ints: import("../../integrations/integrations").Integration[], settings?: { engine?: string }, saveWhy: string }} */ (
          /** @type {unknown} */ (S)
        );
      if (!hasEnabledSources()) {
        return `${mark()}<h2 class="q">How far back should Life read?</h2><p class="lead">No sources connected yet. Life starts from today, and you can add sources any time.</p>`;
      }
      const far =
        /** @type {{ choices: { from: string, hours: number, label: string, pick?: boolean, usd?: number }[] } | undefined} */ (
          /** @type {unknown} */ (aiIntegration()?.howFarBack)
        );
      const isCounted = far !== undefined && far.choices.length > 0;
      if (isCounted) {
        history.farSince = undefined;
        history.farTimedOut = false;
      }
      if (!isCounted) {
        history.farSince ??= pageNow();
        const isCheckingFar = history.checkingFar === true;
        const timedOut =
          history.farTimedOut === true || pageNow() - history.farSince >= 5000;
        const status = timedOut
          ? '<div class="say">Life couldn’t finish counting your history right now.</div>'
          : `<div class="num"><span class="spin"></span>Reading what your sources hold…${elapsedClock(history.farSince)}</div>`;
        return `${mark()}<h2 class="q">How far back should Life read?</h2><p class="lead">Life reads in the background, newest first.</p>${status}<div class="say">Or skip now so Life starts from today. You can add older history later.</div><div class="chips chips-start"><button type="button" class="chip" data-skip>Skip to start from today</button><button type="button" class="chip quiet" data-check-far${isCheckingFar ? " disabled" : ""}>${isCheckingFar ? "Checking…" : "Retry"}</button></div>`;
      }
      const held = history.ints.filter(
        (x) =>
          (x.group === "sources" || x.group === "messaging") &&
          (x.state === "working" || x.state === "connecting") &&
          typeof x.holds === "string" &&
          x.holds !== ""
      );
      const holding =
        held.length > 0
          ? `<div class="tile">${held
              .map((x) => {
                const iconUrl = sourceIconUrlOf(x.id);
                const icon =
                  iconUrl !== ""
                    ? `<img class="net-mark" src="${iconUrl}" alt="" aria-hidden="true">`
                    : "";
                return `<div class="kv"><span class="hold-head">${icon}${esc(x.name)}</span><b>${esc(x.holds)}</b></div>`;
              })
              .join("")}</div>`
          : "";
      const isPaid =
        history.settings?.engine === "openrouter" ||
        history.settings?.engine === "both" ||
        far.choices.some((c) => c.usd !== undefined);
      const cards = far.choices
        .map((choice) => {
          const hasUsd =
            typeof choice.usd === "number" && Number.isFinite(choice.usd);
          const missingEstimate = isPaid && !hasUsd;
          return optionCard({
            chosen: String(picked()?.from === choice.from),
            data: `data-far="${esc(choice.from)}"${missingEstimate ? " disabled" : ""}`,
            fig: missingEstimate
              ? "Estimate unavailable"
              : hasUsd
                ? `about $${Math.round(choice.usd)}`
                : "On your plan",
            pick: Boolean(choice.pick),
            text:
              choice.hours < 8
                ? "under 8 hours"
                : `about ${Math.round(choice.hours)} hours`,
            title: choice.label,
          });
        })
        .join("");
      return `${mark()}<h2 class="q">How far back should Life read?</h2><p class="lead">Life reads in the background, newest first.</p>${holding}<div class="opts" role="radiogroup" aria-label="How far back should Life read?"${savingLook(S)}>${cards}</div><div class="priv">History reading runs while this PC is awake. Normal sleep stays on.</div><div class="priv">Read by ${esc(aiIntegration()?.name ?? "the AI you chose")}, on your own account. Your pick is your OK: Life never asks again for this.</div>${whyLine(history.saveWhy)}`;
    },
    langs() {
      const pills = LANGS.map(
        (l) =>
          `<button type="button" class="val" data-lang="${l}" aria-pressed="${Boolean(S.langs[l])}">${l}</button>`
      ).join("");
      const key = S.voiceKeySet
        ? `${flowLines(S, "voiceDone")}<div class="chips"><button type="button" class="chip" data-skip>Skip for now</button></div>`
        : S.flows.voice
          ? `${flowLines(S, "voice")}<div class="chips"><button type="button" class="chip" data-skip>Skip for now</button></div>`
          : `<div class="chips"><button type="button" class="chip" data-voice-openrouter>Connect OpenRouter</button><button type="button" class="chip" data-skip>Skip for now</button></div>`;
      if (S.computer?.speech) {
        const selected = S.speechChoice || "ultra";
        const isLocal = selected !== "mai";
        const scope = speechScopeOf({ ...S, speechChoice: selected });
        const topOptions = [
          [isLocal ? selected : "ultra", "On this PC", "local"],
          ...(cloudOnlyLanguagesOf(S).length > 0
            ? [["hybrid", "On this PC and cloud", "hybrid"]]
            : []),
          ["mai", "Cloud", "mai"],
        ]
          .map(
            ([value, label, of]) =>
              `<button type="button" class="val" data-speech="${value}"${of === "local" ? " data-only-here" : ""} aria-pressed="${scope === of}">${label}</button>`
          )
          .join("");
        const modelPicker = isLocal
          ? `<details class="more-opts"><summary>Change model (${selected === "v3" ? "Parakeet v3" : "Parakeet Ultra"})</summary><div class="vals">${[
              ["ultra", "Parakeet Ultra"],
              ["v3", "Parakeet v3"],
            ]
              .map(
                ([value, label]) =>
                  `<button type="button" class="val" data-speech="${value}" aria-pressed="${selected === value}">${label}</button>`
              )
              .join("")}</div></details>`
          : "";
        const notice =
          selected === S.computer.speech.recheck
            ? '<div class="tile"><div class="why">Transcription is paused. Life needs to check your saved model again. If files are missing, Life will download them.</div></div>'
            : "";
        const { computer, langs } =
          /** @type {{ computer: { localLanguages: string[] }, langs: Record<string, boolean | undefined> }} */ (
            /** @type {unknown} */ (S)
          );
        const covered = computer.localLanguages;
        const uncovered = /** @type {string[]} */ (LANGS).filter(
          (l) => langs[l] === true && !covered.includes(l)
        );
        const others =
          uncovered.length > 0
            ? `${listOf(uncovered)} and other languages aren’t`
            : "Other languages aren’t";
        const local = `<div class="say">Life transcribes ${esc(listOf(covered))} on this PC. ${esc(others)} supported here yet: what’s said in them may come out wrong or missing. No audio leaves this PC.</div>${modelPicker}<div class="priv">${selected === S.computer.speech.model ? "Installed on this PC." : "Keep 12 GB free for setup. Life installs speech in the background. You can continue or close setup."}</div><div class="chips"><button type="button" class="chip" data-skip>Skip for now</button></div>`;
        const cloud = `<div class="say">Life sends whole recordings to Microsoft Azure via OpenRouter.</div><div class="priv">Audio isn’t normally stored after processing. Charged by use. Vocabulary hints may include names.</div>${key}`;
        const mixed = `${mixedSpeechHtml(S)}${modelPicker}${selected === S.computer.speech.model ? "" : '<div class="priv">Keep 12 GB free for setup. Life installs speech in the background. You can continue or close setup.</div>'}${key}`;
        return `${mark()}<h2 class="q">Which languages are spoken around you?</h2><div class="vals">${pills}</div>${notice}<p class="lead">Turns calls, voice notes and recordings into text.</p><div class="vals">${topOptions}</div><div class="tile">${{ hybrid: mixed, local, mai: cloud }[scope]}</div>${whyLine(S.saveWhy)}`;
      }
      return `${mark()}<h2 class="q">Which languages are spoken around you?</h2><p class="lead">Turns calls, voice notes and recordings into text.</p><div class="vals">${pills}</div><div class="tile"><div class="say">This build offers cloud transcription only. If you choose it, Life sends whole recordings.</div>${key}<div class="priv">Sent to Microsoft Azure via OpenRouter, charged by use. Audio isn’t normally stored after processing. Vocabulary hints may include names.</div></div>${whyLine(S.saveWhy)}`;
    },
    address: () =>
      mark() +
      addressHtml(
        /** @type {Parameters<typeof addressHtml>[0]} */ (
          /** @type {unknown} */ (S)
        )
      ),
    pair() {
      const state =
        /** @type {{
         *   app?: { connectorAddress?: string, started?: boolean, activityConfirmations?: ActivityPhone[] } | null,
         *   activityScan?: ActivityScan,
         *   checkingPair?: boolean,
         *   code?: string,
         *   codeExpired?: boolean,
         *   link?: string,
         *   loadingCode?: boolean,
         *   origin?: string,
         *   originWhy?: string,
         *   pairCheckNote?: string,
         *   pairedAtEntry?: boolean,
         *   pairSince: number,
         *   qrFailed?: boolean,
         *   saveWhy?: string
         * }} */ (/** @type {unknown} */ (S));
      if (state.app?.started !== true) {
        return `${mark()}<h2 class="q">Pair an app</h2>`;
      }
      const { pairedAtEntry } = state;
      const originWhy = phoneOriginProblem();
      const connectorAddress =
        typeof state.app.connectorAddress === "string" &&
        state.app.connectorAddress !== ""
          ? state.app.connectorAddress
          : "";
      const isPairedAtEntry = pairedAtEntry === true;
      const phones = state.app.activityConfirmations ?? [];
      if (isPairedAtEntry && originWhy === "" && state.activityScan) {
        return activityScanPage(state.activityScan, phones);
      }
      const hasLink = (state.link ?? "") !== "";
      const hasCode = (state.code ?? "") !== "";
      const hasSaveWhy = (state.saveWhy ?? "") !== "";
      const connectorBlock =
        isPairedAtEntry && connectorAddress !== ""
          ? `<div class="tile"><div class="kv"><span>Connector address</span><button type="button" class="chip sm" data-copy-text="${esc(connectorAddress)}">Copy</button></div><div class="addr-val">${esc(connectorAddress)}</div></div>`
          : "";
      const late = `<div class="tile late" hidden data-show-after="${state.pairSince + PAIR_LATE_MS}"><div class="say"><b>Not paired yet.</b> Check that:</div><ul class="checks"><li>Life is open on your phone and you scanned this code from it</li><li>The app says it’s connected to this PC</li><li>The code is less than 5 minutes old</li></ul><div class="chips"><button type="button" class="chip" data-code>New code</button></div></div>`;
      const checkNote =
        typeof state.pairCheckNote === "string" && state.pairCheckNote !== ""
          ? state.pairCheckNote
          : "Once paired, Life sets up your web address in the background.";
      const waiting =
        isPairedAtEntry || !hasLink
          ? ""
          : `<div class="kv"><div class="num"><span class="spin"></span>${state.checkingPair === true ? "Checking pairing…" : "Waiting for your phone…"}${elapsedClock(state.pairSince)}</div><div class="chips"><button type="button" class="chip sm" data-check-pair${state.checkingPair === true ? " disabled" : ""}>Check again</button></div></div><div class="say">${esc(checkNote)}</div>${late}`;
      const codeLine = hasCode
        ? `<div class="code-row"><span class="code">Pairing code: <b>${esc(state.code)}</b></span><button type="button" class="chip sm" data-copy-text="${esc(state.code)}">Copy</button></div>`
        : "";
      const qrBox =
        state.qrFailed === true
          ? '<div class="tile"><div class="why">Couldn’t draw the QR image. Your pairing code is still valid.</div><div class="chips"><button type="button" class="chip sm" data-reload-qr>Reload QR</button></div></div>'
          : '<div class="qr" id="qr"></div>';
      let qrBlock;
      if (hasLink) {
        qrBlock = `${qrBox}${codeLine}`;
      } else if (state.loadingCode === true) {
        qrBlock = `<div class="num"><span class="spin"></span>Preparing pairing code…</div>`;
      } else if (state.codeExpired === true) {
        qrBlock = `<div class="say">Code expired after 5 minutes.</div><div class="chips"><button type="button" class="chip" data-code>Show a new code</button></div>`;
      } else {
        const retryLabel = hasSaveWhy ? "Try again" : "Show the code";
        const check = hasSaveWhy
          ? '<div class="say">Check that Life is running on this PC, then try again.</div>'
          : "";
        qrBlock = `${whyLine(state.saveWhy)}${check}<div class="chips"><button type="button" class="chip" data-code>${retryLabel}</button></div>`;
      }
      const scan = originWhy
        ? `<div class="tile"><div class="say"><b>Set a reachable HTTPS address first</b></div><div class="why">${esc(originWhy)}</div><div class="field"><label for="origin">HTTPS address (tunnel)</label><input id="origin" placeholder="https://life.example.com" value="${esc(state.origin)}" autocomplete="off"></div><div class="chips chips-start"><button type="button" class="chip" data-save-origin>Save address</button></div>${whyLine(state.originWhy)}</div>`
        : `<div class="qrw">${qrBlock}</div>`;
      if (isPairedAtEntry) {
        const activity =
          originWhy === "" && phones.length > 0
            ? '<div class="tile"><div class="kv"><b>Lock Screen updates</b><button type="button" class="chip" data-activity-scan="show">Show code</button></div><div class="say">For an iPhone already paired with this PC.</div></div>'
            : "";
        return `${mark()}<h2 class="q">Pair an app</h2><p class="lead">Scan with Life on your phone. Any other app takes the connector address, then the pairing code.</p>${connectorBlock}${scan}${activity}`;
      }
      const installHelp =
        '<details class="more-opts"><summary>Need the phone app?</summary><div class="say">Choose iPhone or Android for installation instructions.</div><details><summary>iPhone</summary><div class="say">Install Life from TestFlight using your invite. Then open Life and scan the code above.</div></details><details><summary>Android</summary><div class="say">Install Life using your download link or invite. Then open Life and scan the code above.</div></details></details>';
      return `${mark()}<h2 class="q">Now your phone</h2><p class="lead">Scan this code with Life on your phone.</p>${scan}${originWhy ? "" : waiting}${installHelp}`;
    },
    done() {
      const state =
        /** @type {{
         *   app?: { phonePaired?: boolean, transcriptionStatus?: string } | null,
         *   backupWhy?: string,
         *   hasBackup?: boolean,
         *   ints?: { state?: string }[],
         *   settings?: { aiDeferred?: boolean, sources?: string[], voice?: { transcriber?: string } } | null,
         *   web?: { address?: string | null, canChange?: boolean, expires?: string | null, pendingName?: string | null } | null,
         *   webState?: string
         * }} */ (/** @type {unknown} */ (S));
      const readAiIntegration =
        /** @type {(() => { problem?: string, state?: string } | undefined) | undefined} */ (
          /** @type {unknown} */ (aiIntegration)
        );
      const readHasEnabledSources = /** @type {() => boolean} */ (
        /** @type {unknown} */ (hasEnabledSources)
      );
      const isPaired = state.app?.phonePaired === true;
      const aiInt = readAiIntegration?.();
      const deferred = state.settings?.aiDeferred === true;
      const readiness = deferred ? null : aiReadinessOf(S, aiInt, true);
      const voice = (state.settings?.sources ?? []).includes("voice");
      const transcriber = state.settings?.voice?.transcriber;
      const voiceWhere =
        transcriber === "local"
          ? "Voice notes are transcribed here on this PC."
          : transcriber === "mai"
            ? "Voice notes are transcribed in the cloud, as you chose."
            : transcriber === "hybrid"
              ? "Voice notes are transcribed here on this PC, and other languages in the cloud, as you chose."
              : "Voice notes are transcribed as you chose in setup.";
      const webReadyAddress =
        typeof state.web?.address === "string" &&
        state.web.address !== "" &&
        typeof state.web.expires === "string" &&
        state.web.expires !== ""
          ? state.web.address
          : null;
      const webPending =
        (typeof state.web?.pendingName === "string" &&
          state.web.pendingName !== "") ||
        (typeof state.web?.address === "string" &&
          state.web.address !== "" &&
          webReadyAddress === null);
      let webRow;
      if (webReadyAddress !== null) {
        webRow = `<div class="kv"><span>Web address</span><span class="web-val"><b class="addr-inline">${esc(webReadyAddress)}</b><button type="button" class="chip sm" data-copy-text="${esc(webReadyAddress)}">Copy</button></span></div>`;
      } else if (webPending) {
        webRow =
          '<div class="kv"><span>Web address</span><span class="web-val">Setting up…</span></div>';
      } else if (state.webState === "failed") {
        webRow =
          '<div class="kv"><span>Web address</span><span class="web-val"><span class="flag">Couldn’t check</span><button type="button" class="chip sm" data-retry-web>Retry</button></span></div>';
      } else if (state.webState === "loaded") {
        webRow =
          '<div class="kv"><span>Web address</span><span class="web-val"><span>Not set up</span><button type="button" class="chip sm" data-web="open">Set up</button></span></div>';
      } else {
        webRow =
          '<div class="kv"><span>Web address</span><span class="web-val">Checking…</span></div>';
      }
      const memoryStatus =
        readiness?.memory.kind === "ready"
          ? `<span class="ok">${esc(readiness.memory.label)}</span>`
          : esc(
              readiness?.memory.detail ??
                readiness?.memory.label ??
                (deferred ? "Not set up" : "Checking…")
            );
      const agentStatus =
        readiness?.agents.kind === "ready"
          ? `<span class="ok">${esc(readiness.agents.label)}</span>`
          : esc(
              readiness?.agents.detail ??
                readiness?.agents.label ??
                (deferred ? "Not set up" : "Checking…")
            );
      const agentUnready =
        deferred ||
        readiness?.agents.kind === "memory_only" ||
        readiness?.agents.kind === "not_ready";
      const transcriptionNeeded =
        state.app?.transcriptionStatus !== undefined
          ? state.app.transcriptionStatus !== "done"
          : !voice;
      const nextAction = !isPaired
        ? null
        : agentUnready
          ? {
              actionLabel: "Open AI accounts",
              detail:
                "Connect an agent account so Ask Life can answer from your phone.",
              step: "agents",
              title: "Set up Ask Life",
            }
          : !readHasEnabledSources()
            ? {
                actionLabel: "Connect sources",
                detail:
                  "Choose which mail and accounts Life should read on this PC.",
                step: "sources",
                title: "Connect your sources",
              }
            : state.hasBackup !== true
              ? {
                  actionLabel: "Set up backup",
                  detail:
                    "Keep an encrypted nightly copy in OneDrive or Google Drive.",
                  step: "backup",
                  title: "Turn on encrypted backup",
                }
              : state.web?.canChange === true &&
                  (state.web.pendingName ?? "") === ""
                ? {
                    actionLabel: "Web address",
                    detail: "Keep your random address, or rename it once.",
                    step: "address",
                    title: "Choose a custom web address",
                  }
                : null;
      const needsAttention =
        deferred ||
        (readiness !== null && readiness.memory.kind !== "ready") ||
        readiness?.agents.kind === "not_ready" ||
        (Array.isArray(state.ints) &&
          state.ints.some((i) => i.state === "broken")) ||
        (typeof state.backupWhy === "string" && state.backupWhy !== "");
      const heading = !isPaired
        ? "Life is running"
        : needsAttention
          ? "Connected — a few things still need you"
          : "You’re connected";
      const lead = !isPaired
        ? "You can pair your phone anytime."
        : needsAttention
          ? "Life is running on this PC, but a few things still need your attention."
          : "Life is running on this PC. Go on with your phone.";
      const voiceNote =
        voice && !transcriptionNeeded
          ? `<div class="say">${voiceWhere}</div>`
          : "";
      const readyTile =
        isPaired || readiness !== null
          ? `<div class="tile"><h3 class="grp">What’s ready</h3><div class="kv"><span>Memory</span><b>${memoryStatus}</b></div><div class="kv"><span>Ask Life &amp; agents</span><b>${agentStatus}</b></div>${isPaired ? webRow : ""}${voiceNote}</div>`
          : "";
      const aiNeedsSetup =
        readiness === null ||
        readiness.memory.kind !== "ready" ||
        readiness.agents.kind !== "ready";
      const backupSummary =
        state.app?.backupKeyUnsaved === true
          ? "Recovery key needs saving."
          : state.hasBackup === true
            ? "Encrypted backup is verified."
            : "No backup yet.";
      const deferredActions = isPaired
        ? ""
        : `<div class="tile done-actions"><div class="move-row"><span data-glyph="agents"></span><div><b>AI account</b><small>${aiNeedsSetup ? "Memory and Ask Life need an account." : "Connected and ready."}</small></div><button type="button" class="chip sm" ${deferred ? 'data-open-step="ai"' : "data-accounts"}>${aiNeedsSetup ? "Set up" : "Manage"}</button></div><div class="move-row"><span data-glyph="memory"></span><div><b>Connect apps</b><small>${readHasEnabledSources() ? "Sources connected." : "Choose what Life can read."}</small></div><button type="button" class="chip sm" data-open-step="sources">Choose</button></div><div class="move-row"><span data-glyph="drive"></span><div><b>Backup</b><small>${backupSummary}</small></div><button type="button" class="chip sm" data-open-step="backup">${state.hasBackup === true && state.app?.backupKeyUnsaved !== true ? "Manage" : "Set up"}</button></div><div class="move-row"><span data-glyph="iphone"></span><div><b>Phone</b><small>Pair when you’re ready.</small></div><button type="button" class="chip sm" data-open-step="pair">Pair</button></div></div>`;
      const nextTile =
        nextAction !== null
          ? `<div class="tile"><div class="kv"><b>${esc(nextAction.title)}</b><button type="button" class="chip sm" data-open-step="${esc(nextAction.step)}">${esc(nextAction.actionLabel)}</button></div><div class="say">${esc(nextAction.detail)}</div></div>`
          : "";
      const finishMoveAction =
        state.app?.moveUnfinished === true
          ? '<button type="button" class="chip" data-move-list>Finish setup</button>'
          : "";
      const featuredStep = nextAction?.step;
      const sourcesChip =
        !isPaired || featuredStep === "sources"
          ? ""
          : '<button type="button" class="chip sm quiet" data-open-step="sources">Sources</button>';
      const langsChip =
        featuredStep === "langs"
          ? ""
          : '<button type="button" class="chip sm quiet" data-open-step="langs">Voice &amp; languages</button>';
      const backupChip =
        !isPaired || featuredStep === "backup"
          ? ""
          : '<button type="button" class="chip sm quiet" data-open-step="backup">Backup</button>';
      const accountsChip =
        !isPaired || featuredStep === "agents"
          ? ""
          : '<button type="button" class="chip sm quiet" data-accounts>AI accounts</button>';
      const addressChip =
        featuredStep === "address"
          ? ""
          : '<button type="button" class="chip sm quiet" data-web="open">Web address</button>';
      const moreSettings = `<details class="more-opts"><summary>More settings</summary><div class="chips chips-start">${sourcesChip}${langsChip}${backupChip}${accountsChip}${addressChip}<button type="button" class="chip sm quiet" data-open-step="computer_screen">Screen and remote control</button><button type="button" class="chip sm quiet" data-open-step="move">Move to another computer</button><button type="button" class="chip sm quiet" data-review>Review setup</button></div></details>`;
      const approvalsPanel = isPaired ? "" : approvalsPanelHtml(S);
      return `${mark()}<h2 class="q">${heading}</h2><p class="lead">${lead}</p>${approvalsPanel}${readyTile}${deferredActions}${nextTile}<div class="chips chips-start">${isPaired ? '<a class="chip" href="/overview">Show Life</a>' : '<button type="button" class="chip quiet" data-close-page>Close for now</button>'}${finishMoveAction}</div><details class="more-opts"><summary>Where Life lives</summary><div class="say">Look for the <b>L</b> icon in the taskbar, by the clock (it may be under the ^ arrow). Right-click it for <b>Open Life</b>, <b>AI accounts…</b>, <b>Set up Life…</b>, <b>Pair an app…</b>, <b>Teach Life your voice…</b>, <b>Save diagnostics</b> and <b>Quit Life</b>.</div></details>${moreSettings}<div class="say closed" hidden id="closed">Your browser kept this tab open. You can close it now.</div>`;
    },
    sources() {
      const sourceRows =
        /** @type {{ id: string, name?: string, privacy?: string, state: string, value?: { answer?: string, ask?: string } | null, why?: string }[]} */ (
          /** @type {unknown} */ (sources())
        );
      const {
        busy,
        email,
        extraGoogle,
        picked: pickedSources,
        rowWhy,
      } = /** @type {{ busy?: unknown, email?: string, extraGoogle?: string, picked: Record<string, boolean | undefined>, rowWhy?: Record<string, string | null | undefined> }} */ (
        /** @type {unknown} */ (S)
      );
      const google = integrationWithId("google")?.state;
      // "connecting": signed in, and Google couldn't be checked just now.
      const googleConnected = google === "working" || google === "connecting";
      const retryGoogle = google === "broken" || google === "waiting_on_user";
      const googleDisclosure =
        '<div class="priv">Life reads Gmail and requests permission to send mail, plus Google Calendar, Tasks and Contacts. It uses Google Calendar and Tasks if you haven’t chosen others. You approve each send. Connecting sends nothing. Sign-in stays on this PC. What Life reads goes to your chosen AI. If you use Google Workspace, your admin may need to allow Life.</div>';
      const retryGoogleEmail =
        (extraGoogle ?? "").trim() !== "" ? extraGoogle : email;
      const googleControls = googleConnected
        ? `<details class="more-opts"><summary>Add another Google account</summary><div class="tile"><div class="field"><label for="extra-google">Google email</label><input id="extra-google" placeholder="work@example.com" value="${esc(extraGoogle)}" autocomplete="off"></div>${googleDisclosure}<div class="chips chips-start"><button type="button" class="chip" data-add-google>Connect account</button></div></div></details>`
        : retryGoogle
          ? `<div class="tile"><div class="say">Sign-in didn’t finish. Try again with this account or choose another.</div><div class="field"><label for="extra-google">Google email</label><input id="extra-google" placeholder="work@example.com" value="${esc(retryGoogleEmail)}" autocomplete="off"></div>${googleDisclosure}<div class="chips chips-start"><button type="button" class="chip" data-add-google>Try again</button></div></div>`
          : pickedSources.google === true
            ? `<div class="tile"><div class="field"><label for="email">Google email</label><input id="email" type="email" value="${esc(email)}" autocomplete="email"></div>${googleDisclosure}</div>`
            : "";
      const rows = sourceRows
        .map((x) => {
          const ticked = pickedSources[x.id] === true || x.state !== "off";
          const value =
            x.value !== undefined && x.value !== null
              ? `<span class="vl"><q>${esc(x.value.ask)}</q> <span>${esc(x.value.answer)}</span></span>`
              : "";
          const rowError =
            rowWhy?.[x.id] ??
            (x.state === "broken" || x.state === "waiting_on_user"
              ? (x.why ??
                (x.id === "google" && x.state === "waiting_on_user"
                  ? "Sign-in didn’t finish. Try again with this account or choose another."
                  : undefined))
              : undefined);
          const why =
            typeof rowError === "string" && rowError !== ""
              ? `<span class="why">${esc(rowError)}</span>`
              : `<span class="priv">${esc(x.privacy)}</span>`;
          const state = ticked ? srcState(x) : "";
          const iconUrl = sourceIconUrlOf(x.id);
          const icon =
            iconUrl !== ""
              ? `<img class="net-mark" src="${iconUrl}" alt="" aria-hidden="true">`
              : "";
          const rowHtml = `<button type="button" class="irow" role="checkbox" data-src="${esc(x.id)}" aria-checked="${ticked}"><span class="tk"></span>${icon}<span class="tx"><b>${esc(x.name)}</b>${value}${why}</span><span class="st">${state}</span></button>`;
          return x.id === "google" ? `${rowHtml}${googleControls}` : rowHtml;
        })
        .join("");
      const skip = `<div class="chips"><button type="button" class="chip quiet" data-skip-sources${busy !== null && busy !== undefined ? " disabled" : ""}>Set up later</button></div>`;
      return `${mark()}<h2 class="q">What should Life read?</h2><p class="lead">The more it reads, the more it can answer. Tick what you want; add the rest any time.</p><div class="rows">${rows}</div>${whyLine(S.saveWhy)}${skip}`;
    },
    identity() {
      const { computer, email, name, phone, youReviewNotice } =
        /** @type {{ computer?: { suggestedName?: string } | false | null, email?: string, name?: string, phone?: string, youReviewNotice?: string }} */ (
          /** @type {unknown} */ (S)
        );
      const suggestedName =
        typeof computer === "object" && computer !== null
          ? computer.suggestedName
          : undefined;
      const hasSuggested =
        typeof suggestedName === "string" && suggestedName.trim() !== "";
      const lead = hasSuggested
        ? "We found this name on your PC. Life calls you by your first name."
        : "Life calls you by your first name.";
      const badPhone = invalidPhone(phone);
      const phoneHint = `<div class="why-row" id="phone-why"${badPhone ? "" : " hidden"}><span class="why">Use international format, like +33612345678, or leave blank.</span><button type="button" class="chip sm quiet" data-clear-phone>Clear phone</button></div>`;
      const phoneOpen = (phone ?? "") !== "" || badPhone;
      const phoneDetails = `<details class="more-opts"${phoneOpen ? " open" : ""}><summary>Add phone number (optional)</summary><div class="more-fields"><div class="field"><label for="phone">Phone (optional)</label><input id="phone" type="tel" placeholder="+33612345678" value="${esc(phone)}" autocomplete="off" aria-invalid="${badPhone ? "true" : "false"}" aria-describedby="phone-why"></div>${phoneHint}</div></details>`;
      const reviewNote =
        typeof youReviewNotice === "string" && youReviewNotice !== ""
          ? `<div class="why" role="status">${esc(youReviewNotice)}</div>`
          : "";
      return `${mark()}<h2 class="q">Is this you?</h2><p class="lead">${lead}</p>${reviewNote}<div class="field"><label for="name">Name</label><input id="name" value="${esc(name)}" autocomplete="off"></div><div class="field"><label for="email">Email (optional)</label><input id="email" type="email" value="${esc(email)}" autocomplete="email"></div>${phoneDetails}<div class="priv">Life uses your name, email and phone to know which messages and mail are yours.</div>`;
    },
  };
}
