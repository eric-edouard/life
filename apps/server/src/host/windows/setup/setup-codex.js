// Codex management controls and shared HTML helpers for the Windows setup page (`setup-agents.js`, `setup.js`).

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

export default null;
