// The Windows setup page's state (`S`) and everything read off it alone: the steps, which are skipped, the sources,
// the AI's picks and the command a pick runs. Its lists are the setup catalog's (`SETUP_CATALOG`). No drawing and no request here: `setup.js` does both.

import pageNow from "../page-clock.js";
import { isAddressAnswerOff } from "./setup-address.js";
import SETUP_CATALOG from "./setup-catalog.js";
import { cleanPhone, E164, invalidPhone, isBackupSet } from "./setup-steps.js";

/** The Mac's pages Windows has none of, each with why: any other page of the catalog must be here too. */
export const MAC_ONLY = new Map([
  ["permissions", "macOS permission panes don't exist on Windows."],
  ["power", "Windows manages sleep directly from Computer sleep."],
  ["unlock", "Unlock from iPhone works with a Mac only."],
]);

/** First-run pages on Windows in catalog order (`pair` follows `ai`; `address` and `agents` are outside-only). */
export const FIRST_RUN_STEPS = SETUP_CATALOG.firstRunPages.filter(
  (id) => !MAC_ONLY.has(id)
);

/** Outside-only or directly reachable pages on Windows (tray, closing screen, or phone Settings links). */
export const OUTSIDE_STEPS = SETUP_CATALOG.outsidePages.filter(
  (id) => !MAC_ONLY.has(id)
);

/** Every supported Windows setup page (first-run + outside-only). */
export const STEPS = [
  ...FIRST_RUN_STEPS,
  ...OUTSIDE_STEPS.filter((id) => !FIRST_RUN_STEPS.includes(id)),
];
/** The languages setup offers, in the design's order. */
export const LANGS = SETUP_CATALOG.languages.map((l) => l.name);
/** The three answers of "How far back", by the range's place (the helper offers exactly these three). */
export const FAR = SETUP_CATALOG.farAnswers;
/** Where OpenRouter's credits are bought. */
export const OPENROUTER_CREDITS = "https://openrouter.ai/settings/credits";

const storage = /** @type {Storage | undefined} */ (
  /** @type {unknown} */ (globalThis.sessionStorage)
);

/** The page's state: what the steps draw and what the answers wrote. A page's own data, so no shape is declared.
 * @type {any} */
