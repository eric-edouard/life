// Codex management controls, AI accounts rendering, and shared HTML helpers for the Windows setup page (`setup.js`).

/** A setup he stopped: what he can do now, by the buttons' own names. */
export const CANCELLED = "Cancelled. Try again, or press Change account.";

/** @param {unknown} text */
export const esc = (text) =>
  (typeof text === "string" ||
  typeof text === "number" ||
  typeof text === "boolean"
    ? String(text)
    : ""
  )
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** The mark: Life's L, in the page's cream (`setup-server.ts` serves it in `currentColor`). */
export const mark = () => '<div class="mark"></div>';

/** A step's failure, in the helper's own words.
 * @param {unknown} why */
export const whyLine = (why) =>
  typeof why === "string" && why !== ""
    ? `<div class="why">${esc(why)}</div>`
    : "";

/** @type {Record<string, string | undefined>} */
const CODEX_BUSY_LABELS = {
  models: "Loading compatible models…",
  removing: "Removing Codex…",
  selecting: "Saving model…",
  updating: "Updating Codex…",
};

/** @typedef {{ id: string, name: string }} CodexMemoryModel */

/** @param {unknown} item */
const isCodexModel = (item) =>
  typeof item === "object" &&
  item !== null &&
  "id" in item &&
  typeof item.id === "string" &&
  "name" in item &&
  typeof item.name === "string";

/** @param {unknown} value
 * @returns {value is CodexMemoryModel[]} */
const isCodexModelList = (value) =>
  Array.isArray(value) && value.every(isCodexModel);

/**
 * @typedef {{ kind: "models" | "remove" | "update" } | { kind: "select", model: string }} CodexAction
 * @typedef {{
 *   ai?: string | null,
 *   app?: { started?: boolean, updateChecks?: boolean } | null,
 *   codexBusy?: string,
 *   codexLastAction?: CodexAction,
 *   codexModels?: CodexMemoryModel[],
 *   codexSelectedModel?: string,
 *   codexStatus?: string,
 *   codexWhy?: string,
 *   flows?: Record<string, { done?: boolean, running?: boolean } | undefined>,
 *   settings?: { engine?: string } | null
 * }} CodexState
 * @typedef {{
 *   aborts: { action?: AbortController, ai?: AbortController },
 *   command: (args: string[], input: undefined, onLine: ((text: string) => void) | undefined, signal: AbortSignal) => Promise<{ aborted?: boolean, code: number, error?: string, out?: string }>,
 *   draw: () => void,
 *   json: (text: string | undefined) => unknown,
 *   readState?: () => Promise<unknown>,
 *   state: CodexState
 * }} CodexCtx
 */

/** @param {CodexState} S */
const codexBodyHtml = (S) => {
  if (S.codexBusy !== undefined && S.codexBusy !== "") {
    const label = CODEX_BUSY_LABELS[S.codexBusy] ?? "Working…";
    return `<div class="num"><span class="spin"></span>${esc(label)}<button type="button" class="chip sm" data-codex-cancel>Cancel</button></div>`;
  }
  const models = Array.isArray(S.codexModels) ? S.codexModels : [];
  const list =
    models.length > 0
      ? `<div class="vals">${models
          .map(
            (model) =>
              `<button type="button" class="val" data-codex-model="${esc(model.id)}" aria-pressed="${String(S.codexSelectedModel === model.id)}">${esc(model.name)}</button>`
          )
          .join("")}</div>`
      : '<div class="say">No compatible models loaded yet.</div>';
  return `<h3 class="grp">Compatible models</h3>${list}<div class="chips"><button type="button" class="chip sm" data-codex-update>Update Codex</button><button type="button" class="chip sm" data-codex-remove>Remove Codex</button><button type="button" class="chip sm" data-codex-models>Refresh models</button></div>`;
};

/** @param {CodexState} S */
const isCodexReady = (S) => {
  const isCodex =
    S.ai === "codex" ||
    ((S.ai === undefined || S.ai === null || S.ai === "") &&
      S.settings?.engine === "codex");
  if (!isCodex) {
    return false;
  }
  const aiFlow = S.flows?.ai;
  return aiFlow !== undefined
    ? aiFlow.done === true && aiFlow.running !== true
    : S.app?.started === true && S.settings?.engine === "codex";
};

/** @param {CodexState} S */
const codexFooterHtml = (S) => {
  const status =
    S.codexStatus !== undefined && S.codexStatus !== ""
      ? `<div class="say ok">${esc(S.codexStatus)}</div>`
      : "";
  const retry =
    S.codexLastAction !== undefined
      ? '<button type="button" class="chip sm" data-codex-retry>Try again</button>'
      : "";
  const why =
    S.codexWhy !== undefined && S.codexWhy !== ""
      ? `<div class="why">${esc(S.codexWhy)}${retry}</div>`
      : "";
  const updatesNote =
    S.app?.updateChecks === false
      ? "Automatic update checks are off in Settings."
      : "Automatic update checks follow Settings.";
  return `${status}${why}<div class="priv">${updatesNote}</div>`;
};

