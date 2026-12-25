// Pure iMessage automation act identifiers shared by wire/ and sources/ without pulling core-io.

/** What the live test proves, one by one: an act missing here never runs `imessage-cli`. */
export const AUTOMATION_ACTS = [
  "reaction",
  "reply",
  "edit",
  "unsend",
  "read",
  "typing",
] as const;
export type AutomationAct = (typeof AUTOMATION_ACTS)[number];
