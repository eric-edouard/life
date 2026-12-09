// The Windows setup page's state (`S`) and everything read off it alone: the steps, which are skipped, the sources,
// the AI's picks and the command a pick runs. No drawing and no request here: `setup.js` does both.

import { cleanPhone, E164 } from "./setup-steps.js";

export const STEPS = [
  "computer",
  "you",
  "ai",
  "langs",
  "sources",
  "far",
  "backup",
  "phone",
];
/** The languages setup offers, in the design's order. */
export const LANGS = [
  "English",
  "French",
  "German",
  "Spanish",
  "Thai",
  "Italian",
  "Portuguese",
  "Other",
];
/** What each PC language is called in English: Life writes his memory in it. */
const LANGUAGE_NAMES = {
  de: "German",
  en: "English",
  es: "Spanish",
  fr: "French",
  it: "Italian",
  pt: "Portuguese",
  th: "Thai",
};
/** The three answers of "How far back", by the range's place (the helper offers exactly these three). */
export const FAR = ["Read 3 months", "Read the last year", "Read everything"];
/** Where he makes his ElevenLabs key, and where OpenRouter's credits are bought. */
export const ELEVEN_KEYS = "https://elevenlabs.io/app/settings/api-keys";
export const OPENROUTER_CREDITS = "https://openrouter.ai/settings/credits";

/** The page's state: what the steps draw and what the answers wrote. A page's own data, so no shape is declared.
 * @type {any} */
export const S = {
  ai: null,
  app: null,
  backupKey: null,
  code: "",
  codeTimer: 0,
  computer: null,
  current: "computer",
  drawn: "",
  elevenKey: "",
  elevenWhy: "",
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
  paired: false,
  pairedAtEntry: false,
  phone: "",
  picked: {},
  rowWhy: {},
  saveWhy: "",
  settings: {},
  voiceKeySet: false,
};

/** The integration `id` as the supervisor reads it now. */
export const integrationWithId = (id) => S.ints.find((x) => x.id === id);

/** The AI's integration: what "How far back" prices, and where DeepSeek's first word shows. */
export const aiIntegration = () => integrationWithId("ai");

const started = () => S.app?.started === true;

/** Where his words go, and what each costs: the Mac's own three answers (`AIPick`). */
export const AI_PICKS = [
  {
    fig: "in your plan",
    id: "claude",
    line: "Your words go to Anthropic. Uses your Claude Pro or Max plan; usually the best answers.",
    name: "Claude",
  },
  {
    fig: "$5–20",
    figSmall: "a month, by use",
    id: "openrouter",
    line: "Your words go to OpenRouter, then to DeepSeek V4.1 Flash, only at providers that keep nothing.",
    name: "DeepSeek",
  },
  {
    fig: "",
    id: "both",
    line: "Your memory on DeepSeek, Life's agents on Claude. Your words go to both.",
    name: "Both",
  },
];

/** The PC's own language, named in English: what `init --language` writes his memory in. */
export function memoryLanguage() {
  const code = (navigator.language || "en").slice(0, 2);
  return LANGUAGE_NAMES[code] ?? "English";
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
    default:
      return false;
  }
}

export const live = () =>
  STEPS.filter((id) => id === S.explicitStep || !isKnown(id));

/** The step shown: the one he reached, or, once its answer is known, the next one still unanswered. */
export function stepNow() {
  const all = live();
  const at = all.indexOf(S.current);
  return at >= 0 ? S.current : (all[0] ?? "phone");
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