/** Codex update, remove and compatible model controls shown inside the existing AI step once Codex setup is done.
 * @param {unknown} rawState */
export const codexControls = (rawState) => {
  if (typeof rawState !== "object" || rawState === null) {
    return "";
  }
  const S = /** @type {CodexState} */ (rawState);
  if (!isCodexReady(S)) {
    return "";
  }
  return `<details class="codex-advanced"><summary>Advanced settings</summary><div class="tile">${codexBodyHtml(S)}${codexFooterHtml(S)}</div></details>`;
};

/** @param {CodexState} S
 * @param {Partial<CodexState>} patch */
const patchCodex = (S, patch) => {
  Object.assign(S, patch);
};

/** @param {string} version */
const updatedStatusOf = (version) =>
  version !== "" ? `Updated Codex to ${version}.` : "Codex is up to date.";

/** @param {CodexCtx} ctx
 * @param {string} kind
 * @param {boolean} isClearingStatus */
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

/** @param {CodexCtx} ctx
 * @param {Partial<CodexState>} patch */
const finishCodexAction = (ctx, patch) => {
  Object.assign(ctx.aborts, { action: undefined });
  patchCodex(ctx.state, { ...patch, codexBusy: "" });
  ctx.draw();
};

/** @param {CodexCtx} ctx
 * @param {CodexAction} action
 * @param {string} why */
const recordCodexFailure = (ctx, action, why) => {
  finishCodexAction(ctx, { codexLastAction: action, codexWhy: why });
};

/** @param {CodexCtx} ctx
 * @param {{ action: CodexAction, args: string[], busy: string, clearStatus: boolean, fallbackError: string, onLine?: (line: string) => void }} opts */
const runCodexManaged = async (ctx, opts) => {
  let result;
  if (ctx.state.codexBusy === undefined || ctx.state.codexBusy === "") {
    const signal = beginCodexAction(ctx, opts.busy, opts.clearStatus);
    const out = await ctx.command(opts.args, undefined, opts.onLine, signal);
    if (out.aborted === true || out.code !== 0) {
      const errorText =
        out.error !== undefined && out.error !== ""
          ? out.error
          : opts.fallbackError;
      recordCodexFailure(
        ctx,
        opts.action,
        out.aborted === true ? "Cancelled." : errorText
      );
    } else {
      result = out;
    }
  }
  return result;
};

/** @param {CodexCtx} ctx */
const loadCodexModels = async (ctx) => {
  const out = await runCodexManaged(ctx, {
    action: { kind: "models" },
    args: ["sign-in", "codex", "models"],
    busy: "models",
    clearStatus: false,
    fallbackError: "Couldn’t load compatible Codex models.",
  });
  if (out === undefined) {
    return false;
  }
  const parsed = ctx.json(out.out);
  if (!isCodexModelList(parsed)) {
    recordCodexFailure(
      ctx,
      { kind: "models" },
      "Couldn’t load compatible Codex models."
    );
    return false;
  }
  const currentModel = ctx.state.codexSelectedModel ?? "";
  const kept = parsed.some((model) => model.id === currentModel)
    ? currentModel
    : "";
  finishCodexAction(ctx, {
    codexLastAction: undefined,
    codexModels: parsed,
    codexSelectedModel: kept,
  });
  return true;
};

/** @param {CodexCtx} ctx
 * @param {string} model */
const selectCodexModel = async (ctx, model) => {
  if (model === "") {
    return false;
  }
  const out = await runCodexManaged(ctx, {
    action: { kind: "select", model },
    args: ["sign-in", "codex", "model", model],
    busy: "selecting",
    clearStatus: true,
    fallbackError: `Couldn’t select ${model}.`,
  });
  if (out === undefined) {
    return false;
  }
  finishCodexAction(ctx, {
    codexLastAction: undefined,
    codexSelectedModel: model,
    codexStatus: `Model set to ${model}.`,
  });
  return true;
};

