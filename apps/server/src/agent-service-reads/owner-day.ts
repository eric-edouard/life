import type { Database } from "bun:sqlite";

import { z } from "zod";

import { DAY, HOUR } from "../core/clock";
import { parseJsonWith } from "../core/json";
import type { EventChannel } from "../events/event-channels";
import {
  EVENT_CHANNELS,
  OWNER_DAY_CHANNEL_NAME,
  ownerDayChannelOf,
} from "../events/event-channels";
import { wall, zoneNow } from "../memory/time/zone-store";
import {
  filtersOf,
  openAssignments,
  readAgentServiceStore,
  readCursor,
} from "./agent-service-read";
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

/** The stored `owner-day` cursor, read-only (never advances the day). */
export function readOwnerDayCursor(db: Database): OwnerDay | undefined {
  const kept = readCursor(db, OWNER_DAY_CURSOR);
  return kept === null
    ? undefined
    : parseJsonWith(kept, OwnerDay, OWNER_DAY_CURSOR);
}

/** Reads the stored `owner-day` cursor from the on-disk agent service store, or undefined if none exists. */
export function readOwnerDayFromStore(): OwnerDay | undefined {
  const result = readAgentServiceStore(
    (db) => readOwnerDayCursor(db),
    undefined
  );
  return result.state === "ok" ? result.value : undefined;
}

/** All event channels, including `owner_day` backed by `db` (or the on-disk store when omitted). */
export const eventChannelsOf = (db?: Database): EventChannel[] => [
  ...EVENT_CHANNELS,
  ownerDayChannelOf(() =>
    db ? readOwnerDayCursor(db) : readOwnerDayFromStore()
  ),
];

/** Whether an active agent currently holds an open assignment subscribed to `owner_day`. */
export function hasOwnerDaySubscriber(db: Database): boolean {
  return openAssignments(db).some((s) =>
    filtersOf(s).some(
      (f) => f.channels?.includes(OWNER_DAY_CHANNEL_NAME) === true
    )
  );
}

/** His day if he opened the app at `now`, his asks since the last opening counted; none on a night with no day before it. */
export function ownerDayAt(db: Database, now: Date) {
  const day = readOwnerDayCursor(db);
  const zone = zoneNow();
  const from = day?.seen ?? new Date(now.getTime() - DAY).toISOString();
  return [
    ...ownerAsksSince(db, from)
      .map((e) => e.at)
      .filter(
        (at) =>
          Date.parse(at) > Date.parse(from) && Date.parse(at) < now.getTime()
      ),
    now.toISOString(),
  ].reduce<OwnerDay | undefined>((d, at) => dayAfterSign(d, at, zone), day);
}
