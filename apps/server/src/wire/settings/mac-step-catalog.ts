import type { AutomationAct } from "../../core/imessage-automation-acts";
import { AUTOMATION_ACTS } from "../../core/imessage-automation-acts";
import WORDS from "./mac-step-words.json";
import { MESSAGING_WORDS } from "./messaging-words";
import type { SettingSection } from "./setting-sections";
import { TEACH_VOICE_WORDS } from "./teach-voice-words";

// A Mac step: a sign-in, key or permission only his Mac can take, opened from his phone's Settings (`openMacSetupStep`,
// `host/setup/mac-steps.ts`); not an access card, which is a request for a permission. The closed list: each step has a pane
// to open, setup's page (Life.app's setup window, or Windows' setup page) or a permission's (the permissions helper).
// Its words are Gemini's (`mac-step-words.json`). Messaging sign-in runs on the phone once the bridge is installed and has its keys.

/** A step's status as the screen shows it: `waiting` once opened on his Mac, until its status changes; `unknown` when its check could not answer. */
export const MAC_STEP_STATUSES = [
  "done",
  "needed",
  "waiting",
  "broken",
  "unknown",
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
  "move",
  "pair",
  "permissions",
  "power",
  "sources",
  "unlock",
  "voice",
] as const;
export type SetupPage = (typeof SETUP_PAGES)[number];

/** Setup's first-run pages in the order he meets them (Life.app's `SetupStep`; Windows' page draws those it has).
 * Explicit visits use outsidePages independently. History follows connections and has no direct URL. */
const FIRST_RUN_PAGES = [
  "computer",
  "permissions",
  "ai",
  "computer_screen",
  "sources",
  "messaging",
  "far",
  "backup",
  "pair",
  "unlock",
] as const;

/** Every setup page id exactly once, including visits outside first run. */
export const ALL_SETUP_PAGES = [
  ...FIRST_RUN_PAGES,
  "langs",
  "move",
  "address",
  "power",
  "agents",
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

/** Stage titles for moving Life between computers, once for the server's progress events, Life.app and Windows' setup page. */
export const MOVE_STAGES = {
  arrive: [
    "Unlocking your backup",
    "Restoring memory and archive",
    "Restoring voice recordings",
    "Finishing up on this computer",
  ],
  leave: [
    "Stopping background services",
    "Saving memory and archive",
    "Saving voice recordings",
    "Parking this computer",
  ],
} as const;

/** The one setup catalog, read by Life.app (in `life app`'s answer) and Windows' setup page (`setup-catalog.js`): the
 * pages in order and those a Mac step opens, the languages offered (with the code a computer reports for each), the
 * three answers of "How far back" by the range's place, the AI's picks (`init --engine`'s names) with their
 * words, the web address's suffix, the acts iMessage automation's test proves, and the messaging, voice and move words. */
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
      fig: "pay as you go",
      id: "openrouter",
      line: "Runs everything, no plan needed. What you send isn’t normally stored. Some models are marked “May keep a copy”.",
      name: "OpenRouter",
    },
    {
      fig: "",
      id: "both",
      line: "Use OpenRouter for memory and sign in to Claude for agents.",
      name: "Claude and OpenRouter",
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
  moveStages: MOVE_STAGES,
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
  "reminders",
  "screen_recording",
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
  stepOf("unlock", "host", { page: "unlock" }),
  stepOf("power", "host", { page: "power" }),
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