export const S = {
  activityScan: undefined,
  agentAccess: null,
  ai: null,
  aiInterrupted: "",
  approvals: [],
  approvalBusy: "",
  approvalWhy: {},
  draftReplies: true,
  pendingAi: null,
  app: null,
  backupKey: null,
  // The last read of a key he hasn't saved failed: the page says so, and asks again.
  isKeyReadFailed: false,
  backupWhy: "",
  checkedFolders: false,
  checkingComputer: false,
  checkingFar: false,
  checkingFolders: false,
  checkingPair: false,
  confirmingDeepSeek: false,
  web: null,
  webName: "",
  webCheck: null,
  webOwn: false,
  webPassed: [],
  webPhase: "picking",
  webRefused: "",
  webState: "",
  // The foot's running answer (`busy()` in `setup.js`): null when none runs.
  busy: null,
  code: "",
  codeExpired: false,
  codeTimer: 0,
  codexBusy: "",
  codexLastAction: undefined,
  codexModels: [],
  codexSelectedModel: "",
  codexStatus: "",
  codexWhy: "",
  computer: null,
  current: "computer",
  // The closing screen is shown: set by `finish()`, or at start on a finished install.
  done: Boolean(storage?.getItem("done")),
  // `start` entered the page's step: until then nothing ends the setup by itself. Read from the page, not a literal,
  // so the linter does not fold it to a constant.
  started: Boolean(globalThis.document?.body?.dataset.started),
  endsAfterKey: false,
  drawn: "",
  email: "",
  explicitStep: "",
  extraGoogle: "",
  far: null,
  farSince: undefined,
  farTimedOut: false,
  flows: {},
  folder: null,
  folders: [],
  hasBackup: false,
  // `backup check` answered: until then "not ready" is not known.
  checkedBackup: false,
  ints: [],
  key: "",
  langs: {},
  // The pills started from his saved languages, or from this PC's when none are saved.
  langsRead: false,
  // His choice to send the languages this PC doesn't cover to the cloud, beside `speechChoice`'s model.
  isCloudForOthers: false,
  // The Messaging page was reached from Sources, so Back leads there.
  isAfterSources: storage?.getItem("afterSources") === "true",
  link: "",
  loadingCode: false,
  lost: false,
  markSvg: "",
  name: "",
  needsAI: false,
  // Life has an AI already: the new pick is saved only once its sign-in worked, so a cancel or a quit keeps the old one.
  keepsAI: false,
  openedUrl: "",
  origin: "",
  originWhy: "",
  // Whether a phone was paired when he entered the pair step; unknown (undefined) until `/app` answers there.
  pairedAtEntry: undefined,
  pairCheckNote: "",
  pairEpoch: 0,
  pairSince: 0,
  phone: "",
  picked: {},
  popupBlocked: false,
  qrFailed: false,
  recoveringKey: false,
  recoveryReturn: "",
  reportWanted: null,
  reportSaving: false,
  reportFailed: false,
  returnStep: "",
  sawPendingKey: false,
  setupCursor: null,
  // "Let your computer reach you": what Windows allows, the language it can't read yet and where adding it stands, the
  // uses the page walks through and where it is, then the parts asked for that one on this visit.
  screenAccess: null,
  screenAdding: "",
  screenAsked: [],
  screenAt: 0,
  screenSaveFailed: false,
  screenUnread: "",
  screenUses: ["find", "phone"],
  rowWhy: {},
  saveWhy: "",
  settings: {},
  speechChoice: "",
  speechProgress: "",
  unloading: false,
  voiceKeySet: false,
  confirmedDraft: null,
  youConfirmed: false,
  youReviewNotice: "",
};

/** @typedef {{
 *   confirmedDraft: { email: string, name: string, phone: string } | null,
 *   email: string,
 *   name: string,
 *   phone: string,
 *   youConfirmed: boolean,
 *   youReviewNotice: string
 * }} YouDraftState */

/** Returns the normalized identity draft currently displayed on YouStep. */
export function currentIdentityDraft() {
  const state = /** @type {YouDraftState} */ (/** @type {unknown} */ (S));
  return {
    email: state.email.trim(),
    name: state.name.trim(),
    phone: cleanPhone(state.phone),
  };
}

/** Whether YouStep has an active, matching confirmation in this page session. */
export function isYouConfirmed() {
  const state = /** @type {YouDraftState} */ (/** @type {unknown} */ (S));
  if (!state.youConfirmed) {
    return false;
  }
  if (!state.confirmedDraft) {
    return true;
  }
  const now = currentIdentityDraft();
  return (
    state.confirmedDraft.name === now.name &&
    state.confirmedDraft.email === now.email &&
    state.confirmedDraft.phone === now.phone
  );
}

/** Freezes the currently visible YouStep identity values in memory (never detached across reloads). */
export function confirmYouDraft() {
  const state = /** @type {YouDraftState} */ (/** @type {unknown} */ (S));
  state.confirmedDraft = currentIdentityDraft();
  state.youConfirmed = true;
  state.youReviewNotice = "";
}

/** Invalidates identity confirmation whenever any YouStep field changes. */
export function invalidateYouConfirmation() {
  const state = /** @type {YouDraftState} */ (/** @type {unknown} */ (S));
  state.youConfirmed = false;
  state.confirmedDraft = null;
}

