import type { AutomationAct } from "../../core/imessage-automation";
import { AUTOMATION_ACTS } from "../../core/imessage-automation";
import WORDS from "./mac-step-words.json";
import { MESSAGING_WORDS } from "./messaging-words";
import type { SettingSection } from "./setting-sections";
import { TEACH_VOICE_WORDS } from "./teach-voice-words";

// A Mac step: a sign-in, key or permission only his Mac can take, opened from his phone's Settings (`openMacSetupStep`,
// `host/setup/mac-steps.ts`); not an access card, which is a request for a permission. The closed list: each step has a pane
// to open, setup's page (Life.app's setup window, or Windows' setup page) or a permission's (the permissions helper).
// Its words are Gemini's (`mac-step-words.json`). Messaging sign-in runs on the phone once the bridge is installed and has its keys.

/** A step's status as the screen shows it: `waiting` once opened on his Mac, until its status changes. */
export const MAC_STEP_STATUSES = [
  "done",
  "needed",
  "waiting",
  "broken",
] as const;
export type MacStepStatus = (typeof MAC_STEP_STATUSES)[number];

/** Setup's pages a Mac step opens (the catalog's `outsidePages`), by their ids. */
export const SETUP_PAGES = [
  "address",
  "agents",
  "ai",
  "backup",
  "computer_screen",
  "langs",
  "messaging",
  "pair",
  "power",
  "sources",
  "unlock",
  "voice",
] as const;
export type SetupPage = (typeof SETUP_PAGES)[number];

/** Setup's first-run pages in the order he meets them (Life.app's `SetupStep`; Windows' page draws those it has).
 * Optional connections (`langs`, `sources`, `messaging`, `backup`, `address`, `power`, `agents`, `unlock`) are outside
 * first-run (`SETUP_PAGES`), `voice` shows only to an owner whose voice Life doesn't know, and `far` stays inline inside the source-connection flow. */
const FIRST_RUN_PAGES = [
  "computer",
  "full_disk_access",
  "computer_screen",
  "you",
  "ai",
  "pair",
] as const satisfies readonly string[];

/** Every setup page id across first-run, inline-only (`far`), and outside-only pages (used by reporting enums and parity gates). */
export const ALL_SETUP_PAGES = [
  ...FIRST_RUN_PAGES,
  "langs",
  "sources",
  "messaging",
  "far",
  "backup",
  "address",
  "power",
  "agents",
  "unlock",
  "voice",
] as const;

/** The words of iMessage automation's acts, as its tile under the iMessage source names them. */
const AUTOMATION_ACT_WORDS: Record<AutomationAct, string> = {
  edit: "Edit",
  reaction: "React",
  read: "Mark read",
  reply: "Reply",
  typing: "See typing",
  unsend: "Unsend",
};

/** The one setup catalog, read by Life.app (in `life app`'s answer) and Windows' setup page (`setup-catalog.js`): the
 * pages in order and those a Mac step opens, the languages offered (with the code a computer reports for each), the
 * three answers of "How far back" by the range's place, the AI's picks (`init --engine`'s names) with their
 * words, the web address's suffix, the acts iMessage automation's test proves, and the messaging and voice steps' words. */
export const SETUP_CATALOG = {
  addressSuffix: ".hostedbyme.app",
  aiPicks: [
    {
      fig: "in your plan",
      id: "claude",
      line: "Use Claude Pro or Max. Your words go to Anthropic.",
      name: "Claude",
    },
    {
      fig: "in your plan",
      id: "codex",
      line: "Use your ChatGPT plan. Your words go to OpenAI.",
      name: "ChatGPT (Codex)",
    },
    {
      fig: "$5 to $20",
      figSmall: "a month, by use",
      id: "openrouter",
      line: "Recommended for low-cost memory. Ask Life needs a separate agent account. OpenRouter bills separately and sends your words only to providers running DeepSeek Flash with zero data retention.",
      name: "DeepSeek Flash",
    },
    {
      fig: "",
      id: "both",
      line: "Use DeepSeek via OpenRouter for memory and sign in to Claude for agents.",
      name: "Claude and DeepSeek",
    },
  ],
  automationActs: AUTOMATION_ACTS.map((id) => ({
    id,
    words: AUTOMATION_ACT_WORDS[id],
  })),
  farAnswers: ["Read 3 months", "Read the last year", "Read everything"],
  firstRunPages: FIRST_RUN_PAGES,
  languages: [
    { code: "en", name: "English" },
    { code: "fr", name: "French" },
    { code: "de", name: "German" },
    { code: "es", name: "Spanish" },
    { code: "th", name: "Thai" },
    { code: "it", name: "Italian" },
    { code: "pt", name: "Portuguese" },
    { name: "Other" },
  ],
  messaging: MESSAGING_WORDS,
  outsidePages: SETUP_PAGES,
  teachVoice: TEACH_VOICE_WORDS,
};

/** The permissions a Mac step opens (the access checks but free space, which is no permission). */
export const PERMISSION_STEPS = [
  "full_disk_access",
  "accessibility",
  "calendars",
  "contacts",
  "photos",
  "screen_recording",
  "microphone",
] as const;
export type PermissionStep = (typeof PERMISSION_STEPS)[number];

/** Opens setup's page, or a permission's pane through the permissions helper: always exactly one of the two. */
type MacStepPane =
  | { page: SetupPage; permission?: undefined }
  | { page?: undefined; permission: PermissionStep };

export type MacStep = MacStepPane & {
  caption: string;
  id: string;
  label: string;
  section: SettingSection;
};

const stepOf = (
  id: keyof typeof WORDS.steps,
  section: SettingSection,
  at: MacStepPane
): MacStep => ({ ...WORDS.steps[id], id, section, ...at });

/** The steps that are not one per messaging network, in the screen's order. */
export const FIXED_MAC_STEPS: readonly MacStep[] = [
  stepOf("ai", "ai", { page: "ai" }),
  stepOf("agents", "agents", { page: "agents" }),
  stepOf("transcription", "pendant", { page: "langs" }),
  stepOf("google", "sources", { page: "sources" }),
  stepOf("pair", "devicesAndPairing", { page: "pair" }),
  stepOf("reach", "devicesAndPairing", { page: "address" }),
  stepOf("computer_screen", "host", { page: "computer_screen" }),
  stepOf("power", "host", { page: "power" }),
  stepOf("unlock", "host", { page: "unlock" }),
  stepOf("backup", "host", { page: "backup" }),
  ...PERMISSION_STEPS.map((p) =>
    stepOf(`permission:${p}`, "host", { permission: p })
  ),
];

/** A messaging network's setup, by its name and label (`NETWORKS`, which core does not read). Pure. */
export const networkStepOf = (name: string, label: string): MacStep => ({
  caption: WORDS.network.caption,
  id: `network:${name}`,
  label: WORDS.network.label.replace("{network}", label),
  page: "messaging",
  section: "messaging",
});

/** What every step's row shares: its status words, its button and the line under it. */
export const MAC_STEP_WORDS = {
  button: WORDS.button,
  buttonCaption: WORDS.buttonCaption,
  statuses: WORDS.statuses satisfies Record<MacStepStatus, string>,
};

/** The Mac's notification when a step opens there (the Mac may be locked). Pure. */
export const macStepNotificationOf = (step: MacStep) => ({
  body: WORDS.notification.body.replace("{step}", step.label),
  title: WORDS.notification.title,
});
