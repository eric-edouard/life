import type { AutomationAct } from "../../core/imessage-automation";
import { AUTOMATION_ACTS } from "../../core/imessage-automation";
import WORDS from "./mac-step-words.json";
import type { SettingSection } from "./setting-sections";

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
  "langs",
  "messaging",
  "pair",
  "sources",
] as const;
export type SetupPage = (typeof SETUP_PAGES)[number];

/** Setup's pages in the order he meets them (Life.app's `SetupStep`, a view per page; Windows' page draws those it has). */
const SETUP_ORDER = [
  "computer",
  "you",
  "ai",
  "langs",
  "sources",
  "messaging",
  "far",
  "backup",
  "pair",
  "address",
  // Only opened from outside (a Mac step, the menu): his agents' accounts on the embedded T3, once agents are on.
  "agents",
] as const satisfies readonly string[];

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
 * words, the web address's suffix, and the acts iMessage automation's test proves. */
export const SETUP_CATALOG = {
  addressSuffix: ".hostedbyme.app",
  aiPicks: [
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
      line: "Your memory on DeepSeek via OpenRouter, with Claude signed in too. Configure agents in Agent accounts.",
      name: "Claude and DeepSeek",
    },
    {
      fig: "in your plan",
      id: "codex",
      line: "Your words go to OpenAI. Uses your ChatGPT plan for memory and voice; configure agents in Agent accounts.",
      name: "Codex",
    },
  ],
  automationActs: AUTOMATION_ACTS.map((id) => ({
    id,
    words: AUTOMATION_ACT_WORDS[id],
  })),
  farAnswers: ["Read 3 months", "Read the last year", "Read everything"],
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
  outsidePages: SETUP_PAGES,
  pages: SETUP_ORDER,
};

/** The permissions a Mac step opens (the access checks but free space, which is no permission). */
export const PERMISSION_STEPS = [
  "full_disk_access",
  "accessibility",
  "calendars",
  "contacts",
  "photos",
] as const;
export type PermissionStep = (typeof PERMISSION_STEPS)[number];

export interface MacStep {
  caption: string;
  id: string;
  label: string;
  /** Setup's page it opens; none for a permission, whose pane the permissions helper opens. */
  page?: SetupPage;
  permission?: PermissionStep;
  section: SettingSection;
}

const stepOf = (
  id: keyof typeof WORDS.steps,
  section: SettingSection,
  at: { page: SetupPage } | { permission: PermissionStep }
): MacStep => ({ ...WORDS.steps[id], id, section, ...at });

/** The steps that are not one per messaging network, in the screen's order. */
export const FIXED_MAC_STEPS: readonly MacStep[] = [
  stepOf("ai", "ai", { page: "ai" }),
  stepOf("agents", "agents", { page: "agents" }),
  stepOf("transcription", "pendant", { page: "langs" }),
  stepOf("google", "sources", { page: "sources" }),
  stepOf("pair", "devicesAndPairing", { page: "pair" }),
  stepOf("reach", "devicesAndPairing", { page: "address" }),
  stepOf("backup", "mac", { page: "backup" }),
  ...PERMISSION_STEPS.map((p) =>
    stepOf(`permission:${p}`, "mac", { permission: p })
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
