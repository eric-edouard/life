// Pure HTML renderers and phone validation for the Windows setup page (`setup.js`).

import pageNow from "../page-clock.js";
import { addressHtml } from "./setup-address.js";
import {
  AGENTS,
  agentsPage,
  aiReadinessTileOf,
  codexControls,
  esc,
  mark,
  whyLine,
} from "./setup-agents.js";
import { movePageHtml, welcomeMoveHtml } from "./setup-move.js";
import { isBackupSet, isKeyUnread } from "./setup-state.js";
import {
  doneStepHtml,
  identityStepHtml,
  sourcesStepHtml,
} from "./setup-steps-done.js";
import {
  activityScanPage,
  aiCard,
  aiCardsHtml,
  aiCardStatusOf,
  cloudFolderIconUrlOf,
  cloudOnlyLanguagesOf,
  elapsedClock,
  flowLines,
  listOf,
  mixedSpeechHtml,
  nonSourcesStepAnswerOf,
  optionCard,
  PAIR_LATE_MS,
  progressBlock,
  savingLook,
  sourcesAnswerOf,
  speechScopeOf,
  speechStatusOf,
} from "./setup-steps-helpers.js";

export {
  cleanPhone,
  E164,
  invalidPhone,
  isBackupSet,
  isKeyUnread,
} from "./setup-state.js";
export {
  aiCardStatusOf,
  createClaudeLines,
  elapsedClock,
  elapsedOf,
  flowLines,
  optionCard,
  PAIR_LATE_MS,
  progressBlock,
  progressOf,
  runFlowSteps,
  sourcesAnswerOf,
  speechScopeOf,
  speechStatusOf,
  srcState,
} from "./setup-steps-helpers.js";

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

/**
 * @param {unknown} S
 * @param {() => unknown[]} sources
 */
const sourcesStepAnswerOf = (S, sources) => {
  const { picked, settings } =
    /** @type {{ picked: Record<string, boolean | undefined>, settings?: { sources?: string[] } }} */ (
      /** @type {unknown} */ (S)
    );
  const list = /** @type {{ id: string, state: string }[]} */ (
    /** @type {unknown} */ (sources())
  );
  const label = sourcesAnswerOf(list, picked);
  return label === "Skip for now" &&
    settings?.sources?.includes("whatsapp") === true
    ? "Continue"
    : label;
};

/** The one cream answer at the foot for `id`, or null while the step has nothing to answer.
 * @param {string} id
 * @param {Parameters<typeof nonSourcesStepAnswerOf>[1] & { sources: () => unknown[] }} ctx
 * @returns {string | null} */
export function stepAnswerOf(id, ctx) {
  if (id === "sources") {
    return sourcesStepAnswerOf(ctx.S, ctx.sources);
  }
  return nonSourcesStepAnswerOf(id, ctx);
}

/**
 * @typedef {import("./setup-state.js").ActivityPhone} ActivityPhone
 * @typedef {import("./setup-state.js").ActivityScan} ActivityScan
 * @typedef {import("./setup-steps-helpers.js").Flow} Flow
 */

/** Builds each setup step's HTML renderer from shared state `S` and host helpers.
 * @param {{
 *   AI_PICKS?: unknown,
 *   LANGS: string[],
 *   S?: import("./setup-state.js").SetupPageState,
 *   aiIntegration?: () => { howFarBack?: unknown, name?: string, problem?: string, state?: string } | undefined,
 *   aiPicks?: () => unknown,
 *   computerScreenPage: () => string,
 *   hasEnabledSources: () => boolean,
 *   integrationWithId?: (id: string) => { holds?: string, state?: string } | undefined,
 *   messagingPage: () => string,
 *   phoneOriginProblem: () => string,
 *   picked: () => { from?: string } | undefined,
 *   provider: () => string,
 *   sources: () => unknown[],
 *   state?: import("./setup-state.js").SetupPageState,
 *   voicePage: () => string
 * }} ctx */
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
          ? `<div class="agent-access-group"><h3 class="grp">What can agents do without asking?</h3><div class="opts agent-access-opts" role="radiogroup" aria-label="Agent access"${accessLocked ? " inert" : ""}>${optionCard(
              {
                chosen: String(agentAccess === "full"),
                data: `data-agent-access="full"${accessLocked ? " disabled" : ""}`,
                text: "Agents run commands, change files and use your apps without asking.",
                title: "Full Access",
              }
            )}${optionCard({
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
            : backupInt?.state === "working" &&
                typeof backupInt.holds === "string" &&
                backupInt.holds !== ""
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
      const pcBody =
        pc !== null && pc !== undefined && pc !== false
          ? `<div class="say">${pc.speech !== false && pc.speech !== null && pc.speech !== undefined ? "This PC can transcribe recordings offline." : pc.capable === true ? "This PC can transcribe recordings locally." : "This build doesn’t include local transcription. If you turn on cloud transcription, whole recordings go to Microsoft Azure via OpenRouter. Audio isn’t normally stored after processing."}</div>`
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
         * ints: import("../../integrations/integration-types").Integration[], settings?: { engine?: string }, saveWhy: string }} */ (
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
      const speech =
        S.computer !== null &&
        S.computer !== undefined &&
        S.computer !== false &&
        typeof S.computer.speech === "object" &&
        S.computer.speech !== null
          ? S.computer.speech
          : undefined;
      if (speech !== undefined) {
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
          selected === speech.recheck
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
        const local = `<div class="say">Life transcribes ${esc(listOf(covered))} on this PC. ${esc(others)} supported here yet: what’s said in them may come out wrong or missing. No audio leaves this PC.</div>${modelPicker}<div class="priv">${selected === speech.model ? "Installed on this PC." : "Keep 12 GB free for setup. Life installs speech in the background. You can continue or close setup."}</div><div class="chips"><button type="button" class="chip" data-skip>Skip for now</button></div>`;
        const cloud = `<div class="say">Life sends whole recordings to Microsoft Azure via OpenRouter.</div><div class="priv">Audio isn’t normally stored after processing. Charged by use. Vocabulary hints may include names.</div>${key}`;
        const mixed = `${mixedSpeechHtml(S)}${modelPicker}${selected === speech.model ? "" : '<div class="priv">Keep 12 GB free for setup. Life installs speech in the background. You can continue or close setup.</div>'}${key}`;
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
    done: () => doneStepHtml({ S, aiIntegration, hasEnabledSources }),
    sources: () =>
      sourcesStepHtml({ S, integrationWithId, sourceIconUrlOf, sources }),
    identity: () => identityStepHtml(S),
  };
}

export default null;
