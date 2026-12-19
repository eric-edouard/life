import { z } from "zod";

import { isoDateTime } from "./fields";

// The eval's scores (docs/SCHEMA.md).

/** memory/scores.jsonl: one line per scored run (`bun scripts/evals/fact-eval.ts --fact-check-answers`), its counts (docs/SCHEMA.md). */
export const EvalScore = z
  .object({
    answered: z.int().min(0),
    at: isoDateTime,
    // Kept both (stated and contradicted), counted apart since 28 Oct 2026; older lines counted it in contradicted or restated.
    both: z.int().min(0).default(0),
    contradicted: z.int().min(0),
    gone: z.int().min(0),
    held: z.int().min(0),
    missed: z.int().min(0),
    outdated: z.int().min(0).default(0),
    restated: z.int().min(0),
    run: z.string(),
    schemaVersion: z.literal(1),
    trues: z.int().min(0),
    ungraded: z.int().min(0),
  })
  .strict();
