// Pure HTML renderers and phone validation for the Windows setup page (`setup.js`).

/** The page's one clock, in ms: every elapsed time and wait on the page reads it (the browser can't import `core/clock`). */
export const pageNow = () => new Date().getTime();

export const E164 = /^\+\d{6,15}$/;
export const cleanPhone = (raw) =>
  String(raw ?? "")
    .trim()
    .replaceAll(/[\s().-]+/g, "");
export const invalidPhone = (raw) =>
  Boolean(raw?.trim()) && !E164.test(cleanPhone(raw));

/** Each Claude attempt owns its command and timer. Retry starts on the failed line with a fresh signal. */
const CLAUDE_INSTALL_TIMEOUT = 600_000;
export const createClaudeLines = ({ command, draw, timeoutMs = 180_000 }) => {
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
    const timer = setTimeout(
      () => controller.abort("timeout"),
      line === login ? timeoutMs : CLAUDE_INSTALL_TIMEOUT
    );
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
          }
        },
        controller.signal
      );
      if (controller.signal.aborted || out.aborted) {
        const reason =
          controller.signal.reason === "timeout"
            ? "Claude took too long."
            : "Cancelled.";
        return {
          ok: false,
          why: `${reason} Try again or choose another account above.`,
        };
      }
      return out.code === 0
        ? { ok: true }
        : { ok: false, why: out.error || line.why };
    } finally {
      clearTimeout(timer);
      if (line.controller === controller) {
        line.controller = undefined;
      }
    }
  };
  return [install, login];
};

