import type { Database } from "bun:sqlite";

import { z } from "zod";

import { DAY, HOUR } from "../core/clock";
import { parseJsonWith } from "../core/json";
import { wall, zoneNow } from "../memory/time/zone-store";
import { readCursor } from "./agent-service-read";
import { ownerAsksSince } from "./thread-reads";

// The owner's day (docs/glossary.md): when his own day began, told from the only signs every phone gives, his openings
// of the app and his asks. Life's first message comes once in each.

/** The `cursor` row his openings keep it in (`speakFirstOnOpen`): instants only. */
export const OWNER_DAY_CURSOR = "owner-day";
/** A silence this long can be a short night's sleep. */
const REST = 3 * HOUR;
/** Before this hour where he is, an opening belongs to a night he has not ended. */
const NIGHT_ENDS = "04:00";

const OwnerDay = z.object({
  began: z.iso.datetime(),
  /** His newest sign counted. */
  seen: z.iso.datetime(),
});
type OwnerDay = z.infer<typeof OwnerDay>;

/**
 * His day once he gave a sign at `at`: a new one after a rest (`REST`) on a later date than the last began, so a quiet
 * afternoon never starts a second, or 24 hours after it began when he never rested. Never at night. None before his
 * first daytime sign.
 */
function dayAfterSign(
  day: OwnerDay | undefined,
  at: string,
  zone: string | undefined
): OwnerDay | undefined {
  const here = wall(at, zone);
  const since = (iso: string) => Date.parse(at) - Date.parse(iso);
  // shortcut: he who opens Life only between midnight and 4:00 hears nothing first, learn his hours if someone does.
  const isNew =
    here.hms >= NIGHT_ENDS &&
    (day === undefined ||
      since(day.began) >= DAY ||
      (since(day.seen) >= REST && here.day > wall(day.began, zone).day));
  return isNew ? { began: at, seen: at } : day && { ...day, seen: at };
}

/** His day as his signs before `now` tell it: when it began and his newest sign; none before his first. */
export function ownerDayBefore(db: Database, now: Date) {
  const kept = readCursor(db, OWNER_DAY_CURSOR);
  const day =
    kept === null ? undefined : parseJsonWith(kept, OwnerDay, OWNER_DAY_CURSOR);
  const zone = zoneNow();
  const from = day?.seen ?? new Date(now.getTime() - DAY).toISOString();
  return ownerAsksSince(db, from)
    .map((e) => e.at)
    .filter(
      (at) =>
        Date.parse(at) > Date.parse(from) && Date.parse(at) < now.getTime()
    )
    .reduce<OwnerDay | undefined>((d, at) => dayAfterSign(d, at, zone), day);
}

/** His day if he opened the app at `now`, his asks since the last opening counted; none on a night with no day before it. */
export const ownerDayAt = (db: Database, now: Date) =>
  dayAfterSign(ownerDayBefore(db, now), now.toISOString(), zoneNow());
