// AI accounts rendering for the Windows setup page (`setup.js`).

import { esc, mark, whyLine } from "./setup-codex.js";

export {
  CANCELLED,
  codexControls,
  createCodexActions,
  esc,
  mark,
  whyLine,
} from "./setup-codex.js";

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
 *     instanceId?: string,
 *     setup?: "needed" | "paused",
 *     source: string,
 *     status?: string,
 *     switch?: { reason: string, status: string, target: string }
 *   },
 *   at: string,
 *   backup?: string,
 *   choicesAt?: string,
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
 * @param {boolean} needsAI the pick isn't saved yet, so `aiInt` is still the AI before it
 * @param {boolean} isClosing
 * @returns {{ detail?: string, isQuotaPaused?: boolean, kind: string, label: string }} */
const memoryReadinessOf = (
  engine,
  overview,
  aiInt,
  flow,
  needsAI,
  isClosing
) => {
  const label =
    overview?.memory.provider ??
    (engine === "codex"
      ? "ChatGPT (Codex)"
      : engine === "openrouter" || engine === "both"
        ? "DeepSeek"
        : "Claude");
  // A payment or sign-in that lands after the failure is the newer truth.
  const isOver = aiInt?.state === "working" && !needsAI;
  // The step's failed line names buttons the closing page doesn't have: there, the server's check answers.
  if (!isClosing && flow?.why !== undefined && flow.why !== "" && !isOver) {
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
      isQuotaPaused: true,
      kind: "not_ready",
      label: "Not ready",
    };
  }
  if (aiInt?.state === "working" || flow?.done === true) {
    return { kind: "ready", label: `✓ ${label}` };
  }
  return { kind: "checking", label: `Checking ${label}…` };
};

/** The agent service reads T3's catalog every 30 seconds: an older one says T3 stopped answering. */
const CATALOG_FRESH_MS = 5 * 60_000;

/** Ready only on what was read: T3's own row for the account Ask Life runs on, else T3's catalog while it is fresh
 * (`choicesAt`), which lists ready accounts alone.
 * @param {string} engine
 * @param {AIOverview | undefined} overview
 * @returns {{ detail?: string, kind: string, label: string, needsSetup?: boolean }} */
const agentsReadinessOf = (engine, overview) => {
  /** @param {string} detail @param {boolean} [needsSetup] */
  const notReady = (detail, needsSetup = false) => ({
    detail,
    ...(needsSetup && { needsSetup }),
    kind: "not_ready",
    label: "Not ready",
  });
  const askLife = overview?.askLife;
  const status = askLife?.status ?? overview?.agents.status ?? "";
  if (askLife?.setup === "needed" || askLife?.setup === "paused") {
    return notReady(status || askLife.configured, askLife.setup === "needed");
  }
  const followsPick =
    askLife?.source === "custom" ||
    askLife?.source === "inherited_agents" ||
    askLife?.source === "hand_over";
  const hasNoAccount =
    askLife?.hasNoAccount === true ||
    (!followsPick && overview?.agents.hasNoAccount === true);
  if (askLife?.source === "memory_only") {
    return {
      detail:
        "OpenRouter is set for memory only. Choose an account in AI accounts for Ask Life.",
      kind: "memory_only",
      label: "Memory only",
    };
  }
  const { rows, why } = AGENTS;
  const instanceId =
    askLife?.instanceId ??
    (followsPick
      ? undefined
      : engine === "openrouter"
        ? "pi"
        : engine === "codex"
          ? "codex"
          : "claudeAgent");
  const row = rows?.find((r) => r.instanceId === instanceId);
  if (row !== undefined && !(row.enabled && row.signedIn && row.ready)) {
    return notReady(
      !row.enabled
        ? `${row.label} is turned off for agents. Open AI accounts to turn it on.`
        : row.canSignIn
          ? `Sign in to ${row.label} in AI accounts so Ask Life can run.`
          : row.signedIn
            ? (row.note ?? `${row.label} is not ready for agents yet.`)
            : `Life couldn’t confirm ${row.label} is ready. Check it in AI accounts.`,
      !row.enabled || row.canSignIn
    );
  }
  if (status !== "") {
    return notReady(status, hasNoAccount);
  }
  const isCatalogRead =
    overview?.choicesAt !== undefined &&
    Date.parse(overview.at) - Date.parse(overview.choicesAt) < CATALOG_FRESH_MS;
  if (row !== undefined || (isCatalogRead && !hasNoAccount)) {
    const name = hasNoAccount ? row?.label : askLife?.effective;
    return { kind: "ready", label: `✓ ${name ?? row?.label}` };
  }
  if (rows === undefined && why !== "") {
    return notReady(why);
  }
  if (rows === undefined && !isCatalogRead) {
    return { kind: "checking", label: "Checking agent account…" };
  }
  return notReady(
    "No ready agent account found yet. Open AI accounts to check status.",
    hasNoAccount
  );
};

/** Independent verified Memory and Agents/Ask Life readiness, for `AIStep` and (`isClosing`) the closing page.
 * @param {unknown} rawState
 * @param {{ problem?: string, state?: string, why?: string } | undefined} aiInt
 * @param {boolean} [isClosing] */
export const aiReadinessOf = (rawState, aiInt, isClosing = false) => {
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
      state.needsAI === true,
      isClosing
    ),
  };
};

/** Renders the independent verified Memory and Agents/Ask Life readiness tile for `AIStep`.
 * @param {unknown} rawState
 * @param {{ problem?: string, state?: string, why?: string } | undefined} aiInt */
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
    return `<span class="opt-mark tone-ai" style="--mark-url:url('/marks/providers/${instanceId}.svg')" aria-hidden="true"></span>`;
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
    '<h3 class="grp">Agent accounts<small>If you have several, pick one in Settings › AI usage › Agent AI.</small></h3>';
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