/** @param {CodexCtx} ctx */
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
  if (out === undefined) {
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

/** @param {CodexCtx} ctx */
const removeCodexBinary = async (ctx) => {
  const out = await runCodexManaged(ctx, {
    action: { kind: "remove" },
    args: ["sign-in", "codex", "remove"],
    busy: "removing",
    clearStatus: true,
    fallbackError: "Codex couldn’t be removed.",
  });
  if (out === undefined) {
    return false;
  }
  if (ctx.state.flows !== undefined) {
    Object.assign(ctx.state.flows, { ai: undefined });
  }
  await ctx.readState?.();
  finishCodexAction(ctx, {
    codexLastAction: undefined,
    codexModels: [],
    codexSelectedModel: "",
    codexStatus: "Codex removed. Your sign-in and pending work were kept.",
  });
  return true;
};

/** @param {CodexCtx} ctx */
const retryCodexAction = (ctx) => {
  const last = ctx.state.codexLastAction;
  if (last === undefined) {
    return Promise.resolve(false);
  }
  if (last.kind === "select") {
    return selectCodexModel(ctx, last.model);
  }
  const actions = {
    models: () => loadCodexModels(ctx),
    remove: () => removeCodexBinary(ctx),
    update: () => updateCodexBinary(ctx),
  };
  return actions[last.kind]();
};

/** @type {Record<string, string | undefined>} */
const CODEX_WAIT_TEXT = {
  installing: "Installing Codex…",
  reused: "Using your signed-in ChatGPT account",
  "signing-in": "Waiting for sign-in…",
  "signing-in-again":
    "One more ChatGPT sign-in for Life’s private memory home. Your personal Codex settings stay untouched.",
};

/** @param {CodexCtx} ctx
 * @param {{ wait: string, why: string }} line
 * @param {string} text */
const updateCodexWait = (ctx, line, text) => {
  const nextWait = CODEX_WAIT_TEXT[text] ?? "";
  if (nextWait !== "") {
    Object.assign(line, { wait: nextWait });
    ctx.draw();
  }
};

/** @param {CodexCtx} ctx
 * @param {{ wait: string, why: string }} line
 * @param {{ aborted?: boolean, code: number, error?: string }} out */
const finishCodexInstallLine = (ctx, line, out) => {
  if (out.aborted === true) {
    return { ok: false, why: CANCELLED };
  }
  if (out.code !== 0) {
    const why =
      out.error !== undefined && out.error !== "" ? out.error : line.why;
    return { ok: false, why };
  }
  // The models load only when he asks for them (Refresh models): trying each one takes a while, and Life is ready now.
  patchCodex(ctx.state, { codexStatus: "", codexWhy: "" });
  return { ok: true };
};

/** @param {CodexCtx} ctx
 * @param {{ wait: string, why: string }} line */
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
    return finishCodexInstallLine(ctx, line, out);
  } finally {
    Object.assign(ctx.aborts, { ai: undefined });
  }
};

/** @param {() => Promise<unknown>} work */
const runCodexTapQuiet = (work) => {
  work().catch(() => {
    // Action failures are recorded on `codexWhy`.
  });
};

/** @param {CodexCtx} ctx
 * @param {Record<string, string | undefined>} dataset */
const codexTapActionOf = (ctx, dataset) => {
  const model = dataset.codexModel ?? "";
  /** @type {[boolean, () => void][]} */
  const candidates = [
    [dataset.cancel === "ai", () => ctx.aborts.ai?.abort()],
    [dataset.codexCancel !== undefined, () => ctx.aborts.action?.abort()],
    [model !== "", () => runCodexTapQuiet(() => selectCodexModel(ctx, model))],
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
  return candidates.find(([isMatch]) => isMatch)?.[1];
};

/** @param {CodexCtx} ctx
 * @param {unknown} rawEl */
const isCodexTapHandled = (ctx, rawEl) => {
  if (typeof rawEl !== "object" || rawEl === null || !("dataset" in rawEl)) {
    return false;
  }
  const { dataset } =
    /** @type {{ dataset: Record<string, string | undefined> }} */ (rawEl);
  const action = codexTapActionOf(ctx, dataset);
  if (action === undefined) {
    return false;
  }
  action();
  return true;
};

/** Builds managed Codex actions bound to the shared setup state and command runner.
 * @param {Omit<CodexCtx, "aborts">} deps */
export const createCodexActions = (deps) => {
  /** @type {CodexCtx} */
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
        t: "Sign in with ChatGPT",
        wait: "Checking Codex…",
        why: "Codex couldn’t finish setup.",
      };
      return [line];
    },
    /** @param {unknown} el */
    isCodexTap: (el) => isCodexTapHandled(ctx, el),
    loadModels: () => loadCodexModels(ctx),
    remove: () => removeCodexBinary(ctx),
    retryAction: () => retryCodexAction(ctx),
    /** @param {unknown} model */
    selectModel: (model) =>
      selectCodexModel(ctx, typeof model === "string" ? model : ""),
    update: () => updateCodexBinary(ctx),
  };
};

/**
 * One agent account as T3 lists it (`agent-service providers`' rows, `ProviderRow`).
 * @typedef {{ id: string, isDefault?: boolean, name: string }} AgentBackupModel
 * @typedef {{ kind: string, resetsAt: string, windowDurationMins?: number }} AgentUsageLimit
 * @typedef {{ account?: string, backupModel?: string, backupModels?: AgentBackupModel[], canAddAccount: boolean, canInstall: boolean, canRemove: boolean, canSignIn: boolean, canSignOut: boolean, canUpdate: boolean,
 *   enabled: boolean, instanceId: string, label: string, limit?: AgentUsageLimit, note?: string, ready: boolean, signedIn: boolean }} AgentRow
 * A sign-in T3 runs (`SignInStep`).
 * @typedef {{ fields?: { label: string, name: string, secret: boolean }[], flowId?: string, interactionId?: string,
 *   message?: string, pasteBack?: string, phase: string, terminal?: boolean, url?: string, userCode?: string }} AgentStep
 */

