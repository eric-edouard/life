import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import { HOUR_PRICES, priceOn } from "@life/server/src/core/prices";
import type { TranscriptionSettings } from "@voice/db/schema";
import type { AdmissionPrice } from "../store/index";

// The model every send uses (Scribe v3 since 11 Nov 2026, docs/decisions.md).
export const SCRIBE_MODEL = "scribe_v3";

export const billableSeconds = (
  seconds: number,
  s: { keyterms: string[] },
  day = clock().toISOString().slice(0, 10)
) => {
  const base = priceOn(HOUR_PRICES, "scribe", day)?.usdPerHour ?? 0;
  const keyterms =
    s.keyterms.length > 0
      ? (priceOn(HOUR_PRICES, "scribe-keyterms", day)?.usdPerHour ?? 0)
      : 0;
  return base > 0 ? (seconds * (base + keyterms)) / base : seconds;
};

export const settingsHash = (s: TranscriptionSettings) =>
  sha256Hex(
    JSON.stringify([
      SCRIBE_MODEL,
      s.languageCode,
      s.numSpeakers,
      [...s.keyterms].sort(),
    ])
  );

export const priceAdmission: AdmissionPrice = (req) => ({
  billableSeconds: billableSeconds(req.preparedDurationSeconds, req.settings),
  settingsHash: settingsHash(req.settings),
});
