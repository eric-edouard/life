// The Windows setup page's state (`S`) and everything read off it alone: the steps, which are skipped, the sources,
// the AI's picks and the command a pick runs. Its lists are the setup catalog's (`SETUP_CATALOG`). No drawing and no request here: `setup.js` does both.

import pageNow from "../page-clock.js";
import { isAddressAnswerOff } from "./setup-address.js";
import SETUP_CATALOG from "./setup-catalog.js";
import { cleanPhone, E164, invalidPhone, isBackupSet } from "./setup-steps.js";

/** The Mac's pages Windows has none of, each with why: any other page of the catalog must be here too. */
export const MAC_ONLY = new Map([
  ["full_disk_access", "Windows asks no permission to read his own files."],
  ["power", "On Windows, Always on is on the About you page."],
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
  ai: null,
  aiInterrupted: "",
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
  drawn: "",
  email: "",
  explicitStep: "",
  extraGoogle: "",
  far: null,
  flows: {},
  folder: null,
  folders: [],
  hasBackup: false,
  // `backup check` answered: until then "not ready" is not known.
  checkedBackup: false,
  ints: [],
  keepsAwake: storage?.getItem("keepsAwake") !== "false",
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
  reportWanted: null,
  returnStep: "",
  // "Let your computer reach you": what Windows allows, the language it can't read yet and where adding it stands, the
  // uses the page walks through and where it is, then the parts asked for that one on this visit.
  screenAccess: null,
  screenAdding: "",
  screenAsked: [],
  screenAt: 0,
  screenSaveFailed: false,
  screenUnread: "",
  screenUses: ["find", "calls", "phone"],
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
 *   confirmedDraft: { email: string, keepsAwake: boolean, name: string, phone: string } | null,
 *   email: string,
 *   keepsAwake: boolean,
 *   name: string,
 *   phone: string,
 *   youConfirmed: boolean,
 *   youReviewNotice: string
 * }} YouDraftState */

/** Returns the normalized identity & power draft currently displayed on YouStep. */
export function currentIdentityDraft() {
  const state = /** @type {YouDraftState} */ (/** @type {unknown} */ (S));
  return {
    email: state.email.trim(),
    keepsAwake: state.keepsAwake !== false,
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
    state.confirmedDraft.phone === now.phone &&
    state.confirmedDraft.keepsAwake === now.keepsAwake
  );
}

/** Freezes the currently visible YouStep identity & power values in memory (never detached across reloads). */
export function confirmYouDraft() {
  const state = /** @type {YouDraftState} */ (/** @type {unknown} */ (S));
  state.confirmedDraft = currentIdentityDraft();
  state.youConfirmed = true;
  state.youReviewNotice = "";
}

/** Invalidates identity confirmation whenever any YouStep field or power preference changes. */
export function invalidateYouConfirmation() {
  const state = /** @type {YouDraftState} */ (/** @type {unknown} */ (S));
  state.youConfirmed = false;
  state.confirmedDraft = null;
}

/** The integration `id` as the supervisor reads it now. */
export const integrationWithId = (id) => S.ints.find((x) => x.id === id);

/** The AI's integration: what "How far back" prices, and where DeepSeek's first word shows. */
export const aiIntegration = () => integrationWithId("ai");

export const started = () => S.app?.started === true;

/** Where his words go, and what each costs: the AI's picks from the latest `/app` refresh, falling back to the initial catalog. */
export const AI_PICKS = SETUP_CATALOG.aiPicks;
export const aiPicks = () =>
  (S.app?.setup?.aiPicks ?? AI_PICKS).map((pick) => {
    if (pick.id === "claude") {
      return {
        ...pick,
        line: "Use your Claude Pro or Max plan. Your words go to Anthropic.",
      };
    }
    if (pick.id === "codex") {
      return {
        ...pick,
        line: "Use your ChatGPT plan. Your words go to OpenAI.",
      };
    }
    return pick;
  });

