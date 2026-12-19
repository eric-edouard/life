import { z } from "zod";

import { ContentHash, MadeBy } from "./fields";

/**
 * memory/files.jsonl: what Life read off one file a message carried (`SourceFile.ref`), append-only; the latest line for
 * a ref wins. `what` is the model's one sentence; `text` the words on the file (by code: a PDF's text layer, a
 * document; no `madeBy`). `hash`: 16 hex of SHA-256 over its bytes, so a copy met elsewhere is read once.
 */
export const FileEntry = z
  .object({
    description: z.string().optional(),
    durationMs: z.number().nonnegative().optional(),
    hash: ContentHash,
    madeBy: MadeBy.optional(),
    ref: z.string(),
    schemaVersion: z.literal(1),
    text: z.string().optional(),
  })
  .strict();

export type FileEntry = z.infer<typeof FileEntry>;