/** The shared fields read while deciding which page to show.
 * @typedef {{
 *   ai: string | null, app: { started?: boolean, phonePaired?: boolean, backupKeyUnsaved?: boolean, setup?: { aiPicks?: typeof AI_PICKS } } | null,
 *   backupKey: string | null, backupWhy: string, checkedFolders: boolean, current: string,
 *   explicitStep: string, far: string | null, folders: unknown[], hasBackup: boolean,
 *   ints: import("../../integrations/integrations").Integration[], recoveringKey: boolean,
 *   settings?: { aiDeferred?: boolean, backfillFrom?: string, engine?: string },
 *   setupCursor: string | null
 * }} NavigationState */
const navigation = /** @type {NavigationState} */ (/** @type {unknown} */ (S));

/** The integration `id` as the supervisor reads it now. @param {string} id */
export const integrationWithId = (id) =>
  navigation.ints.find((x) => x.id === id);

/** The AI's integration: what "How far back" prices, and where DeepSeek's first word shows. */
export const aiIntegration = () => integrationWithId("ai");

export const started = () => navigation.app?.started === true;

/** Where his words go, and what each costs: the AI's picks from the latest `/app` refresh, falling back to the initial catalog. */
export const AI_PICKS = SETUP_CATALOG.aiPicks;
export const aiPicks = () => navigation.app?.setup?.aiPicks ?? AI_PICKS;

/** The PC's own language, named in English: what `init --language` writes his memory in. */
export function memoryLanguage() {
  const code = (navigator.language || "en").slice(0, 2);
  return (
    SETUP_CATALOG.languages.find((l) => l.code === code)?.name ?? "English"
  );
}

// MARK: - The state a step is skipped on

/** Whether every use of the screen this PC can have is on, and its words can be read: nothing left to ask. */
export function isEveryScreenUseReady() {
  const { screenUnread, settings } =
    /** @type {{
     *   screenUnread: string,
     *   settings?: {
     *     host?: { screenOnPhone?: boolean },
     *     screen?: { remembersWords?: boolean, source?: "local" | "satellite" },
     *   }
     * }} */ (/** @type {unknown} */ (S));
  return (
    settings?.host?.screenOnPhone === true &&
    (settings.screen?.source === "satellite" ||
      (settings.screen?.remembersWords === true && screenUnread === ""))
  );
}

/** Whether Memory AI is ready (not deferred and working). */
export const isMemoryAiReady = () => {
  const { settings } = navigation;
  return (
    started() &&
    settings?.aiDeferred !== true &&
    aiIntegration()?.state === "working"
  );
};

/** Whether History ("How far back") is eligible: ready Memory AI, readable connected input, and no picked range. */
export const isHistoryEligible = () =>
  isMemoryAiReady() && hasEnabledSources() && !isKnown("far");

/** Whether first-run setup is still unfinished according to the durable machine-local cursor. */
export const hasUnfinishedFirstRun = () =>
  started() &&
  navigation.app?.phonePaired !== true &&
  typeof navigation.setupCursor === "string" &&
  navigation.setupCursor !== "" &&
  navigation.setupCursor !== "done";

/** Whether the History page is pricing a paid engine (requires explicit selection and a valid current estimate). */
export const isPaidHistory = () => {
  const choices = aiIntegration()?.howFarBack?.choices ?? [];
  const engine = navigation.settings?.engine;
  return (
    engine === "openrouter" ||
    engine === "both" ||
    choices.some((c) => c.usd !== undefined)
  );
};

/** Which answers make a step unnecessary: the AI's only once it works (or was deliberately deferred), so a broken one keeps its step.
 * @param {string} id */
export function isKnown(id) {
  switch (id) {
    case "ai": {
      const { settings } = navigation;
      return (
        started() &&
        navigation.ai === null &&
        (settings?.aiDeferred === true || aiIntegration()?.state === "working")
      );
    }
    case "backup": {
      return (
        navigation.hasBackup === true &&
        navigation.backupKey === null &&
        navigation.app?.backupKeyUnsaved !== true
      );
    }
    case "far": {
      const { settings } = navigation;
      return (
        aiIntegration()?.howFarBack?.picked !== undefined ||
        (typeof settings?.backfillFrom === "string" &&
          settings.backfillFrom !== "")
      );
    }
    case "computer_screen": {
      // Its last yes makes it known while it still shows: it leaves by its own answer.
      return (
        navigation.current !== "computer_screen" &&
        started() &&
        isEveryScreenUseReady()
      );
    }
    default: {
      return false;
    }
  }
}

