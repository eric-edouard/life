import { z } from "zod";

/** Only the window T3 confirms is blocking work. No allowance calculations or account details. */
export const UsageWindow = z.object({
  kind: z.enum(["session", "weekly", "monthly", "other"]),
  resetsAt: z.iso.datetime({ offset: true }),
  windowDurationMins: z.number().int().positive().optional(),
});
export type UsageWindow = z.infer<typeof UsageWindow>;
