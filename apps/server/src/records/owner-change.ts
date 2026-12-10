import { z } from "zod";

// One line of the owner changes (`host/settings/owner-changes.ts`): what changed, and the words or tap that allowed it.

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