/** Older tabs kept the pairing page under its former name. @param {string | null} id */
export const savedStepOf = (id) =>
  id === "you" ? "ai" : id === "phone" ? "pair" : id;

export const needsIdentity = () =>
  stepNow() === "ai" && !started() && !isYouConfirmed();

export const live = () => {
  const { explicitStep } = navigation;
  /** @type {string[]} */
  const steps = FIRST_RUN_STEPS.filter(
    (id) =>
      id === explicitStep ||
      (!isKnown(id) &&
        !(
          id === "backup" &&
          navigation.current === "pair" &&
          navigation.checkedFolders &&
          navigation.folders.length === 0 &&
          navigation.backupWhy === ""
        ) &&
        (id !== "far" || isHistoryEligible() || navigation.current === "far"))
  );
  if (
    explicitStep !== "" &&
    (OUTSIDE_STEPS.some((id) => id === explicitStep) ||
      explicitStep === "far") &&
    !steps.includes(explicitStep)
  ) {
    steps.push(explicitStep);
  }
  return steps;
};

/** Where "Set up later" on Sources goes: bypasses the rest of Apps and History to Backup in first run, or ends an explicit visit. */
export function skipAppsDestination() {
  if (navigation.explicitStep !== "") {
    return null;
  }
  const afterApps = Math.max(
    FIRST_RUN_STEPS.indexOf("far"),
    FIRST_RUN_STEPS.indexOf("messaging"),
    FIRST_RUN_STEPS.indexOf("sources")
  );
  if (afterApps === -1) {
    return null;
  }
  return live().find((id) => FIRST_RUN_STEPS.indexOf(id) > afterApps) ?? null;
}

/** Saving an answer can remove the current page before the next page is selected. Returns null past the last step.
 * Driven by entry intent (`explicitStep` vs first-run), never catalog membership. */
export function nextStep() {
  if (navigation.recoveringKey === true) {
    return null;
  }
  const current =
    navigation.explicitStep === "" &&
    FIRST_RUN_STEPS.includes(navigation.current)
      ? navigation.current
      : stepNow();
  if (navigation.explicitStep !== "") {
    if (current === "sources") {
      return "messaging";
    }
    if (current === "messaging") {
      return sourceFlow.isAfterSources && isHistoryEligible() ? "far" : null;
    }
    if (current === "ai") {
      return isHistoryEligible() ? "far" : null;
    }
    if (current === "computer_screen" && !started()) {
      return live().find((id) => id === "ai" || id === "pair") ?? null;
    }
    return null;
  }
  if (current === "sources") {
    return "messaging";
  }
  if (current === "messaging" && isHistoryEligible()) {
    return "far";
  }
  const at = FIRST_RUN_STEPS.indexOf(current);
  if (at === -1) {
    return null;
  }
  return live().find((id) => FIRST_RUN_STEPS.indexOf(id) > at) ?? null;
}

/** The step shown: recovery interrupts routing without overwriting explicitStep; explicit visits stay active; otherwise first-run step. @returns {string} */
export function stepNow() {
  if (navigation.recoveringKey === true) {
    return "backup";
  }
  const all = live();
  if (all.includes(navigation.current)) return navigation.current;
  // A separate visit can finish the saved page. Resume forward, as on Mac.
  const at = FIRST_RUN_STEPS.indexOf(navigation.current);
  return (
    (at !== -1
      ? FIRST_RUN_STEPS.slice(at + 1).find((id) => all.includes(id))
      : undefined) ??
    all.at(0) ??
    "pair"
  );
}

