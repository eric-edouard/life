import { z } from "zod";

// Pure reporting consent schemas shared by core/settings-schema.ts and core/developer-reporting.ts
// without pulling settings-schema's closure into voice's shared core surface.

// Only a stored ID and start enable reporting. A missing value and an explicit false are both off.
export const Consent = z.tuple([z.uuidv4(), z.int().nonnegative()]);
export const Reporting = z
  .object({
    analytics: z.union([Consent, z.literal(false)]).optional(),
    diagnostics: z.union([Consent, z.literal(false)]).optional(),
    setup: z.union([Consent, z.literal(false)]).optional(),
  })
  .strict();

// Paired clients need the period boundary, never the reporting ID.
export const reportingPeriodsOf = (
  value: z.infer<typeof Reporting> | undefined
) => ({
  analyticsSince: Array.isArray(value?.analytics) ? value.analytics[1] : null,
  diagnosticsSince: Array.isArray(value?.diagnostics)
    ? value.diagnostics[1]
    : null,
});
