// Initial state object and static catalog constants for the Windows setup page (`setup-state.js`).

import SETUP_CATALOG from "./setup-catalog.js";

/** The Mac's pages Windows has none of, each with why: any other page of the catalog must be here too. */
export const MAC_ONLY = new Map([
  ["permissions", "macOS permission panes don't exist on Windows."],
  ["power", "Windows manages sleep directly from Computer sleep."],
  ["unlock", "Unlock from iPhone works with a Mac only."],
]);

/** First-run pages on Windows in catalog order (`pair` follows `ai`; `address` and `agents` are outside-only).
 * @type {string[]} */
export const FIRST_RUN_STEPS = SETUP_CATALOG.firstRunPages.filter(
  (id) => !MAC_ONLY.has(id)
);

/** Outside-only or directly reachable pages on Windows (tray, closing screen, or phone Settings links).
 * @type {string[]} */
export const OUTSIDE_STEPS = SETUP_CATALOG.outsidePages.filter(
  (id) => !MAC_ONLY.has(id)
);

/** Every supported Windows setup page (first-run + outside-only).
 * @type {string[]} */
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
/** The AI picks listed in the setup catalog. */
export const AI_PICKS = SETUP_CATALOG.aiPicks;

const storage = /** @type {Storage | undefined} */ (
  /** @type {unknown} */ (globalThis.sessionStorage)
);
const doc =
  /** @type {{ body?: { dataset?: { started?: string } } } | undefined} */ (
    /** @type {unknown} */ (globalThis.document)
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
  started: Boolean(doc?.body?.dataset?.started),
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

export default null;