/** Runs a setup flow's lines in order; sets `flow.done = true` once every line passes so Continue / key fields unlock. */
export async function runFlowSteps(flow, { before, draw, onStartLine }) {
  if (!flow || flow.running) {
    return false;
  }
  flow.running = true;
  flow.done = false;
  flow.why = "";
  draw();
  if (before) {
    const why = await before();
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
    const isOk =
      typeof outcome === "object" && outcome !== null
        ? outcome.ok === true
        : Boolean(outcome);
    if (!isOk) {
      flow.why =
        (typeof outcome === "object" && outcome !== null && outcome.why) ||
        line.why;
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

/** What connecting would do on Step 5, none while a ticked row connects, and what is left once nothing more can be done here. */
export function sourcesAnswerOf(list, picked) {
  const on = list.filter((x) => picked[x.id] && x.state === "off");
  const ticked = list.filter((x) => picked[x.id] || x.state !== "off");
  if (ticked.length === 0) {
    return "Skip for now";
  }
  if (
    ticked.some(
      (x) =>
        x.id !== "google" &&
        (x.state === "connecting" || x.state === "waiting_on_user")
    )
  ) {
    return null;
  }
  if (on.length > 0) {
    return `Connect ${on.length}`;
  }
  const broken = ticked.filter(
    (x) => x.state === "broken" || x.state === "waiting_on_user"
  ).length;
  return broken > 0 ? `Continue, fix ${broken} later` : "Continue";
}

const farAnswerOf = ({ FAR, aiIntegration, hasEnabledSources, picked }) => {
  if (!hasEnabledSources()) {
    return "Continue";
  }
  const choices = aiIntegration()?.howFarBack?.choices ?? [];
  const at = choices.findIndex((c) => c.from === picked()?.from);
  return at !== -1 ? FAR[at] : null;
};

/** The one cream answer at the foot for `id`, or null while the step has nothing to answer. */
export function stepAnswerOf(id, ctx) {
  const { S, sources } = ctx;
  if ((id === "pair" || id === "agents") && S.app?.started === false) {
    return "Set up Life…";
  }
  switch (id) {
    case "address": {
      const { web } =
        /** @type {{ web?: { address?: string | null, customPick?: string | boolean | null } | null }} */ (
          /** @type {unknown} */ (S)
        );
      return web !== null &&
        web !== undefined &&
        (web.address ?? "") === "" &&
        web.customPick !== true &&
        (typeof web.customPick !== "string" || web.customPick === "")
        ? "Keep random address"
        : "Continue";
    }
    case "ai": {
      return S.flows.ai?.done === true ? "Continue" : null;
    }
    case "agents": {
      return AGENTS.signIn ? null : "Done";
    }
    case "backup": {
      if (S.backupKey) {
        return "I saved it";
      }
      return S.folders.length === 0 ? "Skip for now" : "Back up here";
    }
    case "computer": {
      return "Start";
    }
    case "done": {
      return "Done";
    }
    case "far": {
      return farAnswerOf(ctx);
    }
    case "langs": {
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
    }
    case "sources": {
      const label = sourcesAnswerOf(sources(), S.picked);
      const { settings } =
        /** @type {{ settings?: { sources?: string[] } }} */ (
          /** @type {unknown} */ (S)
        );
      return label === "Skip for now" &&
        settings?.sources?.includes("whatsapp") === true
        ? "Continue"
        : label;
    }
    case "you": {
      return S.name.trim() && !invalidPhone(S.phone) ? "That’s me" : null;
    }
    default: {
      return null;
    }
  }
}

export const esc = (text) =>
  String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The mark: Life's L, in the page's cream (`setup-server.ts` serves it in `currentColor`). */
export const mark = () => '<div class="mark"></div>';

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
export const clock = (since) =>
  since ? `<span class="clock" data-since="${Number(since)}"></span>` : "";

/** A long step's progress: its frame is fixed for the whole run, and `setup.js` fills the label and the bar from each
 * line in place, so a new line never redraws the block or restarts its bar. */
export const progressBlock = (since) =>
  `<div class="tile progress" id="progress" role="status" aria-live="polite"><div class="plabel"></div><div class="bar indet"><i></i></div><div class="pmeta"><span class="ppct"></span>${clock(since)}</div></div>`;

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

/** A step's failure, in the helper's own words. */
export const whyLine = (why) =>
  why ? `<div class="why">${esc(why)}</div>` : "";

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

const flowLineHtml = (flow, id, line, i) => {
  const now = i === flow.at && !flow.done;
  const cls =
    i < flow.at || flow.done ? "done" : now ? (flow.why ? "bad" : "now") : "";
  const cancel =
    now && !flow.why && (line.controller || flow.cancellable)
      ? `<button type="button" class="chip sm" data-cancel="${id}">Cancel</button>`
      : "";
  const right =
    now && !flow.why
      ? `<small><span class="spin"></span>${esc(line.wait)}${clock(line.since)}${cancel}</small>`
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

/** A step's lines that tick themselves: what it runs, the one running, and, when one failed, its why and fix. */
export function flowLines(S, id) {
  const flow = S.flows[id];
  if (!flow) {
    return "";
  }
  const lines = flow.lines.map((line, i) => flowLineHtml(flow, id, line, i));
  const opened =
    flow.running && S.openedUrl
      ? `<div class="opened">Opened in your browser. <a href="${esc(S.openedUrl)}" target="_blank" rel="noreferrer">Open it again</a></div>`
      : "";
  return `<ol class="steps">${lines.join("")}</ol>${opened}`;
}

/** @type {Record<string, { name: string, tone: string }[] | undefined>} */
const PROVIDER_MARKS = {
  both: [
    { name: "claude", tone: "flag" },
    { name: "deepseek", tone: "ai" },
  ],
  claude: [{ name: "claude", tone: "flag" }],
  codex: [{ name: "openai", tone: "fg" }],
  openrouter: [{ name: "deepseek", tone: "ai" }],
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

/** An option card: a radio, optional provider mark, its name, one line of facts and what it costs. */
export function optionCard(o) {
  const fig = o.fig
    ? `<span class="fig">${esc(o.fig)}${o.figSmall ? `<small>${esc(o.figSmall)}</small>` : ""}</span>`
    : "";
  const pick = o.pick ? " <em>Life's pick</em>" : "";
  const { providerId } = /** @type {{ providerId?: string }} */ (
    /** @type {unknown} */ (o)
  );
  const marks =
    typeof providerId === "string" && providerId !== ""
      ? providerMarksHtml(providerId)
      : "";
  return `<button type="button" class="opt" role="radio" ${o.data} aria-checked="${o.chosen}"><i></i>${marks}<span><b>${esc(o.title)}${pick}</b><small>${esc(o.text)}</small></span>${fig}</button>`;
}

const CODEX_BUSY_LABELS = {
  models: "Loading compatible models…",
  removing: "Removing Codex…",
  selecting: "Saving model…",
  updating: "Updating Codex…",
};

const isStringList = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const codexBodyHtml = (S) => {
  if (S.codexBusy) {
    const label = CODEX_BUSY_LABELS[S.codexBusy] ?? "Working…";
    return `<div class="num"><span class="spin"></span>${esc(label)}<button type="button" class="chip sm" data-codex-cancel>Cancel</button></div>`;
  }
  const models = Array.isArray(S.codexModels) ? S.codexModels : [];
  const list =
    models.length > 0
      ? `<div class="vals">${models
          .map(
            (model) =>
              `<button type="button" class="val" data-codex-model="${esc(model)}" aria-pressed="${String(S.codexSelectedModel === model)}">${esc(model)}</button>`
          )
          .join("")}</div>`
      : '<div class="say">No compatible models loaded yet.</div>';
  return `<h3 class="grp">Compatible models</h3>${list}<div class="chips"><button type="button" class="chip sm" data-codex-update>Update Codex</button><button type="button" class="chip sm" data-codex-remove>Remove Codex</button><button type="button" class="chip sm" data-codex-models>Refresh models</button></div>`;
};

/** Codex update, remove and compatible model controls shown inside the existing AI step once Codex setup is done. */
const codexControls = (S) => {
  const isCodex = S.ai === "codex" || (!S.ai && S.settings?.engine === "codex");
  const { app, flows, settings } =
    /** @type {{ app?: { started?: boolean }, flows?: { ai?: { done?: boolean, running?: boolean } }, settings?: { engine?: string } }} */ (
      /** @type {unknown} */ (S)
    );
  const aiFlow = flows?.ai;
  const ready =
    aiFlow !== undefined
      ? aiFlow.done === true && aiFlow.running !== true
      : app?.started === true && settings?.engine === "codex";
  if (!isCodex || !ready) {
    return "";
  }
  const status = S.codexStatus
    ? `<div class="say ok">${esc(S.codexStatus)}</div>`
    : "";
  const retry = S.codexLastAction
    ? '<button type="button" class="chip sm" data-codex-retry>Try again</button>'
    : "";
  const why = S.codexWhy
    ? `<div class="why">${esc(S.codexWhy)}${retry}</div>`
    : "";
  const updatesNote =
    S.app?.updateChecks === false
      ? "Automatic update checks are off in Settings."
      : "Automatic update checks follow Settings.";
  return `<details class="codex-advanced"><summary>Advanced settings</summary><div class="tile">${codexBodyHtml(S)}${status}${why}<div class="priv">${updatesNote}</div></div></details>`;
};

const patchCodex = (S, patch) => {
  Object.assign(S, patch);
};

const updatedStatusOf = (version) =>
  version ? `Updated Codex to ${version}.` : "Codex is up to date.";

const beginCodexAction = (ctx, kind, isClearingStatus) => {
  ctx.aborts.action?.abort();
  const controller = new AbortController();
  Object.assign(ctx.aborts, { action: controller });
  patchCodex(ctx.state, {
    codexBusy: kind,
    ...(isClearingStatus ? { codexStatus: "" } : {}),
    codexWhy: "",
  });
  ctx.draw();
  return controller.signal;
};

const finishCodexAction = (ctx, patch) => {
  Object.assign(ctx.aborts, { action: undefined });
  patchCodex(ctx.state, { ...patch, codexBusy: "" });
  ctx.draw();
};

const recordCodexFailure = (ctx, action, why) => {
  finishCodexAction(ctx, { codexLastAction: action, codexWhy: why });
};

const runCodexManaged = async (ctx, opts) => {
  let result;
  if (!ctx.state.codexBusy) {
    const signal = beginCodexAction(ctx, opts.busy, opts.clearStatus);
    const out = await ctx.command(opts.args, undefined, opts.onLine, signal);
    if (out.aborted || out.code !== 0) {
      recordCodexFailure(
        ctx,
        opts.action,
        out.aborted ? "Cancelled." : out.error || opts.fallbackError
      );
    } else {
      result = out;
    }
  }
  return result;
};

const loadCodexModels = async (ctx) => {
  const out = await runCodexManaged(ctx, {
    action: { kind: "models" },
    args: ["sign-in", "codex", "models"],
    busy: "models",
    clearStatus: false,
    fallbackError: "Couldn’t load compatible Codex models.",
  });
  if (!out) {
    return false;
  }
  const parsed = ctx.json(out.out);
  if (!isStringList(parsed)) {
    recordCodexFailure(
      ctx,
      { kind: "models" },
      "Couldn’t load compatible Codex models."
    );
    return false;
  }
  const kept = parsed.includes(ctx.state.codexSelectedModel)
    ? ctx.state.codexSelectedModel
    : "";
  finishCodexAction(ctx, {
    codexLastAction: undefined,
    codexModels: parsed,
    codexSelectedModel: kept,
  });
  return true;
};

const selectCodexModel = async (ctx, model) => {
  if (!model) {
    return false;
  }
  const out = await runCodexManaged(ctx, {
    action: { kind: "select", model },
    args: ["sign-in", "codex", "model", model],
    busy: "selecting",
    clearStatus: true,
    fallbackError: `Couldn’t select ${model}.`,
  });
  if (!out) {
    return false;
  }
  finishCodexAction(ctx, {
    codexLastAction: undefined,
    codexSelectedModel: model,
    codexStatus: `Model set to ${model}.`,
  });
  return true;
};

const updateCodexBinary = async (ctx) => {
  let version = "";
  const out = await runCodexManaged(ctx, {
    action: { kind: "update" },
    args: ["sign-in", "codex", "update"],
    busy: "updating",
    clearStatus: true,
    fallbackError: "Codex couldn’t update.",
    onLine: (line) => {
      if (line.startsWith("updated: ")) {
        version = line.slice("updated: ".length).trim();
      }
    },
  });
  if (!out) {
    return false;
  }
  await ctx.readState?.();
  finishCodexAction(ctx, {
    codexLastAction: undefined,
    codexStatus: updatedStatusOf(version),
  });
  await loadCodexModels(ctx);
  return true;
};

const removeCodexBinary = async (ctx) => {
  const out = await runCodexManaged(ctx, {
    action: { kind: "remove" },
    args: ["sign-in", "codex", "remove"],
    busy: "removing",
    clearStatus: true,
    fallbackError: "Codex couldn’t be removed.",
  });
  if (!out) {
    return false;
  }
  Object.assign(ctx.state.flows, { ai: undefined });
  await ctx.readState?.();
  finishCodexAction(ctx, {
    codexLastAction: undefined,
    codexModels: [],
    codexSelectedModel: "",
    codexStatus: "Codex removed. Your sign-in and pending work were kept.",
  });
  return true;
};

const retryCodexAction = (ctx) => {
  const last = ctx.state.codexLastAction;
  const actions = {
    models: () => loadCodexModels(ctx),
    remove: () => removeCodexBinary(ctx),
    select: () => selectCodexModel(ctx, last?.model ?? ""),
    update: () => updateCodexBinary(ctx),
  };
  return actions[last?.kind]?.() ?? Promise.resolve(false);
};

const CODEX_WAIT_TEXT = {
  installing: "Installing Codex…",
  "signing-in": "Waiting for sign-in…",
  "signing-in-again": "One more sign-in, for Life’s memory…",
};

const updateCodexWait = (ctx, line, text) => {
  const nextWait = CODEX_WAIT_TEXT[text] ?? "";
  if (nextWait) {
    Object.assign(line, { wait: nextWait });
    ctx.draw();
  }
};

const finishCodexInstallLine = async (ctx, line, out) => {
  if (out.aborted) {
    return { ok: false, why: "Cancelled." };
  }
  if (out.code !== 0) {
    return { ok: false, why: out.error || line.why };
  }
  patchCodex(ctx.state, { codexStatus: "", codexWhy: "" });
  await loadCodexModels(ctx);
  return { ok: true };
};

const runCodexInstallLine = async (ctx, line) => {
  ctx.aborts.ai?.abort();
  const controller = new AbortController();
  Object.assign(ctx.aborts, { ai: controller });
  Object.assign(line, { wait: "Checking Codex…" });
  ctx.draw();
  try {
    const out = await ctx.command(
      ["sign-in", "codex"],
      undefined,
      (text) => updateCodexWait(ctx, line, text),
      controller.signal
    );
    return await finishCodexInstallLine(ctx, line, out);
  } finally {
    Object.assign(ctx.aborts, { ai: undefined });
  }
};

const runCodexTapQuiet = (work) => {
  work().catch(() => {
    // Action failures are recorded on `codexWhy`.
  });
};

const codexTapActionOf = (ctx, dataset) => {
  const candidates = [
    [dataset.cancel === "ai", () => ctx.aborts.ai?.abort()],
    [dataset.codexCancel !== undefined, () => ctx.aborts.action?.abort()],
    [
      Boolean(dataset.codexModel),
      () => runCodexTapQuiet(() => selectCodexModel(ctx, dataset.codexModel)),
    ],
    [
      dataset.codexModels !== undefined,
      () => runCodexTapQuiet(() => loadCodexModels(ctx)),
    ],
    [
      dataset.codexRemove !== undefined,
      () => runCodexTapQuiet(() => removeCodexBinary(ctx)),
    ],
    [
      dataset.codexRetry !== undefined,
      () => runCodexTapQuiet(() => retryCodexAction(ctx)),
    ],
    [
      dataset.codexUpdate !== undefined,
      () => runCodexTapQuiet(() => updateCodexBinary(ctx)),
    ],
  ];
  return candidates.find(([isMatch]) => Boolean(isMatch))?.[1];
};

const isCodexTapHandled = (ctx, el) => {
  const action = codexTapActionOf(ctx, el.dataset);
  if (!action) {
    return false;
  }
  action();
  return true;
};

/** Builds managed Codex actions bound to the shared setup state and command runner. */
const createCodexActions = (deps) => {
  const ctx = { ...deps, aborts: { action: undefined, ai: undefined } };
  return {
    cancelAction: () => {
      ctx.aborts.action?.abort();
    },
    cancelAiFlow: () => {
      ctx.aborts.ai?.abort();
    },
    codexLines: () => {
      const line = {
        fix: "Try again",
        run: () => runCodexInstallLine(ctx, line),
        t: "Install and sign in to Codex",
        wait: "Checking Codex…",
        why: "Codex couldn’t finish setup.",
      };
      return [line];
    },
    isCodexTap: (el) => isCodexTapHandled(ctx, el),
    loadModels: () => loadCodexModels(ctx),
    remove: () => removeCodexBinary(ctx),
    retryAction: () => retryCodexAction(ctx),
    selectModel: (model) => selectCodexModel(ctx, model),
    update: () => updateCodexBinary(ctx),
  };
};

/**
 * One agent account as T3 lists it (`agent-service providers`' rows, `ProviderRow`).
 * @typedef {{ account?: string, canAddAccount: boolean, canInstall: boolean, canRemove: boolean, canSignIn: boolean, canSignOut: boolean, canUpdate: boolean,
 *   enabled: boolean, instanceId: string, label: string, note?: string, ready: boolean, signedIn: boolean }} AgentRow
 * A sign-in T3 runs (`SignInStep`).
 * @typedef {{ fields?: { label: string, name: string, secret: boolean }[], flowId?: string, interactionId?: string,
 *   message?: string, pasteBack?: string, phase: string, terminal?: boolean, url?: string, userCode?: string }} AgentStep
 */

/** The agents page's own state, typed (the page's `S` declares no shape): his accounts as T3 lists them (none until
 * read), a sign-in he started, the account whose Sign out or Remove he tapped (each asks once), and why the last ask
 * failed. */
export const AGENTS = {
  /** @type {AgentRow[] | undefined} */
  rows: undefined,
  /** @type {{ instanceId: string, step: AgentStep } | undefined} */
  signIn: undefined,
  /** @type {string | undefined} */
  removing: undefined,
  /** @type {string | undefined} */
  signingOut: undefined,
  why: "",
};

/** Whether `value` is T3's list of accounts. Pure.
 * @param {unknown} value
 * @returns {value is AgentRow[]} */
export const isAgentRows = (value) =>
  Array.isArray(value) &&
  value.every(
    (row) => typeof row === "object" && row !== null && "instanceId" in row
  );

/** Whether `value` is a sign-in's step from T3. Pure.
 * @param {unknown} value
 * @returns {value is AgentStep} */
export const isAgentStep = (value) =>
  typeof value === "object" && value !== null && "phase" in value;

/** A command's JSON answer, or null. Pure.
 * @param {string} text
 * @returns {unknown} */
export const parsedOf = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** One agent account's line as T3 tells it: signed in (with the account), ready, off, or T3's own words.
 * @param {AgentRow} a */
const agentStateOf = (a) => {
  if (!a.enabled) {
    return "Off";
  }
  if (a.signedIn) {
    return a.account === undefined ? "Signed in" : `Signed in as ${a.account}`;
  }
  if (AGENTS.signIn?.instanceId === a.instanceId) {
    return "Signing in…";
  }
  if (a.canInstall) {
    return "Not installed";
  }
  if (a.canSignIn) {
    return "Not signed in";
  }
  return a.note ?? (a.ready ? "Not signed in" : "Not ready");
};

const AGENT_CANCEL =
  '<button type="button" class="chip" data-agent-cancel>Cancel</button>';

/** A running sign-in: the page T3 opened, the code to enter there, and what he pastes or types back.
 * @param {AgentRow} a */
const agentSignInOf = (a) => {
  const flow = AGENTS.signIn;
  if (flow?.instanceId !== a.instanceId) {
    return "";
  }
  const { step } = flow;
  if (step.terminal === true) {
    return `<div class="say">This account requires signing in from a terminal.</div><div class="chips">${AGENT_CANCEL}</div>`;
  }
  const page =
    step.url === undefined
      ? step.phase === "starting"
        ? '<div class="say">Preparing to sign in.</div>'
        : ""
      : `<div class="say">${step.pasteBack === "code" ? "Copy the code from the other tab, then come back here." : "Finish signing in on the page in your browser."} <a href="${esc(step.url)}" target="_blank" rel="noopener noreferrer">Open it again</a></div>`;
  const code =
    step.userCode === undefined
      ? ""
      : `<div class="kv"><span>Code</span><b>${esc(step.userCode)}</b></div>`;
  const paste =
    step.pasteBack === undefined
      ? ""
      : `<div class="field"><label for="agent-paste">${step.pasteBack === "code" ? "Paste the code from the page" : "Paste the address the page ended on"}</label><input type="password" id="agent-paste" autocomplete="off" spellcheck="false"></div>`;
  const fields = (step.fields ?? [])
    .map(
      (f) =>
        `<div class="field"><label for="agent-field-${esc(f.name)}">${esc(f.label)}</label><input id="agent-field-${esc(f.name)}" data-agent-field="${esc(f.name)}" type="${f.secret ? "password" : "text"}" autocomplete="off"></div>`
    )
    .join("");
  const finish =
    paste !== "" || fields !== ""
      ? '<button type="button" class="chip" data-agent-finish>Continue</button>'
      : "";
  return `${page}${code}${paste}${fields}<div class="chips">${finish}${AGENT_CANCEL}</div>`;
};

/** The controls T3 says apply to an account now; Sign out and Remove ask once first.
 * @param {AgentRow} a */
const agentChipsOf = (a) => {
  const id = esc(a.instanceId);
  if (AGENTS.signIn?.instanceId === a.instanceId) {
    return "";
  }
  if (AGENTS.signingOut === a.instanceId) {
    return `<div class="say">Sign out of ${esc(a.label)}? This signs you out across this computer and stops any running agents.</div><div class="chips"><button type="button" class="chip" data-agent-leave="${id}">Sign out</button><button type="button" class="chip" data-agent-stay>Cancel</button></div>`;
  }
  if (AGENTS.removing === a.instanceId) {
    return `<div class="say">Remove ${esc(a.label)}? Agents set to use it will stop.</div><div class="chips"><button type="button" class="chip" data-agent-drop="${id}">Remove</button><button type="button" class="chip" data-agent-keep>Cancel</button></div>`;
  }
  const chips = [
    a.canInstall
      ? `<button type="button" class="chip" data-agent-install="${id}">Install</button>`
      : "",
    a.canSignIn
      ? `<button type="button" class="chip" data-agent-sign-in="${id}">Sign in</button>`
      : "",
    a.canUpdate
      ? `<button type="button" class="chip" data-agent-update="${id}">Update</button>`
      : "",
    a.canSignOut
      ? `<button type="button" class="chip" data-agent-sign-out="${id}">Sign out</button>`
      : "",
    a.canAddAccount
      ? `<button type="button" class="chip" data-agent-add-account="${id}">Add another account</button>`
      : "",
    a.canRemove
      ? `<button type="button" class="chip" data-agent-remove="${id}">Remove</button>`
      : "",
    a.enabled
      ? `<button type="button" class="chip" data-agent-off="${id}">Turn off</button>`
      : `<button type="button" class="chip" data-agent-on="${id}">Turn on</button>`,
  ].join("");
  return `<div class="chips">${chips}</div>`;
};

/** AI accounts: the AI accounts T3 runs his agents on, each turned on or off and signed in through T3. */
export function agentsPage() {
  const lead =
    '<p class="lead">Sign in to the subscription you chose in setup. If you have several accounts, pick one in Settings › Agents › Agents run on.</p>';
  if (AGENTS.rows === undefined) {
    return `${mark()}<h2 class="q">AI accounts</h2>${lead}<div class="say">${AGENTS.why === "" ? "Checking accounts…" : ""}</div>${whyLine(AGENTS.why)}`;
  }
  // The why sits in a block that is always there, so a refusal redraws it alone and never blanks what he typed.
  const rows = AGENTS.rows
    .map(
      (a) =>
        `<div class="tile"><div class="kv"><span>${esc(a.label)}</span><b>${esc(agentStateOf(a))}</b></div>${a.signedIn && a.note !== undefined ? `<div class="say">${esc(a.note)}</div>` : ""}${agentSignInOf(a)}${agentChipsOf(a)}</div>`
    )
    .join("");
  return `${mark()}<h2 class="q">AI accounts</h2>${lead}${rows}<div${AGENTS.why ? "" : " hidden"}>${whyLine(AGENTS.why)}</div><div class="priv">Each account signs in on its own site. Life never stores passwords.</div>`;
}

/** Builds each setup step's HTML renderer from shared state `S` and host helpers. */
export function createStepsUI(ctx) {
  const {
    AI_PICKS,
    LANGS,
    aiIntegration,
    aiPicks,
    hasEnabledSources,
    integrationWithId,
    phoneOriginProblem,
    picked,
    provider,
    sources,
  } = ctx;
  const S = ctx.S ?? ctx.state;
  return {
    agents: () => agentsPage(),
    ai() {
      const running = S.flows.ai?.running === true;
      const picks =
        /** @type {{ id: string, fig?: string, figSmall?: string, line: string, name: string }[]} */ (
          /** @type {unknown} */ (
            typeof aiPicks === "function" ? aiPicks() : (AI_PICKS ?? [])
          )
        );
      const selected = S.ai ?? (S.app?.started ? S.settings?.engine : null);
      /** @param {{ id: string, fig?: string, figSmall?: string, line: string, name: string }} pick */
      const cardOf = (pick) =>
        optionCard({
          chosen: String(selected === pick.id),
          data: `data-ai="${pick.id}"${running ? " disabled" : ""}`,
          fig: pick.fig,
          figSmall: pick.figSmall,
          providerId: pick.id,
          text: pick.line,
          title: pick.name,
        });
      const primary = picks.slice(0, 2);
      const secondary = picks.slice(2);
      const primaryCards = primary.map(cardOf).join("");
      const secondarySelected = secondary.some((pick) => selected === pick.id);
      const more =
        secondary.length > 0
          ? `<details class="more-opts"${secondarySelected ? " open" : ""}><summary>More options</summary><div class="opts">${secondary.map(cardOf).join("")}</div></details>`
          : "";
      const flow = S.flows.ai
        ? `<div class="tile">${flowLines(S, "ai")}</div>`
        : "";
      const later =
        selected === "claude" &&
        S.app?.started &&
        S.flows.ai?.why &&
        !running &&
        !S.needsAI
          ? '<div class="chips"><button type="button" class="chip" data-skip>Set up Claude later</button></div><div class="priv">You can pair your phone now. Memory needs Claude. Return to setup from the Life tray icon to sign in.</div>'
          : "";
      const codex = codexControls(S);
      const privacy =
        selected === "openrouter"
          ? `<div class="priv">OpenRouter keeps no copy, and Life only uses providers that promise to keep nothing (zero data retention). Life caps your key at $20; change it on OpenRouter any time.</div>`
          : "";
      return `${mark()}<h2 class="q">Which AI should Life use for memory?</h2><p class="lead">Your agents send work and context to the ChatGPT or Claude subscription you choose here unless you’ve already picked an agent account. DeepSeek alone is for memory only.</p><div class="opts">${primaryCards}</div>${more}${flow}${later}${codex}${privacy}`;
    },
    backup() {
      if (S.backupKey) {
        return `${mark()}<h2 class="q">Keep this key somewhere safe</h2><p class="lead">It opens your backup if this PC is lost. It is shown only now.</p><div class="key">${esc(S.backupKey)}</div><div class="chips"><button type="button" class="chip" data-copy>Copy</button></div><div class="priv">Without this key nobody can read the copy: not ${esc(provider())}, not Life's developer.</div>`;
      }
      if (S.folders.length === 0) {
        const folderState =
          /** @type {{ backupWhy?: string, checkedFolders?: boolean, checkingFolders?: boolean }} */ (
            /** @type {unknown} */ (S)
          );
        const body =
          folderState.checkingFolders === true ||
          folderState.checkedFolders !== true
            ? '<div class="tile"><div class="num"><span class="spin"></span>Looking for cloud folders…</div></div>'
            : `<div class="tile">${folderState.backupWhy !== undefined && folderState.backupWhy !== "" ? whyLine(folderState.backupWhy) : '<div class="say">Life hasn’t found a cloud folder on this PC yet.</div>'}<div class="say">Open OneDrive or Google Drive and sign in, then check again. You can also skip for now and add a backup later.</div><div class="chips"><button type="button" class="chip" data-refresh-folders>Check again</button></div></div>`;
        return `${mark()}<h2 class="q">Where should Life keep a copy?</h2><p class="lead">Every night, encrypted, so a lost PC loses nothing.</p>${body}${whyLine(S.saveWhy)}`;
      }
      const cards = S.folders
        .map((folder) =>
          optionCard({
            chosen: String(S.folder?.path === folder.path),
            data: `data-bk="${esc(folder.path)}"`,
            fig: "",
            text: "Found on this PC",
            title: folder.name,
          })
        )
        .join("");
      return `${mark()}<h2 class="q">Where should Life keep a copy?</h2><p class="lead">Choose a folder for nightly encrypted backups. The first backup runs overnight.</p><div class="opts">${cards}</div><div class="tile"><div class="say">Life keeps its folder downloaded on this PC, so the copy never leaves it first.</div></div><div class="chips"><button type="button" class="chip" data-skip>Skip for now</button></div><div class="priv">Only a locked copy goes there. Its key stays with you.</div>${whyLine(S.saveWhy)}`;
    },
    computer() {
      const pc = S.computer;
      return `${mark()}<h2 class="q">Welcome to Life</h2><p class="lead">Life keeps your memory on this PC. Nothing of yours goes anywhere you don’t choose.</p><div class="tile"><div class="kv"><span>This PC</span><b>${esc(pc?.line ?? (pc === false ? "Life couldn’t read this PC. You can still go on." : "Reading this PC…"))}</b></div>${pc ? `<div class="say">${pc.speech ? "You can transcribe recordings on this PC, even offline." : pc.capable ? "It can hear your voice itself." : "This build doesn’t include local transcription. If you turn on cloud transcription, whole recordings go to Microsoft Azure via OpenRouter with zero retention required."}</div>` : ""}</div><label class="priv"><input type="checkbox" data-setup-report${S.settings.reporting?.setup === false ? "" : " checked"}> Send setup progress (steps, errors, how long they take; never your data) to Life’s developer until setup is done</label>`;
    },
    far() {
      if (!hasEnabledSources()) {
        return `${mark()}<h2 class="q">How far back should Life read?</h2><p class="lead">No sources connected yet. Life starts from today, and you can add sources any time.</p>`;
      }
      const far = aiIntegration()?.howFarBack;
      if (far) {
        S.farSince = undefined;
      }
      if (!far) {
        S.farSince ??= pageNow();
        const slow = `<div class="say" hidden data-show-after="${S.farSince + 90_000}">This is taking longer than usual. You can skip it and Life starts from today.</div>`;
        return `${mark()}<h2 class="q">How far back should Life read?</h2><p class="lead">Life reads in the background, newest first. You can use it from tonight.</p><div class="num"><span class="spin"></span>Reading what your sources hold…${clock(S.farSince)}</div>${slow}<div class="chips"><button type="button" class="chip" data-skip>Skip for now</button></div>`;
      }
      const held = S.ints.filter(
        (x) => x.group === "sources" && x.state !== "off" && x.holds
      );
      const holding = held.length
        ? `<div class="tile">${held.map((x) => `<div class="kv"><span>${esc(x.name)}</span><b>${esc(x.holds)}</b></div>`).join("")}</div>`
        : "";
      const cards = far.choices
        .map((choice) =>
          optionCard({
            chosen: String(picked()?.from === choice.from),
            data: `data-far="${esc(choice.from)}"`,
            fig:
              choice.usd === undefined
                ? "On your plan"
                : `about $${Math.round(choice.usd)}`,
            pick: Boolean(choice.pick),
            text:
              choice.hours < 8
                ? "ready tonight"
                : `about ${Math.round(choice.hours)} hours`,
            title: choice.label,
          })
        )
        .join("");
      return `${mark()}<h2 class="q">How far back should Life read?</h2><p class="lead">Life reads in the background, newest first. You can use it from tonight.</p>${holding}<div class="opts">${cards}</div><div class="priv">Read by ${esc(aiIntegration()?.name ?? "the AI you chose")}, on your own account. Your pick is your OK: Life never asks again for this.</div>${whyLine(S.saveWhy)}`;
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
        const options = [
          ["ultra", "Parakeet Ultra"],
          ["v3", "Parakeet v3"],
          ["mai", "Cloud"],
        ]
          .map(
            ([value, label]) =>
              `<button type="button" class="val" data-speech="${value}" aria-pressed="${selected === value}">${label}</button>`
          )
          .join("");
        const notice =
          selected === S.computer.speech.recheck
            ? '<div class="say">Transcription is paused. Life needs to check your saved model again. If files are missing, Life will download them.</div>'
            : "";
        const local = `${notice}<div class="say">Transcribe on this PC in ${esc(S.computer.localLanguages.join(", "))}. Other languages stay on this PC too.</div><div class="priv">${selected === S.computer.speech.model ? "Installed on this PC." : "Keep 12 GB free for setup. Life installs speech in the background. You can continue or close setup."}</div><div class="chips"><button type="button" class="chip" data-skip>Skip for now</button></div>`;
        const cloud = `<div class="say">Life sends whole recordings to Microsoft Azure via OpenRouter.</div><div class="priv">Zero retention required. Charged by use. Vocabulary hints may include names.</div>${key}`;
        return `${mark()}<h2 class="q">Which languages are spoken around you?</h2><div class="vals">${pills}</div><p class="lead">Choose how Life transcribes recordings.</p><div class="vals">${options}</div><div class="tile">${selected === "mai" ? cloud : local}</div>${whyLine(S.saveWhy)}`;
      }
      return `${mark()}<h2 class="q">Which languages are spoken around you?</h2><p class="lead">So Life hears your day right. Tick every one, even the occasional.</p><div class="vals">${pills}</div><div class="tile"><div class="say">This build offers cloud transcription only. If you choose it, Life sends whole recordings.</div>${key}<div class="priv">Sent to Microsoft Azure via OpenRouter with zero retention required, charged by use. Vocabulary hints may include names.</div></div>${whyLine(S.saveWhy)}`;
    },
    address() {
      /** @typedef {{ address?: string | null, name?: string | null, canChange?: boolean, pendingName?: string | null, refused?: string | null, customPick?: string | boolean | null, renewFailed?: string | null }} SetupWeb */
      const state =
        /** @type {{ web?: SetupWeb | null, webMessage?: string, webName?: string, checkedName?: string, app?: { phonePaired?: boolean } | null }} */ (
          /** @type {unknown} */ (S)
        );
      const { web } = state;
      const title = `${mark()}<h2 class="q">Your web address</h2>`;
      if (web === null || web === undefined) {
        return (
          title +
          '<p class="lead">You can continue and choose an address later from setup.</p>' +
          whyLine(state.webMessage)
        );
      }
      /** @param {...(string | null | undefined)} values */
      const firstNonEmpty = (...values) =>
        values.find(
          (value) => value !== null && value !== undefined && value !== ""
        ) ?? "";
      const hasAddress = Boolean(web.address);
      const hasPending = Boolean(web.pendingName);
      const current = firstNonEmpty(web.address, web.name, "A random name");
      const details = hasAddress
        ? web.canChange === true
          ? "You can change this random address once. The old address stays active. Changing the sign-in address may require connected apps to sign in again."
          : "This address is reserved for this PC."
        : "Life checks availability and reserves your choice after your iPhone proves this installation. If the name is taken, return to Web address in setup.";
      const notice = hasPending
        ? `Finishing ${
            web.pendingName ?? ""
          }.hostedbyme.app. Life will retry automatically.`
        : web.refused;
      const checked =
        (state.checkedName ?? "") !== "" && state.checkedName === state.webName;
      const choose = (!hasAddress || web.canChange === true) && !hasPending;
      const action =
        !hasAddress && state.app?.phonePaired !== true
          ? '<button type="button" class="chip" data-web="save">Save for pairing</button>'
          : '<button type="button" class="chip" data-web="check">Check availability</button>';
      const field = choose
        ? `<div class="field"><label for="web-name">Choose a name before .hostedbyme.app</label><input id="web-name" maxlength="30" placeholder="your-name" autocomplete="off" spellcheck="false" value="${esc(state.webName ?? "")}"></div><div class="chips">${action}${checked ? `<button type="button" class="chip" data-web="use">${hasAddress ? "Change address once" : "Use this name"}</button>` : ""}${web.customPick === true || (typeof web.customPick === "string" && web.customPick !== "") ? '<button type="button" class="chip" data-web="random">Use a random name</button>' : ""}</div>`
        : "";
      return `${title}<p class="lead">${esc(current)}</p><div class="tile"><div class="say">${details}</div><div class="priv">Names appear in public certificate logs. Checking sends the name to Life’s relay. A separate connector address stays unchanged.</div>${field}<div role="status" class="say">${esc(firstNonEmpty(state.webMessage, notice, web.renewFailed))}</div></div>`;
    },
    pair() {
      if (S.app?.started !== true) {
        return `${mark()}<h2 class="q">Pair an app</h2>`;
      }
      const { pairedAtEntry } = S;
      const originWhy = phoneOriginProblem();
      const badge = pairedAtEntry ? "" : "<i>2</i>";
      const heading = pairedAtEntry
        ? ""
        : `<div class="num">${badge}Then open Life and scan this</div>`;
      // Waiting has a clock, and after 3 minutes says what to check, with a new code and a way to finish without it.
      const late = `<div class="tile late" hidden data-show-after="${S.pairSince + PAIR_LATE_MS}"><div class="say"><b>Not paired yet.</b> Check that:</div><ul class="checks"><li>Life is open on your iPhone and you scanned this code from it</li><li>The app says it’s connected to this PC</li><li>The code is less than 5 minutes old</li></ul><div class="chips"><button type="button" class="chip" data-code>New code</button><button type="button" class="chip" data-pair-later>Skip, pair later from the tray</button></div></div>`;
      const waiting = pairedAtEntry
        ? ""
        : `<div class="num"><span class="spin"></span>Waiting for your phone…${clock(S.pairSince)}</div>${late}`;
      const codeLine = S.code
        ? `<div class="code">Pairing code: <b>${esc(S.code)}</b></div>`
        : "";
      const qrBlock = S.link
        ? `<div class="qr" id="qr"></div>${codeLine}`
        : `<button type="button" class="chip" data-code>Show the code</button>${whyLine(S.saveWhy)}`;
      const scan = originWhy
        ? `<div class="num">${badge}Set a reachable HTTPS address first</div><div class="why">${esc(originWhy)}</div><div class="field"><label for="origin">HTTPS address (tunnel)</label><input id="origin" placeholder="https://life.example.com" value="${esc(S.origin)}" autocomplete="off"></div><div class="chips"><button type="button" class="chip" data-save-origin>Save address</button></div>${whyLine(S.originWhy)}`
        : `${heading}${qrBlock}`;
      if (pairedAtEntry) {
        return `${mark()}<h2 class="q">Pair an app</h2><p class="lead">Scan with Life on your iPhone, or type the pairing code in any app you connect.</p><div class="qrw">${scan}</div>`;
      }
      return `${mark()}<h2 class="q">Now your iPhone</h2><p class="lead">Everything else happens on your phone, with Life.</p><div class="two-up"><div class="num"><i>1</i>Install Life from TestFlight on your iPhone.</div><div><div class="qrw">${scan}</div></div></div>${originWhy ? "" : waiting}`;
    },
    done() {
      const voice = (S.settings?.sources ?? []).includes("voice");
      const transcriber = S.settings?.voice?.transcriber;
      const reading = hasEnabledSources()
        ? "Life is reading your chats and mail, newest first, and building your memory from them."
        : "Life starts from today. Add chats and mail any time from Set up Life… in the tray.";
      const voiceWhere =
        transcriber === "local"
          ? "Your voice notes are transcribed here on this PC."
          : transcriber === "mai"
            ? "Your voice notes are transcribed in the cloud, as you chose."
            : "Your voice notes are transcribed as you chose in setup.";
      const voiceLine = voice ? `<li>${voiceWhere}</li>` : "";
      // What's next on the phone follows whether one is paired now, so a phone paired later, or a reload, reads right.
      const phone =
        S.app?.phonePaired === true
          ? "<li>Record a voice note, or ask Life a question.</li><li>Your requests and answers show up there.</li>"
          : "<li>Pair your iPhone when you’re ready: right-click the Life icon, then <b>Pair an app…</b></li>";
      return `${mark()}<h2 class="q">Life is set up</h2><p class="lead">You can close this page. Life keeps running in the background.</p><div class="tile"><h3 class="grp">Now, on this PC</h3><ul class="checks"><li>${reading}</li>${voiceLine}<li>Ask Life uses your chosen AI account. Check <b>AI accounts</b> before asking a question.</li></ul></div><div class="tile"><h3 class="grp">Where Life lives</h3><ul class="checks"><li>The <b>L</b> icon in the taskbar, by the clock (it may be under the ^ arrow).</li><li>Right-click it for <b>AI accounts…</b>, <b>Set up Life…</b>, <b>Pair an app…</b> and <b>Quit Life</b>.</li></ul></div><div class="tile"><h3 class="grp">Next, on your iPhone</h3><ul class="checks">${phone}</ul></div><div class="chips"><button type="button" class="chip" data-accounts>AI accounts</button><button type="button" class="chip" data-web="open">Web address</button><button type="button" class="chip" data-review>Review setup</button></div><div class="say closed" hidden id="closed">Your browser kept this tab open. You can close it now.</div>`;
    },
    sources() {
      const list = sources();
      const rows = list
        .map((x) => {
          const ticked = Boolean(S.picked[x.id]) || x.state !== "off";
          const value = x.value
            ? `<span class="vl"><q>${esc(x.value.ask)}</q> <span>${esc(x.value.answer)}</span></span>`
            : "";
          const why = S.rowWhy?.[x.id]
            ? `<span class="why">${esc(S.rowWhy[x.id])}</span>`
            : `<span class="priv">${esc(x.privacy)}</span>`;
          const state = ticked ? srcState(x) : "";
          return `<button type="button" class="irow" role="checkbox" data-src="${esc(x.id)}" aria-checked="${ticked}"><span class="tk"></span><span class="tx"><b>${esc(x.name)}</b>${value}${why}</span><span class="st">${state}</span></button>`;
        })
        .join("");
      const google = integrationWithId("google")?.state;
      const googleConnected = google === "working";
      const retryGoogle = google === "broken" || google === "waiting_on_user";
      const anotherGoogle =
        googleConnected || retryGoogle
          ? `<div class="tile"><div class="field"><label for="extra-google">${retryGoogle ? "Reconnect Google" : "Add another Google account"}</label><input id="extra-google" placeholder="work@example.com" value="${esc(S.extraGoogle)}" autocomplete="off"></div><div class="chips"><button type="button" class="chip" data-add-google>Connect account</button></div>${whyLine(S.rowWhy.google)}</div>`
          : S.picked.google
            ? `<div class="field"><label for="email">Google email</label><input id="email" type="email" value="${esc(S.email)}" autocomplete="email"></div>`
            : "";
      const sourceRows = /** @type {{ id: string, state: string }[]} */ (
        /** @type {unknown} */ (list)
      );
      const { busy, picked: pickedSources } =
        /** @type {{ busy?: unknown, picked: Record<string, boolean | undefined> }} */ (
          /** @type {unknown} */ (S)
        );
      const hasTicked = sourceRows.some(
        (x) => pickedSources[x.id] === true || x.state !== "off"
      );
      const skip = hasTicked
        ? `<div class="chips"><button type="button" class="chip" data-skip-sources${busy !== null && busy !== undefined ? " disabled" : ""}>Skip for now</button></div>`
        : "";
      return `${mark()}<h2 class="q">What should Life read?</h2><p class="lead">The more it reads, the more it can answer. Tick what you want; add the rest any time.</p><div class="rows">${rows}</div>${anotherGoogle}${skip}`;
    },
    you() {
      const phoneHint = invalidPhone(S.phone)
        ? `<div class="why">Use international format, like +33612345678, or leave blank.</div>`
        : "";
      return `${mark()}<h2 class="q">Is this you?</h2><p class="lead">Read from this PC. Life calls you by your first name.</p><div class="field"><label for="name">Name</label><input id="name" value="${esc(S.name)}" autocomplete="off"></div><div class="field"><label for="email">Email</label><input id="email" value="${esc(S.email)}" autocomplete="off"></div><div class="field"><label for="phone">Phone (optional)</label><input id="phone" placeholder="+33612345678" value="${esc(S.phone)}" autocomplete="off"></div>${phoneHint}<div class="priv">Life uses your name and phone to know which messages are yours. You can change the Google address when you connect.</div>`;
    },
  };
}

export { createCodexActions };
