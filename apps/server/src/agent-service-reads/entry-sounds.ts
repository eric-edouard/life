import type { Database } from "bun:sqlite";

import { z } from "zod";

import { NotificationSound } from "../core/notification-sound";
import { readCursor } from "./agent-service-read";

/** What the notifications of the newest answers given a sound of their own play, by thread entry: `[entry, sound]`, oldest first. */
export const ENTRY_SOUNDS_CURSOR = "thread-entry-sounds";
const EntrySounds = z.array(z.tuple([z.int(), NotificationSound]));

export function readEntrySounds(
  db: Database
): ReadonlyMap<number, NotificationSound> {
  const raw = readCursor(db, ENTRY_SOUNDS_CURSOR);
  return new Map(raw === null ? [] : EntrySounds.parse(JSON.parse(raw)));
}
