import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { appendJsonl, parseLenientJsonlLines } from "../../core/jsonl";
import { LIFE_STATE_DIR } from "../../core/paths";
import { OwnerChange } from "../../records/owner-change";

// The owner changes (`owner-changes.jsonl` in the state folder): each change to his settings, his directory, his chat
// marks, his design basics or his paired apps, and each chat act of his, with the words or tap of his
// that allowed it, one line per change, never rewritten. Written only inside their one writer each (`changeSetting`,
// `changeDirectoryEntry`, `designCatalogAt().change`, `changeLocalChatState`, `recordFilterReadings`, `actInChatByHisWord`, `revokePairedApp`, backup and bridge setup, and connector origin adoption; his
// phone's settings, which his phone applies, at the main session's door); read by the action log, yesterday's levels (`readLastSettingChange`) and, once, by the daily limit's conversion (`readSettingWords`). None of them keeps
// any other record of the words.

export const OWNER_CHANGES = join(LIFE_STATE_DIR, "owner-changes.jsonl");

const saidDoors: readonly (string | undefined)[] = [
  "agent",
  "spoken",
  "terminal",
  "typed",
];

/** The latest change to setting `key`; none when it never changed. */
export const readLastSettingChange = (key: string, state = LIFE_STATE_DIR) => {
  const file = join(state, "owner-changes.jsonl");
  return parseLenientJsonlLines(
    existsSync(file) ? readFileSync(file, "utf-8").split("\n") : [],
    OwnerChange
  ).findLast((c) => c.act === "setting" && c.ref === key);
};

/** His own words that set setting `key` to the `value` it has now; none when he tapped it, or when the latest change is another. */
export const readSettingWords = (
  key: string,
  value: number,
  state = LIFE_STATE_DIR
) => {
  const last = readLastSettingChange(key, state);
  return last !== undefined &&
    saidDoors.includes(last.from) &&
    last.what.startsWith(`${key} set to ${value} `)
    ? last.allowedBy
    : undefined;
};

/** Appends one change, stamped now. */
export const recordOwnerChange = (
  c: Omit<OwnerChange, "at" | "schemaVersion">,
  state = LIFE_STATE_DIR
) =>
  appendJsonl(join(state, "owner-changes.jsonl"), OwnerChange, [
    { ...c, at: clock().toISOString(), schemaVersion: 1 },
  ]);
