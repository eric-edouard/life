// Place names, from the phone's location history: each fix may carry Apple's name for where it was
// taken (`placeName`, reverse-geocoded on the phone). A conversation's place, and a stay's, is the
// name of its most accurate named fix. Never from upload time.

import { distanceM } from "@life/server/src/core/distance";
import type { Db } from "@voice/db";

import { namedFixes } from "../store/index";

// ---- Geometry ---------------------------------------------------------------

interface Point {
  accuracyM: number;
  latitude: number;
  longitude: number;
}
export interface Circle {
  latitude: number;
  longitude: number;
  radiusM: number;
}

// Within the radius, and accurate enough to say so.
export const insidePlace = (fix: Point, place: Circle) =>
  fix.accuracyM <= Math.max(place.radiusM, 100) &&
  distanceM(fix, place) <= place.radiusM;

// ---- Names ------------------------------------------------------------------

// A fix this far outside a range still says where it was (one is taken every 5 minutes).
export const SLACK_MS = 5 * 60_000;

// The name of the most accurate named fix around [from, to], or null.
export function placeName(db: Db, from: number, to: number) {
  const fixes = namedFixes(db, from - SLACK_MS, to + SLACK_MS);
  return (
    fixes.reduce<(typeof fixes)[number] | null>(
      (best, f) => (best && best.accuracyM <= f.accuracyM ? best : f),
      null
    )?.name ?? null
  );
}
