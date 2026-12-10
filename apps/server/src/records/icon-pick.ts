import { z } from "zod";
import { LifeIconKey } from "../wire/life-icons";
import { isoDateTime, MadeBy } from "./fields";

/** One line of memory/icon-picks.jsonl: Life's pick for one text (a matter's or an ask's, `memory/matters/icon-picks.ts`), icon
 * null when none fits; `line`, a your move card's step as a short to-do (lines before 9 Dec 2026 have none). */
export const IconPick = z
  .object({
    at: isoDateTime,
    icon: LifeIconKey.nullable(),
    inputs: z.string(),
    line: z.string().min(1).optional(),
    madeBy: MadeBy,
    schemaVersion: z.literal(1),
  })
  .strict();

export type IconPick = z.infer<typeof IconPick>;