/** The agents page's own state, typed (the page's `S` declares no shape): his accounts as T3 lists them (none until
 * read), a sign-in he started, the account whose Sign out or Remove he tapped (each asks once), an in-progress backup
 * selection/confirmation, and why the last ask failed. */
export const AGENTS = {
  /** @type {{ confirming: boolean, instanceId: string, model: string } | undefined} */
  backupDraft: undefined,
  popupBlocked: false,
  /** @type {AgentRow[] | undefined} */
  rows: undefined,
  /** @type {{ instanceId: string, step: AgentStep, startedAt?: number, delayed?: boolean } | undefined} */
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
 * @param {unknown} text
 * @returns {unknown} */
export const parsedOf = (text) => {
  if (typeof text !== "string") {
    return null;
  }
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
  const preparation =
    flow.delayed === true
      ? "Still waiting for the sign-in link. If no page opened, choose Cancel, then Sign in again."
      : "Preparing to sign in.";
  const browserLead =
    AGENTS.popupBlocked === true
      ? "Your browser blocked the sign-in tab. Use Open it again below."
      : step.pasteBack === "code"
        ? "Copy the code from the other tab, then come back here."
        : "Finish signing in on the page in your browser.";
  const page =
    step.url === undefined
      ? step.phase === "starting"
        ? `<div class="say">${preparation}</div>`
        : ""
      : `<div class="say">${browserLead} <a href="${esc(step.url)}" target="_blank" rel="noopener noreferrer">Open it again</a></div>`;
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

/** @param {AgentUsageLimit} limit */
const windowLabelOf = (limit) => {
  if (limit.kind === "weekly") {
    return "weekly";
  }
  if (limit.kind === "monthly") {
    return "monthly";
  }
  const mins = limit.windowDurationMins;
  if (typeof mins === "number" && Number.isInteger(mins) && mins > 0) {
    if (mins % 1440 === 0) {
      const days = mins / 1440;
      return days === 7 ? "weekly" : `${days}-day`;
    }
    if (mins % 60 === 0) {
      return `${mins / 60}-hour`;
    }
    return `${mins}-minute`;
  }
  return limit.kind === "session" ? "session" : "usage";
};

/** Human-readable verified limit line naming the provider, window and local reset day/time. Pure.
 * @param {Pick<AgentRow, "label" | "limit">} a
 * @param {{ locale?: string, now?: Date, timeZone?: string }} [opts] */
export const agentLimitSummaryOf = (a, opts = {}) => {
  const { limit } = a;
  if (limit === undefined) {
    return "";
  }
  const windowLabel = windowLabelOf(limit);
  const resetDate = new Date(limit.resetsAt);
  if (Number.isNaN(resetDate.getTime())) {
    return `${a.label} reached its ${windowLabel} limit.`;
  }
  const now = opts.now ?? new Date();
  const tz = opts.timeZone !== undefined ? { timeZone: opts.timeZone } : {};
  const dayKey = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...tz,
  });
  const timeText = new Intl.DateTimeFormat(opts.locale, {
    timeStyle: "short",
    ...tz,
  }).format(resetDate);
  if (dayKey.format(resetDate) === dayKey.format(now)) {
    return `${a.label} reached its ${windowLabel} limit. Resets today at ${timeText}.`;
  }
  const dayText = new Intl.DateTimeFormat(opts.locale, {
    day: "numeric",
    month: "short",
    weekday: "short",
    ...tz,
  }).format(resetDate);
  return `${a.label} reached its ${windowLabel} limit. Resets ${dayText} at ${timeText}.`;
};

/** Exact default backup model for an eligible account row, or its first available model.
 * @param {AgentRow | undefined} a */
export const defaultBackupModelOf = (a) => {
  const models = a?.backupModels ?? [];
  return models.find((m) => m.isDefault === true) ?? models.at(0);
};

