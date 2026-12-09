import WORDS from "./mac-step-words.json";
import type { SettingSection } from "./setting-sections";

// A Mac step: a sign-in, key or permission only his Mac can take, opened from his phone's Settings (`openMacStep`,
// `host/mac-steps.ts`); not an access card, which is a decision for a permission. The closed list: each step has a pane
// to open, setup's page (Life.app's setup window, or Windows' setup page) or a permission's (the permissions helper).
// Its words are Gemini's (`mac-step-words.json`). No phone field ever takes a key or a sign-in: it is a Mac step.

/** A step's status as the screen shows it: `waiting` once opened on his Mac, until its status changes. */
export const MAC_STEP_STATUSES = [
  "done",
  "needed",
  "waiting",
  "broken",
] as const;
export type MacStepStatus = (typeof MAC_STEP_STATUSES)[number];

/** Setup's pages a step opens (Swift's `SetupStep`, Windows' `setup-steps.js`), by their ids. */
export const SETUP_PAGES = [
  "address",
  "ai",
  "backup",
  "langs",
  "messaging",
  "phone",
  "sources",
] as const;
export type SetupPage = (typeof SETUP_PAGES)[number];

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
  stepOf("elevenlabs", "pendant", { page: "langs" }),
  stepOf("google", "sources", { page: "sources" }),
  stepOf("pair", "devicesAndPairing", { page: "phone" }),
  stepOf("reach", "devicesAndPairing", { page: "address" }),
  stepOf("backup", "mac", { page: "backup" }),
  ...PERMISSION_STEPS.map((p) =>
    stepOf(`permission:${p}`, "mac", { permission: p })
  ),
];

/** A messaging network's sign-in, by its name and label (`NETWORKS`, which core does not read). Pure. */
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