/** Whether the foot's one answer can't be pressed: one runs, Life stopped answering (closing the finished page needs no
 * answer from it), his details aren't complete, or he picked no folder for the copy yet. */
export function isAnswerOff() {
  const {
    agentAccess,
    app,
    backupKey,
    busy,
    confirmingDeepSeek,
    done,
    flows,
    folder,
    lost,
    name,
    pendingAi,
    phone,
  } =
    /** @type {{ agentAccess: string | null, app: { started?: boolean } | null, backupKey: string | null, busy: object | null, confirmingDeepSeek?: boolean, done: boolean, flows: { ai?: unknown }, folder: object | null, lost: boolean, name: string, pendingAi: string | null, phone: string }} */ (
      /** @type {unknown} */ (S)
    );
  return (
    busy !== null ||
    (lost && !done) ||
    (stepNow() === "ai" &&
      !done &&
      !needsIdentity() &&
      app?.started === false &&
      flows.ai === undefined &&
      confirmingDeepSeek !== true &&
      (agentAccess === null || pendingAi === null)) ||
    (stepNow() === "backup" &&
      !done &&
      (backupKey ?? "") === "" &&
      folder === null &&
      !isBackupSet(S)) ||
    (stepNow() === "address" &&
      !done &&
      isAddressAnswerOff(
        /** @type {Parameters<typeof isAddressAnswerOff>[0]} */ (
          /** @type {unknown} */ (S)
        )
      )) ||
    (needsIdentity() && (name.trim() === "" || invalidPhone(phone)))
  );
}

/** The step's place among the ones he still has to answer. @returns {number} */
export const stepAt = () => live().indexOf(String(stepNow()));

const sourceFlow = /** @type {{ isAfterSources: boolean }} */ (
  /** @type {unknown} */ (S)
);

/** Kept through a reload, as the step is. @param {boolean} isAfterSources */
export function keepAfterSources(isAfterSources) {
  sourceFlow.isAfterSources = isAfterSources;
  storage?.setItem("afterSources", String(isAfterSources));
}

/** The Messaging or History page reached from explicit Sources: it has a Back and the flow's dots; opened by itself it has neither. */
export const isInSourceFlow = () =>
  navigation.explicitStep !== "" &&
  (stepNow() === "messaging" || stepNow() === "far") &&
  sourceFlow.isAfterSources;

/** A page opened by itself (the closing screen, the tray, a Mac step): Back has nowhere to go, and its answer closes it.
 * Driven by entry intent (`explicitStep`), never catalog membership. */
export const isAlone = () => {
  if (navigation.recoveringKey === true) {
    return true;
  }
  const { explicitStep } = navigation;
  if (explicitStep === "") {
    return false;
  }
  if (explicitStep === "sources" || isInSourceFlow()) {
    return false;
  }
  if (explicitStep === "computer_screen" && !started()) {
    return false;
  }
  return explicitStep === stepNow();
};

/** Maps a step id to its progress dot key (`sources` and `messaging` share one dot).
 * @param {string} step */
export const progressDotKeyOf = (step) =>
  step === "messaging" ? "sources" : step;

/** Progress dots shown in the footer: first-run steps (grouping `sources` and `messaging` under one dot),
 * standalone Connect apps (`sources` + eligible `far`), and empty on standalone outside pages. */
export function progressSteps() {
  if (navigation.recoveringKey === true || isAlone()) {
    return [];
  }
  const current = String(stepNow());
  if (navigation.explicitStep !== "") {
    if (navigation.explicitStep === "sources" || isInSourceFlow()) {
      return isHistoryEligible() || current === "far"
        ? ["sources", "far"]
        : ["sources"];
    }
    return [];
  }
  const steps = live();
  const hasSources = steps.includes("sources");
  return steps.filter((id) => !(id === "messaging" && hasSources));
}