/** @param {AgentRow[]} rows */
const agentBackupTileOf = (rows) => {
  const eligible = rows.filter(
    (a) => Array.isArray(a.backupModels) && a.backupModels.length > 0
  );
  const current = rows.find(
    (a) => typeof a.backupModel === "string" && a.backupModel !== ""
  );
  const draft = AGENTS.backupDraft;
  const signingIn = AGENTS.signIn !== undefined;
  if (draft !== undefined && !signingIn) {
    const account = eligible.find((a) => a.instanceId === draft.instanceId);
    const model = account?.backupModels?.find((m) => m.id === draft.model);
    if (draft.confirming && account !== undefined && model !== undefined) {
      return `<div class="tile"><div class="kv"><span>Backup account</span><b>${esc(account.label)} · ${esc(model.name)}</b></div><div class="say">Use ${esc(account.label)} · ${esc(model.name)} as your backup agent account?</div><div class="say">When your default account reaches a verified usage limit, Life may send conversation context to this account and use its plan allowance or paid usage for default agent turns. You can change or remove this backup at any time. Memory stays separate.</div><div class="chips"><button type="button" class="chip" data-agent-backup-confirm>Save backup</button><button type="button" class="chip" data-agent-backup-back>Back</button><button type="button" class="chip" data-agent-backup-cancel>Cancel</button></div></div>`;
    }
    const accountPills =
      eligible.length > 0
        ? `<h3 class="grp">Account</h3><div class="vals">${eligible
            .map(
              (a) =>
                `<button type="button" class="val" data-agent-backup-account="${esc(a.instanceId)}" aria-pressed="${String(a.instanceId === draft.instanceId)}">${esc(a.label)}</button>`
            )
            .join("")}</div>`
        : '<div class="say">Sign in to a ready agent account above to choose a backup.</div>';
    const models = account?.backupModels ?? [];
    const modelPills =
      models.length > 0
        ? `<h3 class="grp">Model</h3><div class="vals">${models
            .map(
              (m) =>
                `<button type="button" class="val" data-agent-backup-model="${esc(m.id)}" aria-pressed="${String(m.id === draft.model)}">${esc(m.name)}</button>`
            )
            .join("")}</div>`
        : "";
    const nextChip =
      account !== undefined && model !== undefined
        ? '<button type="button" class="chip" data-agent-backup-review>Continue</button>'
        : "";
    return `<div class="tile"><div class="kv"><span>Backup account</span><b>Choose</b></div>${accountPills}${modelPills}<div class="chips">${nextChip}<button type="button" class="chip" data-agent-backup-cancel>Cancel</button></div></div>`;
  }
  if (current !== undefined && current.backupModel !== undefined) {
    const modelName =
      current.backupModels?.find((m) => m.id === current.backupModel)?.name ??
      current.backupModel;
    const isAvailable =
      current.enabled &&
      current.signedIn &&
      current.ready &&
      current.backupModels?.some((m) => m.id === current.backupModel) === true;
    const statusLine = isAvailable
      ? '<div class="say">Used only for new or continued default agent turns when your default account reaches a verified usage limit. Memory stays separate.</div>'
      : '<div class="say flag">This backup is not ready right now, so Life will keep using your default account.</div>';
    const chips = signingIn
      ? ""
      : `<div class="chips">${eligible.length > 0 ? '<button type="button" class="chip" data-agent-backup-open>Change backup</button>' : ""}<button type="button" class="chip" data-agent-backup-clear>Remove backup</button></div>`;
    return `<div class="tile"><div class="kv"><span>Backup account</span><b>${esc(current.label)} · ${esc(modelName)}</b></div>${statusLine}${chips}</div>`;
  }
  const emptyAction = signingIn
    ? ""
    : eligible.length > 0
      ? '<div class="chips"><button type="button" class="chip" data-agent-backup-open>Choose backup</button></div>'
      : '<div class="say">Sign in to a ready agent account above to choose a backup.</div>';
  return `<div class="tile"><div class="kv"><span>Backup account</span><b>None</b></div><div class="say">Optional. When your default account reaches a verified usage limit, Life can use a backup for default agent turns. Memory stays separate.</div>${emptyAction}</div>`;
};

/**
 * Timestamped AI accounts overview projection from `/app` (`readAIAccountsOverview`), rendered verbatim.
 * @typedef {{
 *   agents: { configured: string, effective: string, hasNoAccount?: boolean, status?: string },
 *   askLife: {
 *     configured: string,
 *     effective: string,
 *     hasNoAccount?: boolean,
 *     source: string,
 *     status?: string,
 *     switch?: { reason: string, status: string, target: string }
 *   },
 *   at: string,
 *   backup?: string,
 *   memory: { isPausedReserve?: boolean, provider: string, status?: string }
 * }} AIOverview
 */