/** The PC's own language, named in English: what `init --language` writes his memory in. */
export function memoryLanguage() {
  const code = (navigator.language || "en").slice(0, 2);
  return (
    SETUP_CATALOG.languages.find((l) => l.code === code)?.name ?? "English"
  );
}

// MARK: - The state a step is skipped on

/** Whether any enabled screen use is missing its required OS permission or OCR language on this PC. */
export function hasMissingScreenPermission() {
  const { screenAccess, screenUnread, settings } =
    /** @type {{
     *   screenAccess: Record<string, string> | null,
     *   screenUnread: string,
     *   settings?: {
     *     host?: { screenOnPhone?: boolean },
     *     screen?: { remembersWords?: boolean },
     *     voice?: { listensToCalls?: boolean },
     *   }
     * }} */ (/** @type {unknown} */ (S));
  if (settings?.screen?.remembersWords === true && screenUnread !== "") {
    return true;
  }
  if (screenAccess === null) {
    return false;
  }
  if (
    settings?.voice?.listensToCalls === true &&
    screenAccess.microphone !== "done"
  ) {
    return true;
  }
  if (
    settings?.host?.screenOnPhone === true &&
    screenAccess.accessibility !== "done"
  ) {
    return true;
  }
  return false;
}

/** Which answers make a step unnecessary: the AI's only once it works, so a broken one keeps its step.
 * @param {string} id */
export function isKnown(id) {
  switch (id) {
    case "ai": {
      return started() && S.ai === null && aiIntegration()?.state === "working";
    }
    case "backup": {
      return S.hasBackup === true && S.backupKey === null;
    }
    case "far": {
      return aiIntegration()?.howFarBack?.picked !== undefined;
    }
    case "computer_screen": {
      return started() && !hasMissingScreenPermission();
    }
    case "you": {
      return started();
    }
    default: {
      return false;
    }
  }
}

/** Older tabs kept the pairing page under its former name. */
export const savedStepOf = (id) => (id === "phone" ? "pair" : id);