/** The sources setup offers (`isHiddenInSetup` is the server's), Google first; macOS ones are never served here (`appHere`). */
export function sources() {
  const { ints } =
    /** @type {{ ints: { group?: string, id: string, isHiddenInSetup?: boolean, state?: string }[] }} */ (
      /** @type {unknown} */ (S)
    );
  const all = ints.filter(
    (x) => x.group === "sources" && x.isHiddenInSetup !== true
  );
  return [
    ...all.filter((x) => x.id === "google"),
    ...all.filter((x) => x.id !== "google"),
  ];
}

/** The messaging networks setup signs in through a bridge. */
export function messagingApps() {
  const { ints } =
    /** @type {{ ints: { group?: string, id: string, state?: string }[] }} */ (
      /** @type {unknown} */ (S)
    );
  return ints.filter((x) => x.group === "messaging");
}

/** Readable connected inputs (sources or messaging): never counts checked boxes (`S.picked`) or broken/off rows. */
export const hasEnabledSources = () => {
  const { settings } = /** @type {{ settings?: { sources?: string[] } }} */ (
    /** @type {unknown} */ (S)
  );
  const isConnected = (/** @type {{ state?: string }} */ x) =>
    x.state === "working" || x.state === "connecting";
  return (
    (settings?.sources?.includes("whatsapp") ?? false) ||
    sources().some(isConnected) ||
    messagingApps().some(isConnected)
  );
};

/** The cloud a copy would go to, by the folder's first name: what may never read his key. */
export const provider = () => {
  const { folder } = /** @type {{ folder: { name?: string } | null }} */ (S);
  return folder?.name?.split(" ")[0] ?? "your cloud";
};

/** The range "How far back" would read from: paid choices require explicit selection and a valid current USD estimate. */
export function picked() {
  const choices = aiIntegration()?.howFarBack?.choices ?? [];
  if (choices.length === 0) {
    return null;
  }
  if (isPaidHistory()) {
    if (typeof navigation.far !== "string" || navigation.far === "") {
      return null;
    }
    const chosen = choices.find((c) => c.from === navigation.far) ?? null;
    return chosen !== null &&
      typeof chosen.usd === "number" &&
      Number.isFinite(chosen.usd)
      ? chosen
      : null;
  }
  return (
    choices.find((c) => c.from === navigation.far) ??
    choices.find((c) => c.pick === true) ??
    choices[0]
  );
}

/** The command a pick runs, from what the helper says now: `ai` once Life runs, else `init` with his name and email. */
export function aiCommand(defer = false) {
  const state =
    /** @type {{ agentAccess: string | null, ai: string | null, draftReplies: boolean, confirmedDraft: { email: string, name: string, phone: string } | null }} */ (
      /** @type {unknown} */ (S)
    );
  if (
    defer
      ? started() || state.ai !== null
      : state.ai === null || state.ai === ""
  ) {
    return null;
  }
  if (started()) {
    return ["ai", state.ai];
  }
  if (!isYouConfirmed()) {
    return null;
  }
  const draft = state.confirmedDraft ?? currentIdentityDraft();
  if (draft.name === "" || (draft.phone !== "" && !E164.test(draft.phone))) {
    return null;
  }
  const { email, name, phone: cleaned } = draft;
  const accessArgs =
    !defer && (state.agentAccess === "full" || state.agentAccess === "ask")
      ? ["--agent-access", state.agentAccess]
      : [];
  return [
    "init",
    "--name",
    name,
    "--engine",
    defer ? "later" : state.ai,
    "--language",
    memoryLanguage(),
    "--never-sleep",
    "false",
    ...accessArgs,
    ...(!defer && state.draftReplies === false
      ? ["--draft-replies", "false"]
      : []),
    ...(email !== "" ? ["--email", email] : []),
    ...(cleaned !== "" && E164.test(cleaned) ? ["--phone", cleaned] : []),
  ];
}

/** Whether OpenRouter's credits reached Life: the AI integration's own `credits` requirement is done. */
export const creditsDone = () =>
  aiIntegration()?.requirements.some((r) => r.kind === "credits" && r.done) ===
  true;

