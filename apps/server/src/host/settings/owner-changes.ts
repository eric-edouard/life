import { join } from "node:path";
import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { LIFE_STATE_DIR } from "../../core/paths";
import { OwnerChange } from "../../records/owner-change";

// The owner changes (`owner-changes.jsonl` in the state folder): each change to his settings, his directory, his chat
// marks, his design basics, his paired apps or the repos his agents may post to, and each chat act of his, with the words or tap of his
// that allowed it, one line per change, never rewritten. Written only inside their one writer each (`changeSetting`,
// `changeDirectoryEntry`, `designCatalogAt().change`, `changeChatMarks`, `actInChatByHisWord`, `revokePairedApp`, `changeAgentPostRepos`, backup and bridge setup, and connector origin adoption; his
// phone's settings, which his phone applies, at the main session's door); read by the action log. None of them keeps
// any other record of the words.

export const OWNER_CHANGES = join(LIFE_STATE_DIR, "owner-changes.jsonl");

/** Appends one change, stamped now. */
export const recordOwnerChange = (
  c: Omit<OwnerChange, "at" | "schemaVersion">,
  state = LIFE_STATE_DIR
) =>
  appendJsonl(join(state, "owner-changes.jsonl"), OwnerChange, [
    { ...c, at: clock().toISOString(), schemaVersion: 1 },
  ]);
