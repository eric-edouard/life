import { z } from "zod";

// Pure reporting consent schemas shared by core/settings-schema.ts and core/developer-reporting.ts
// without pulling settings-schema's closure into voice's shared core surface.

// The start stays local so delayed phone uploads cannot cross consent periods. On unless `false` (his Off): Life
// writes the random ID and start where none is stored at its start (`mintReportingConsents`).
export const Consent = z.tuple([z.uuidv4(), z.int().nonnegative()]);
export const Reporting = z
  .object({
    analytics: z.union([Consent, z.literal(false)]).optional(),
    diagnostics: z.union([Consent, z.literal(false)]).optional(),
    // Setup's progress (`host/setup/setup-reporting.ts`): on until he says no (`false`); its ID is drawn at its first event.
    setup: z.union([Consent, z.literal(false)]).optional(),
  })
  .strict();