/** @param {AIOverview | undefined} overview */
const overviewTileOf = (overview) => {
  if (overview === undefined) {
    return "";
  }
  const memoryStatus =
    overview.memory.status !== undefined && overview.memory.status !== ""
      ? `<div class="say${overview.memory.isPausedReserve === true ? " flag" : ""}">${esc(overview.memory.status)}</div>`
      : "";
  const sw = overview.askLife.switch;
  const switchLine =
    sw !== undefined
      ? `<div class="say flag">${esc(sw.status === "failed" ? `Switch to ${sw.target} failed: ${sw.reason}` : `Pending switch to ${sw.target}: ${sw.reason}`)}</div>`
      : "";
  const askStatus =
    overview.askLife.status !== undefined && overview.askLife.status !== ""
      ? `<div class="say flag">${esc(overview.askLife.status)}</div>`
      : "";
  const agentsStatus =
    overview.agents.status !== undefined && overview.agents.status !== ""
      ? `<div class="say flag">${esc(overview.agents.status)}</div>`
      : "";
  const backupRow =
    overview.backup !== undefined && overview.backup !== ""
      ? `<div class="kv"><span>Backup agent</span><b>${esc(overview.backup)}</b></div>`
      : "";
  return `<div class="tile"><div class="kv"><span>Memory</span><b>${esc(overview.memory.provider)}</b></div>${memoryStatus}<div class="kv"><span>Ask Life now runs on</span><b>${esc(overview.askLife.effective)}</b></div><div class="kv"><span>Configured</span><b>${esc(overview.askLife.configured)}</b></div>${switchLine}${askStatus}<div class="kv"><span>Agents</span><b>${esc(overview.agents.effective)}</b></div>${agentsStatus}${backupRow}</div>`;
};

/** @param {unknown} rawState
 * @returns {AIOverview | undefined} */
const aiOverviewOf = (rawState) => {
  if (
    rawState === null ||
    typeof rawState !== "object" ||
    !("app" in rawState)
  ) {
    return undefined;
  }
  const { app } = rawState;
  if (app === null || typeof app !== "object" || !("aiOverview" in app)) {
    return undefined;
  }
  const { aiOverview } = app;
  if (
    aiOverview === null ||
    typeof aiOverview !== "object" ||
    !("memory" in aiOverview) ||
    !("askLife" in aiOverview) ||
    !("agents" in aiOverview)
  ) {
    return undefined;
  }
  return /** @type {AIOverview} */ (aiOverview);
};

/** @param {string} engine
 * @param {AIOverview | undefined} overview
 * @param {{ why?: string, state?: string } | undefined} aiInt
 * @param {{ done?: boolean, why?: string } | undefined} flow
 * @param {boolean} needsAI the pick isn't saved yet, so `aiInt` is still the AI before it */
const memoryReadinessOf = (engine, overview, aiInt, flow, needsAI) => {
  const label =
    overview?.memory.provider ??
    (engine === "codex"
      ? "ChatGPT (Codex)"
      : engine === "openrouter" || engine === "both"
        ? "DeepSeek"
        : "Claude");
  // A payment or sign-in that lands after the failure is the newer truth.
  const isOver = aiInt?.state === "working" && !needsAI;
  if (flow?.why !== undefined && flow.why !== "" && !isOver) {
    return { detail: flow.why, kind: "not_ready", label: "Not ready" };
  }
  // Never signed in, it waits on him; just signed in, the server's own check can still be a minute old.
  if (
    aiInt?.state === "broken" ||
    (aiInt?.state === "waiting_on_user" && flow?.done !== true)
  ) {
    return {
      detail: aiInt.why ?? `${label} needs attention for memory.`,
      kind: "not_ready",
      label: "Not ready",
    };
  }
  if (overview?.memory.isPausedReserve === true) {
    return {
      detail: overview.memory.status ?? `${label} memory quota paused.`,
      kind: "not_ready",
      label: "Not ready",
    };
  }
  if (aiInt?.state === "working" || flow?.done === true) {
    return { kind: "ready", label: `✓ ${label}` };
  }
  return { kind: "checking", label: `Checking ${label}…` };
};

/** @param {string} engine
 * @param {AIOverview | undefined} overview */
const agentsReadinessFromRowsOf = (engine, overview) => {
  if (engine === "openrouter") {
    return {
      detail:
        "DeepSeek covers memory only. Add an agent account for Ask Life when you’re ready.",
      kind: "memory_only",
      label: "Memory only",
    };
  }
  const rows = AGENTS.rows ?? [];
  const status = overview?.askLife.status ?? overview?.agents.status;
  const match = rows.find(
    (r) => r.instanceId === (engine === "codex" ? "codex" : "claudeAgent")
  );
  if (match !== undefined && match.enabled && match.signedIn && match.ready) {
    const effectiveName =
      overview?.askLife.source !== "unset"
        ? overview?.askLife.effective
        : undefined;
    return status !== undefined && status !== ""
      ? { detail: status, kind: "not_ready", label: "Not ready" }
      : {
          kind: "ready",
          label: `✓ ${effectiveName ?? match.label}`,
        };
  }
  if (match !== undefined) {
    const detail = !match.enabled
      ? `${match.label} is turned off for agents. Open AI accounts to turn it on.`
      : !match.signedIn
        ? `Sign in to ${match.label} in AI accounts so Ask Life can run.`
        : (match.note ?? `${match.label} is not ready for agents yet.`);
    return { detail, kind: "not_ready", label: "Not ready" };
  }
  return {
    detail:
      "No ready agent account found yet. Open AI accounts to check status.",
    kind: "not_ready",
    label: "Not ready",
  };
};