/** Whether Life has an AI to keep until a new one is signed in: one that waits on him was never signed in, unless all
 * it lacks is a balance nobody could read. */
export const hasAiToKeep = () => {
  const ai =
    /** @type {{ requirements?: { isUnread?: boolean, kind: string }[], state?: string } | undefined} */ (
      /** @type {unknown} */ (aiIntegration())
    );
  return (
    started() &&
    ai?.state !== "off" &&
    (ai?.state !== "waiting_on_user" ||
      ai.requirements?.some(
        (r) => r.kind === "credits" && r.isUnread === true
      ) === true)
  );
};

/** Why Windows cannot show a phone pairing QR yet, as computed by the setup server (`phonePairProblemOf`). */
export function phoneOriginProblem() {
  const { app } =
    /** @type {{ app?: { phonePairProblem?: string } | null }} */ (
      /** @type {unknown} */ (S)
    );
  return app?.phonePairProblem ?? "";
}

/**
 * Setup is finished: Life runs and a phone is paired (the server's own `isFinished`), by `/app`'s answer.
 * @param {{ phonePaired?: boolean, started?: boolean } | null | undefined} app
 */
export const isFinished = (app) =>
  app?.started === true && app.phonePaired === true;

/**
 * Notes `/app`'s answer on the pair step; true when it shows a phone paired since he entered it. The first answer after an
 * unanswered entry only notes the phone it finds: a paired install's "Pair an app…" stays on the code (#3742).
 * @param {{ phonePaired?: boolean }} app
 */
export function notePhoneOnPairStep(app) {
  const paired = app.phonePaired === true;
  S.pairedAtEntry ??= paired;
  return S.pairedAtEntry === false && paired;
}

/**
 * Whether a pendant is actually paired in the live integrations list (`S.ints`), matching `tray.ts` and Mac's `Integration.isPendantPaired`.
 * @param {readonly { id?: string, state?: string, requirements?: readonly { kind?: string, what?: string, done?: boolean }[] }[] | null | undefined} ints
 */
export function hasPairedPendantIn(ints) {
  const pendant = (ints ?? []).find((i) => i.id === "pendant");
  if (!pendant || pendant.state === "off") {
    return false;
  }
  const req = (pendant.requirements ?? []).find(
    (r) => r.kind === "device" && r.what === "pendant"
  );
  return req ? req.done !== false : true;
}

/**
 * The pair step entered, with `/app`'s last answer: none yet notes nothing, and its first answer on this step does
 * (`notePhoneOnPairStep`, #3742).
 * @param {{ phonePaired?: boolean } | null} app
 */
export function enterPair(app) {
  const state =
    /** @type {{
     *   activityScan?: unknown,
     *   checkingPair: boolean,
     *   code: string,
     *   codeExpired: boolean,
     *   codeTimer: number,
     *   link: string,
     *   loadingCode: boolean,
     *   origin: string,
     *   originWhy: string,
     *   pairCheckNote: string,
     *   pairEpoch?: number,
     *   pairedAtEntry: boolean | undefined,
     *   pairSince: number,
     *   qrFailed: boolean,
     *   saveWhy: string,
     *   settings?: { connector?: { origin?: string } }
     * }} */ (/** @type {unknown} */ (S));
  state.activityScan = undefined;
  clearTimeout(state.codeTimer);
  state.codeTimer = 0;
  state.pairEpoch = (state.pairEpoch ?? 0) + 1;
  state.pairedAtEntry = app === null ? undefined : app.phonePaired === true;
  state.pairSince = pageNow();
  state.link = "";
  state.code = "";
  state.loadingCode = false;
  state.codeExpired = false;
  state.qrFailed = false;
  state.checkingPair = false;
  state.pairCheckNote = "";
  state.saveWhy = "";
  state.originWhy = "";
  state.origin = state.settings?.connector?.origin ?? "";
}