export const live = () => {
  const { explicitStep } = /** @type {{ explicitStep: string }} */ (
    /** @type {unknown} */ (S)
  );
  /** @type {string[]} */
  const steps = FIRST_RUN_STEPS.filter(
    (id) => id === explicitStep || !isKnown(id)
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

/** Saving an answer can remove the current page before the next page is selected. Returns null past the last step.
 * `far` stays inline inside the deferred source-connection flow (`sources -> messaging -> far`) when sources are enabled and no
 * historical range has been picked yet. */
export function nextStep() {
  const current = stepNow();
  if (current === "sources") {
    return "messaging";
  }
  if (current === "messaging" && hasEnabledSources() && !isKnown("far")) {
    return "far";
  }
  const at = FIRST_RUN_STEPS.indexOf(current);
  if (at === -1) {
    return null;
  }
  return live().find((id) => FIRST_RUN_STEPS.indexOf(id) > at) ?? null;
}

/** The step shown: an explicitly opened outside page stays active; otherwise the reached first-run step or next unanswered.
 * Before initialization (`started === false`), AI cannot be reached before YouStep has disclosed Always On power. */
export function stepNow() {
  const all = live();
  /** @type {string} */
  let candidate;
  if (
    S.explicitStep !== "" &&
    S.current === S.explicitStep &&
    all.includes(S.explicitStep)
  ) {
    candidate = S.explicitStep;
  } else {
    const at = all.indexOf(S.current);
    candidate = at !== -1 ? S.current : (all[0] ?? "pair");
  }
  if (!started() && !isYouConfirmed() && candidate === "ai") {
    return "you";
  }
  return candidate;
}

/** Whether the foot's one answer can't be pressed: one runs, Life stopped answering (closing the finished page needs no
 * answer from it), his details aren't complete, or he picked no folder for the copy yet. */
export function isAnswerOff() {
  const { backupKey, busy, done, folder, lost, name, phone } =
    /** @type {{ backupKey: string | null, busy: object | null, done: boolean, folder: object | null, lost: boolean, name: string, phone: string }} */ (
      /** @type {unknown} */ (S)
    );
  return (
    busy !== null ||
    (lost && !done) ||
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
    (stepNow() === "you" && (name.trim() === "" || invalidPhone(phone)))
  );
}

/** The step's place among the ones he still has to answer. */
export const stepAt = () => live().indexOf(String(stepNow()));

const sourceFlow = /** @type {{ isAfterSources: boolean }} */ (
  /** @type {unknown} */ (S)
);

/** Kept through a reload, as the step is. @param {boolean} isAfterSources */
export function keepAfterSources(isAfterSources) {
  sourceFlow.isAfterSources = isAfterSources;
  storage?.setItem("afterSources", String(isAfterSources));
}

/** The Messaging page reached from Sources: it has a Back and the flow's dots; opened by itself it has neither. */
export const isInSourceFlow = () =>
  stepNow() === "messaging" && sourceFlow.isAfterSources;

/** A page opened by itself (the closing screen, the tray, a Mac step): Back has nowhere to go, and its answer closes it. The
 * computer's screen is one of setup's pages too: alone once Life is set up. */
export const isAlone = () => {
  const { explicitStep } = /** @type {{ explicitStep: string }} */ (S);
  return (
    explicitStep !== "" &&
    explicitStep === stepNow() &&
    explicitStep !== "far" &&
    !isInSourceFlow() &&
    (!FIRST_RUN_STEPS.some((step) => step === explicitStep) ||
      (explicitStep === "computer_screen" && started()))
  );
};

/** Progress dots shown in the footer: first-run steps during initial setup, `sources -> messaging -> far` during deferred source
 * connection, and empty on standalone outside pages (backup, langs, address, agents). */
export function progressSteps() {
  const current = String(stepNow());
  if (
    !FIRST_RUN_STEPS.some((id) => id === "sources") &&
    (current === "sources" || current === "far" || isInSourceFlow())
  ) {
    return isKnown("far") || !hasEnabledSources()
      ? ["sources", "messaging"]
      : ["sources", "messaging", "far"];
  }
  const { explicitStep } = /** @type {{ explicitStep: string }} */ (
    /** @type {unknown} */ (S)
  );
  if (
    isAlone() ||
    (explicitStep !== "" && !FIRST_RUN_STEPS.some((id) => id === current))
  ) {
    return [];
  }
  return live();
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

export const hasEnabledSources = () => {
  const { settings } = /** @type {{ settings?: { sources?: string[] } }} */ (
    /** @type {unknown} */ (S)
  );
  return (
    (settings?.sources?.includes("whatsapp") ?? false) ||
    sources().some((x) => x.state !== "off") ||
    messagingApps().some((x) => x.state !== "off")
  );
};

/** The cloud a copy would go to, by the folder's first name: what may never read his key. */
export const provider = () => {
  const { folder } = /** @type {{ folder: { name?: string } | null }} */ (S);
  return folder?.name?.split(" ")[0] ?? "your cloud";
};

/** The range "How far back" would read from: Life's pick from the server until he picks another. */
export function picked() {
  const choices = aiIntegration()?.howFarBack?.choices ?? [];
  if (choices.length === 0) {
    return null;
  }
  return (
    choices.find((c) => c.from === S.far) ??
    choices.find((c) => c.pick) ??
    choices[0]
  );
}

/** The command a pick runs, from what the helper says now: `ai` once Life runs, else `init` with his name and email. */
export function aiCommand() {
  const state =
    /** @type {{ ai: string | null, confirmedDraft: { email: string, keepsAwake: boolean, name: string, phone: string } | null }} */ (
      /** @type {unknown} */ (S)
    );
  if (state.ai === null || state.ai === "") {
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
  const { email, keepsAwake, name, phone: cleaned } = draft;
  return [
    "init",
    "--name",
    name,
    "--engine",
    state.ai,
    "--language",
    memoryLanguage(),
    "--never-sleep",
    keepsAwake === false ? "false" : "true",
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