/** @param {string} engine
 * @param {AIOverview | undefined} overview */
const agentsReadinessOf = (engine, overview) => {
  const status = overview?.askLife.status ?? overview?.agents.status;
  // Follow the server's effective agent selection first whenever `aiOverview` is available.
  if (overview !== undefined) {
    if (
      overview.askLife.source === "unset" &&
      overview.askLife.effective === "Off"
    ) {
      return {
        detail:
          status ??
          (overview.askLife.configured !== ""
            ? overview.askLife.configured
            : "Agents are turned off."),
        kind: "not_ready",
        label: "Not ready",
      };
    }
    if (
      overview.askLife.source === "memory_only" ||
      (engine === "openrouter" && overview.askLife.hasNoAccount === true)
    ) {
      return {
        detail:
          "DeepSeek covers memory only. Add an agent account for Ask Life when you’re ready.",
        kind: "memory_only",
        label: "Memory only",
      };
    }
    if (
      overview.askLife.source === "custom" ||
      overview.askLife.source === "inherited_agents" ||
      overview.askLife.source === "hand_over"
    ) {
      if (overview.askLife.hasNoAccount === true) {
        return {
          detail:
            status ??
            "No agent account is ready yet. Open AI accounts to sign in.",
          kind: "not_ready",
          label: "Not ready",
        };
      }
      return status !== undefined && status !== ""
        ? { detail: status, kind: "not_ready", label: "Not ready" }
        : { kind: "ready", label: `✓ ${overview.askLife.effective}` };
    }
  }
  if (AGENTS.rows !== undefined) {
    return agentsReadinessFromRowsOf(engine, overview);
  }
  if (AGENTS.why !== "") {
    return { detail: AGENTS.why, kind: "not_ready", label: "Not ready" };
  }
  if (engine === "openrouter") {
    return {
      detail:
        "DeepSeek covers memory only. Add an agent account for Ask Life when you’re ready.",
      kind: "memory_only",
      label: "Memory only",
    };
  }
  if (overview === undefined) {
    return { kind: "checking", label: "Checking agent account…" };
  }
  if (
    overview.askLife.hasNoAccount === true ||
    overview.agents.hasNoAccount === true
  ) {
    return {
      detail:
        status ?? "No agent account is ready yet. Open AI accounts to sign in.",
      kind: "not_ready",
      label: "Not ready",
    };
  }
  return status !== undefined && status !== ""
    ? { detail: status, kind: "not_ready", label: "Not ready" }
    : { kind: "ready", label: `✓ ${overview.askLife.effective}` };
};

/** Independent verified Memory and Agents/Ask Life readiness for `AIStep`.
 * @param {unknown} rawState
 * @param {{ problem?: string, state?: string } | undefined} aiInt */
export const aiReadinessOf = (rawState, aiInt) => {
  if (typeof rawState !== "object" || rawState === null) {
    return null;
  }
  const state =
    /** @type {{ ai?: string | null, app?: { started?: boolean } | null, flows?: { ai?: { done?: boolean, running?: boolean, why?: string } }, keepsAI?: boolean, needsAI?: boolean, settings?: { engine?: string } | null }} */ (
      rawState
    );
  const flow = state.flows?.ai;
  if (flow?.running === true) {
    return null;
  }
  // A change that didn't end in a sign-in: Life still runs on the AI before it.
  const isKept = state.keepsAI === true && state.needsAI === true;
  const engine =
    (isKept ? null : state.ai) ??
    (state.app?.started === true ? state.settings?.engine : null);
  if (
    engine === null ||
    engine === undefined ||
    engine === "" ||
    !(
      flow?.done === true ||
      (flow?.why !== undefined && flow.why !== "") ||
      state.app?.started === true
    )
  ) {
    return null;
  }
  const overview = aiOverviewOf(rawState);
  return {
    agents: agentsReadinessOf(engine, overview),
    memory: memoryReadinessOf(
      engine,
      overview,
      aiInt,
      isKept ? undefined : flow,
      state.needsAI === true
    ),
  };
};

/** Renders the independent verified Memory and Agents/Ask Life readiness tile for `AIStep`.
 * @param {unknown} rawState
 * @param {{ problem?: string, state?: string } | undefined} aiInt */
