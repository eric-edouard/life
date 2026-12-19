// The Windows setup page's state (`S`) and everything read off it alone: the steps, which are skipped, the sources,
// the AI's picks and the command a pick runs. Its lists are the setup catalog's (`SETUP_CATALOG`). No drawing and no request here: `setup.js` does both.

import SETUP_CATALOG from "./setup-catalog.js";
import { cleanPhone, E164, pageNow } from "./setup-steps.js";

/** The pages only a Mac has: messaging's bridges and the web address. */
const MAC_ONLY_PAGES = new Set(["messaging", "address"]);
/** Setup's pages this page draws, in the catalog's order. */
export const STEPS = SETUP_CATALOG.pages.filter((p) => !MAC_ONLY_PAGES.has(p));
/** The languages setup offers, in the design's order. */
export const LANGS = SETUP_CATALOG.languages.map((l) => l.name);
/** The three answers of "How far back", by the range's place (the helper offers exactly these three). */
export const FAR = SETUP_CATALOG.farAnswers;
/** Where OpenRouter's credits are bought. */
export const OPENROUTER_CREDITS = "https://openrouter.ai/settings/credits";

/** The page's state: what the steps draw and what the answers wrote. A page's own data, so no shape is declared.
 * @type {any} */
export const S = {
  // The agents page also keeps, once known: `agents` (his agent accounts as T3 lists them, `agent-service providers`),
  // `agentSignIn` (a sign-in he started: its account and T3's step) and `agentSigningOut` (the account whose Sign out
  // he tapped, asking once before it signs out across this PC).
  agentsWhy: "",
  ai: null,
  app: null,
  backupKey: null,
  code: "",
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
  done: Boolean(globalThis.sessionStorage?.getItem("done")),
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
  ints: [],
  key: "",
  langs: {},
  link: "",
  markSvg: "",
  name: "",
  needsAI: false,
  openedUrl: "",
  origin: "",
  originWhy: "",
  pairedAtEntry: false,
  pairSince: 0,
  phone: "",
  picked: {},
  rowWhy: {},
  saveWhy: "",
  settings: {},
  speechChoice: "",
  speechProgress: "",
  speechAbort: null,
  voiceKeySet: false,
};

/** The integration `id` as the supervisor reads it now. */
export const integrationWithId = (id) => S.ints.find((x) => x.id === id);

/** The AI's integration: what "How far back" prices, and where DeepSeek's first word shows. */
export const aiIntegration = () => integrationWithId("ai");

export const started = () => S.app?.started === true;

/** Where his words go, and what each costs: the AI's picks from the latest `/app` refresh, falling back to the initial catalog. */
export const AI_PICKS = SETUP_CATALOG.aiPicks;
// Only offer standalone memory accounts on Windows. The combined plan requires a separate agent route.
export const aiPicks = () =>
  (S.app?.setup?.aiPicks ?? AI_PICKS)
    .filter((pick) => ["claude", "codex", "openrouter"].includes(pick.id))
    .map((pick) => {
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

/** Which answers make a step unnecessary: the AI's only once it works, so a broken one keeps its step. */
export function isKnown(id) {
  switch (id) {
    case "ai":
      return started() && S.ai === null && aiIntegration()?.state === "working";
    case "backup":
      return S.hasBackup && S.backupKey === null;
    case "far":
      return aiIntegration()?.howFarBack?.picked !== undefined;
    case "you":
      return started();
    case "agents":
      // Only ever opened from outside (a Mac step, the tray): never a step of the first setup.
      return true;
    default:
      return false;
  }
}

/** Older tabs kept the pairing page under its former name. */
export const savedStepOf = (id) => (id === "phone" ? "pair" : id);

export const live = () =>
  STEPS.filter((id) => id === S.explicitStep || !isKnown(id));

/** Saving an answer can remove the current page before the next page is selected. */
export function nextStep() {
  const at = STEPS.indexOf(S.current);
  return live().find((id) => STEPS.indexOf(id) > at) ?? "pair";
}

/** The step shown: the one he reached, or, once its answer is known, the next one still unanswered. */
export function stepNow() {
  const all = live();
  const at = all.indexOf(S.current);
  return at >= 0 ? S.current : (all[0] ?? "pair");
}

/** The step's place among the ones he still has to answer. */
export const stepAt = () => live().indexOf(stepNow());

/** The sources setup offers (`isHiddenInSetup` is the server's), Google first; macOS ones are never served here (`appHere`). */
export function sources() {
  const all = S.ints.filter((x) => x.group === "sources" && !x.isHiddenInSetup);
  return [
    ...all.filter((x) => x.id === "google"),
    ...all.filter((x) => x.id !== "google"),
  ];
}

export const hasEnabledSources = () => sources().some((x) => x.state !== "off");

/** The cloud a copy would go to, by the folder's first name: what may never read his key. */
export const provider = () => S.folder?.name?.split(" ")[0] ?? "Life";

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
  if (!S.ai) {
    return null;
  }
  if (started()) {
    return ["ai", S.ai];
  }
  const email = S.email.trim();
  const cleaned = cleanPhone(S.phone);
  return [
    "init",
    "--name",
    S.name.trim(),
    "--engine",
    S.ai,
    "--language",
    memoryLanguage(),
    ...(email ? ["--email", email] : []),
    ...(cleaned && E164.test(cleaned) ? ["--phone", cleaned] : []),
  ];
}

/** Whether OpenRouter's credits reached Life: the AI integration's own `credits` requirement is done. */
export const creditsDone = () =>
  aiIntegration()?.requirements.some((r) => r.kind === "credits" && r.done) ===
  true;

/** Why Windows cannot show a phone pairing QR yet, as computed by the setup server (`phonePairProblemOf`). */
export function phoneOriginProblem() {
  return S.app?.phonePairProblem ?? "";
}

/** Setup is finished: Life runs and a phone is paired (the server's own `isFinished`), by `/app`'s answer. */
export const isFinished = (app) =>
  app?.started === true && app?.phonePaired === true;

export function enterPair() {
  S.pairedAtEntry = S.app?.phonePaired === true;
  S.pairSince = pageNow();
  S.link = "";
  S.code = "";
  S.saveWhy = "";
  S.originWhy = "";
  S.origin = S.settings?.connector?.origin ?? "";
}
