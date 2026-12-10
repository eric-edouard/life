import { clock } from "@life/server/src/core/clock";
import { HOUR_PRICES, priceOn } from "@life/server/src/core/prices";

// Seconds at Scribe's base rate that this audio will cost on `day`, add-ons included (prices: Life's `core/prices.ts`).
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