export const aiReadinessTileOf = (rawState, aiInt) => {
  const readiness = aiReadinessOf(rawState, aiInt);
  if (readiness === null) {
    return "";
  }
  const started =
    typeof rawState === "object" &&
    rawState !== null &&
    "app" in rawState &&
    typeof rawState.app === "object" &&
    rawState.app !== null &&
    "started" in rawState.app &&
    rawState.app.started === true;
  const toneOf = (kind) =>
    kind === "ready"
      ? ' class="ok"'
      : kind === "not_ready"
        ? ' class="flag"'
        : "";
  // The step's failed line, above the tile, already says why.
  const { flows } = /** @type {{ flows?: { ai?: { why?: string } } }} */ (
    rawState
  );
  const memDetail =
    readiness.memory.detail !== undefined &&
    readiness.memory.detail !== flows?.ai?.why
      ? `<div class="why">${esc(readiness.memory.detail)}</div>`
      : "";
  let agentsFooter = "";
  if (readiness.agents.kind === "memory_only") {
    agentsFooter = `<div class="say">${esc(readiness.agents.detail ?? "")}</div>${started ? '<div class="chips"><button type="button" class="chip sm" data-accounts>Set up an agent account</button></div>' : ""}`;
  } else if (readiness.agents.kind === "not_ready") {
    agentsFooter = `<div class="why">${esc(readiness.agents.detail ?? "")}</div><div class="chips">${started ? '<button type="button" class="chip sm" data-accounts>Open AI accounts</button>' : ""}<button type="button" class="chip sm" data-check-agents>Check again</button></div>`;
  }
  return `<div class="tile" data-ai-readiness><div class="kv"><span>Memory</span><b${toneOf(readiness.memory.kind)}>${esc(readiness.memory.label)}</b></div>${memDetail}<div class="kv"><span>Agents &amp; Ask Life</span><b${toneOf(readiness.agents.kind)}>${esc(readiness.agents.label)}</b></div>${agentsFooter}</div>`;
};

/** Local provider mark for an agent account row, matching `AIStep`.
 * @param {string} instanceId */
const agentMarkHtmlOf = (instanceId) => {
  if (instanceId === "claudeAgent" || instanceId === "claude") {
    return '<span class="opt-mark tone-flag" style="--mark-url:url(\'/marks/providers/claude.svg\')" aria-hidden="true"></span>';
  }
  if (instanceId === "codex" || instanceId === "openai") {
    return '<span class="opt-mark tone-fg" style="--mark-url:url(\'/marks/providers/openai.svg\')" aria-hidden="true"></span>';
  }
  if (instanceId === "openrouter" || instanceId === "deepseek") {
    return '<span class="opt-mark tone-ai" style="--mark-url:url(\'/marks/providers/deepseek.svg\')" aria-hidden="true"></span>';
  }
  return "";
};

/** AI accounts: the AI accounts T3 runs his agents on, each turned on or off and signed in through T3.
 * Then the AI Life uses for memory, blocked and blocking while either signs in.
 * @param {unknown} [rawState]
 * @param {string} [memoryHtml] */
export function agentsPage(rawState, memoryHtml = "") {
  const lead =
    '<p class="lead">Manage the accounts your agents run on and the account Life uses for memory.</p>';
  const summary = overviewTileOf(aiOverviewOf(rawState));
  const heading =
    '<h3 class="grp">Agent accounts<small>If you have several, pick one in Settings › Agents › Agents run on.</small></h3>';
  const memory = `<h3 class="grp">Memory and summaries</h3>${memoryHtml}`;
  const { flows } = /** @type {{ flows?: { ai?: { running?: boolean } } }} */ (
    rawState ?? {}
  );
  const off = flows?.ai?.running === true ? " inert" : "";
  if (AGENTS.rows === undefined) {
    return `${mark()}<h2 class="q">AI accounts</h2>${lead}${summary}${heading}<div class="say">${AGENTS.why === "" ? "Checking accounts…" : ""}</div>${whyLine(AGENTS.why)}${memory}`;
  }
  const backup = agentBackupTileOf(AGENTS.rows);
  // The why sits in a block that is always there, so a refusal redraws it alone and never blanks what he typed.
  const rows = AGENTS.rows
    .map((a) => {
      const limitLine = agentLimitSummaryOf(a);
      const icon = agentMarkHtmlOf(a.instanceId);
      return `<div class="tile"${off}><div class="kv"><span class="agent-head">${icon}${esc(a.label)}</span><b>${esc(agentStateOf(a))}</b></div>${limitLine !== "" ? `<div class="say flag">${esc(limitLine)}</div>` : ""}${a.signedIn && a.note !== undefined ? `<div class="say">${esc(a.note)}</div>` : ""}${agentSignInOf(a)}${agentChipsOf(a)}</div>`;
    })
    .join("");
  return `${mark()}<h2 class="q">AI accounts</h2>${lead}${summary}${heading}${rows}${off === "" || backup === "" ? backup : `<div inert>${backup}</div>`}<div${AGENTS.why !== "" ? "" : " hidden"}>${whyLine(AGENTS.why)}</div>${memory}<div class="priv">Each account signs in on its own site. Life never stores passwords.</div>`;
}

export default null;
