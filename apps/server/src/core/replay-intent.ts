import { z } from "zod";

/** One write an agent called in a replayed copy: who (its agent claim; none for his own app), which tool, its arguments, when on the replay's clock. */
export const Intent = z
  .object({
    agent: z.string().optional(),
    args: z.unknown(),
    at: z.iso.datetime(),
    tool: z.string(),
  })
  .strict();
export type Intent = z.infer<typeof Intent>;
