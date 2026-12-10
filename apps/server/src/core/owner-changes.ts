import { join } from "node:path";
import { z } from "zod";
import { clock } from "./clock";
import { appendJsonl, readAppended } from "./files";
import { LIFE_STATE_DIR } from "./paths";

// The owner changes (`owner-changes.jsonl` in the state folder): each change to his settings, his directory, his chat
// marks, his design basics, his paired apps or the repos his agents may post to, and each chat act of his, with the words or tap of his
// that allowed it, one line per change, never rewritten. Written only inside their one writer each (`changeSetting`,
// `changeDirectoryEntry`, `designCatalogAt().change`, `changeChatMarks`, `actInChatByHisWord`, `revokePairedApp`, `changeAgentPostRepos`, backup and bridge setup, and connector origin adoption; his
// phone's settings, which his phone applies, at the main session's door); read by the action log. None of them keeps
// any other record of the words.

/**
 * Which door a setting's change came through: his tap on the screen, his words typed or spoken to Life, the terminal,
 * setup, or his answer to a card. Lines before 9 Dec 2026 have none.
 */
export const OwnerChangeFrom = z.enum([
  "card",
  "setup",
  "spoken",
  "tap",
  "terminal",
  "typed",
]);
export type OwnerChangeFrom = z.infer<typeof OwnerChangeFrom>;

export const OWNER_CHANGES = join(LIFE_STATE_DIR, "owner-changes.jsonl");

export const OwnerChange = z
  .object({
    act: z.enum([
      "setting",
      "design",
      "directory",
      "chat-marks",
      "chat-act",
      "paired-app",
      "agent-post-repos",
    ]),
    allowedBy: z.string().min(1),
    at: z.iso.datetime({ offset: true }),
    from: OwnerChangeFrom.optional(),
    /**
     * What it changed: a setting's key, the file of truth/ a directory change wrote, the chat marks' scopes, an app's
     * client id, or `desk.agentPostRepos`.
     */
    ref: z.string().min(1),
    schemaVersion: z.literal(1),
    what: z.string().min(1),
  })
  .strict();
export type OwnerChange = z.infer<typeof OwnerChange>;

/** Appends one change, stamped now. */
export const recordOwnerChange = (
  c: Omit<OwnerChange, "at" | "schemaVersion">,
  state = LIFE_STATE_DIR
) =>
  appendJsonl(join(state, "owner-changes.jsonl"), OwnerChange, [
    { ...c, at: clock().toISOString(), schemaVersion: 1 },
  ]);

/** Every change, oldest first. */
export const readOwnerChanges = () =>
  readAppended(
    OWNER_CHANGES,
    OwnerChange,
    (last?: OwnerChange[]) => [...(last ?? [])],
    (all, c) => {
      all.push(c);
    }
  );
