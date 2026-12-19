import { z } from "zod";

import { isoDateTime, MadeBy } from "./fields";

/**
 * memory/imported.jsonl: whether a conversation of his claude.ai or ChatGPT export is about his life (people, plans,
 * decisions, himself) or only work with the assistant, as the fast model judged it from his pruned messages
 * (`memory/intake/imports.ts`). Model-owned and append-only, the latest line per conversation wins; only kept ones are read
 * (`sources/assistants/assistants.ts`).
 */
export const Imported = z
  .object({
    at: isoDateTime,
    conversation: z.string().min(1),
    /** A hash of the conversation's latest version as the model reads it (its title and the start of his kept messages), before twins in other conversations are dropped; lines from before have none. */
    hash: z.string().optional(),
    keep: z.boolean(),
    madeBy: MadeBy,
    schemaVersion: z.literal(1),
    why: z.string().min(1).max(300),
  })
  .strict();

export type Imported = z.infer<typeof Imported>;
