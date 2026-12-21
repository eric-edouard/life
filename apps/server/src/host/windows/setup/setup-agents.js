// Codex management controls, AI accounts rendering, and shared HTML helpers for the Windows setup page (`setup.js`).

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

/** @param {unknown} value
 * @returns {value is string[]} */
const isStringList = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * @typedef {{ kind: "models" | "remove" | "update" } | { kind: "select", model: string }} CodexAction
 * @typedef {{
 *   ai?: string | null,
 *   app?: { started?: boolean, updateChecks?: boolean } | null,
 *   codexBusy?: string,
 *   codexLastAction?: CodexAction,
 *   codexModels?: string[],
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
              `<button type="button" class="val" data-codex-model="${esc(model)}" aria-pressed="${String(S.codexSelectedModel === model)}">${esc(model)}</button>`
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
  if (!isStringList(parsed)) {
    recordCodexFailure(
      ctx,
      { kind: "models" },
      "Couldn’t load compatible Codex models."
    );
    return false;
  }
  const currentModel = ctx.state.codexSelectedModel ?? "";
  const kept = parsed.includes(currentModel) ? currentModel : "";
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
  "signing-in": "Waiting for sign-in…",
  "signing-in-again": "One more sign-in, for Life’s memory…",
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
const finishCodexInstallLine = async (ctx, line, out) => {
  if (out.aborted === true) {
    return { ok: false, why: "Cancelled." };
  }
  if (out.code !== 0) {
    const why =
      out.error !== undefined && out.error !== "" ? out.error : line.why;
    return { ok: false, why };
  }
  patchCodex(ctx.state, { codexStatus: "", codexWhy: "" });
  await loadCodexModels(ctx);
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
    return await finishCodexInstallLine(ctx, line, out);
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
        t: "Install and sign in to Codex",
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
  return `${mark()}<h2 class="q">AI accounts</h2>${lead}${rows}<div${AGENTS.why !== "" ? "" : " hidden"}>${whyLine(AGENTS.why)}</div><div class="priv">Each account signs in on its own site. Life never stores passwords.</div>`;
}

export default null;
