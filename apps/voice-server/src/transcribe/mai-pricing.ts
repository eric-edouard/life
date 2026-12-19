import { sha256Hex } from "@life/server/src/core/hash";
import type { TranscriptionSettings } from "@voice/db/schema";

import type { AdmissionPrice } from "../store/index";

export const MAI_MODEL = "microsoft/mai-transcribe-2.5";

export const settingsHash = (s: TranscriptionSettings) =>
  sha256Hex(
    JSON.stringify([
      MAI_MODEL,
      s.languageCode,
      s.numSpeakers,
      [...s.keyterms].sort(),
    ])
  );

export const priceAdmission: AdmissionPrice = (req) => ({
  billableSeconds: req.preparedDurationSeconds,
  settingsHash: settingsHash(req.settings),
});
