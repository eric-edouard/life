// The setup steps (`docs/glossary.md`): what a person sets up once for Life to work whole, in the order they are offered.
// Settings' "Finish your setup" and the phone's setup read the one list `host/status/setup-steps.ts` makes of them. A Mac
// step is a pane on the computer; a setup step may be done there, on the phone or by Life. Pure, imports nothing.

/** `waiting`: opened at the computer, where a person must act. `broken`: a fact shows it worked before. `unknown`: Life couldn't tell. */
export type SetupStepState =
  | "broken"
  | "done"
  | "needed"
  | "skipped"
  | "unknown"
  | "waiting"
  | "working";

interface SetupStepDefinition {
  /** Who can finish it. */
  by: "computer" | "phone";
  /** What the person gets. */
  gain: string;
  id: string;
  /** False: Life does nothing without it. */
  isSkippable: boolean;
  label: string;
  /** The Mac step that opens it at the computer (`openMacSetupStep`). */
  macStep?: string;
}

const stepOf = <Id extends string>(
  id: Id,
  by: SetupStepDefinition["by"],
  label: string,
  gain: string,
  more: { isSkippable?: false; macStep?: string } = {}
) => ({ by, gain, id, isSkippable: true, label, ...more });

export const SETUP_STEPS = [
  stepOf(
    "full_disk_access",
    "computer",
    "Full Disk Access",
    "Life reads your messages, notes and mail",
    { macStep: "permission:full_disk_access" }
  ),
  stepOf("ai", "computer", "Memory AI", "Life builds your memory", {
    isSkippable: false,
    macStep: "ai",
  }),
  stepOf(
    "power",
    "computer",
    "Never sleep",
    "Life works at night, even with the lid closed",
    { macStep: "power" }
  ),
  stepOf(
    "unlock",
    "computer",
    "Unlock with your face",
    "Your iPhone unlocks your computer from anywhere",
    { macStep: "unlock" }
  ),
  stepOf(
    "reach",
    "computer",
    "Use Life away from home",
    "Your phone and your other apps reach Life from anywhere",
    { macStep: "reach" }
  ),
  stepOf(
    "backup",
    "computer",
    "Backup",
    "An encrypted copy of your memory, if your computer breaks",
    { macStep: "backup" }
  ),
  stepOf(
    "how_far_back",
    "phone",
    "How far back",
    "Life knows your past, not only from today"
  ),
  stepOf(
    "agents",
    "computer",
    "AI for your agents",
    "Life answers you and works for you",
    { macStep: "agents" }
  ),
  stepOf(
    "health",
    "phone",
    "Apple Health",
    "Life knows how you sleep and move"
  ),
  stepOf(
    "notifications",
    "phone",
    "Notifications",
    "Life tells you when something matters"
  ),
  stepOf(
    "google",
    "computer",
    "Google",
    "Life knows your mail and your calendar",
    { macStep: "google" }
  ),
  stepOf("location", "phone", "Location", "Life remembers where you were"),
  stepOf("pendant", "phone", "Pendant", "Life remembers what you say"),
  stepOf(
    "transcription",
    "computer",
    "Speech into words",
    "What your pendant hears becomes text",
    { macStep: "transcription" }
  ),
  stepOf(
    "owner_voice",
    "phone",
    "Your voice",
    "Life knows when it’s you talking"
  ),
  stepOf(
    "messaging",
    "computer",
    "Messaging apps",
    "Life reads your chats and drafts your replies"
  ),
  stepOf(
    "computer_screen",
    "computer",
    "Your computer’s screen",
    "See and use your computer from your phone",
    { macStep: "computer_screen" }
  ),
  stepOf(
    "interview",
    "phone",
    "Tell Life what’s going on",
    "Life knows your goals and who matters to you"
  ),
] as const satisfies readonly SetupStepDefinition[];

export type SetupStepId = (typeof SETUP_STEPS)[number]["id"];
