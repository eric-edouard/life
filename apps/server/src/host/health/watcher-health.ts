import { join } from "node:path";

import { clock, MIN } from "../../core/clock";
import { readJson } from "../../core/files";
import { WATCH } from "../../voice-server/voice-store";

// The watcher's health record (derived/watch/health.json): written by the watcher after every poll (each minute without a voice source), read by
// `bun life status`, `bun life watch status`, and the status reads.

/** No poll, or no good one, for this long: the watcher is not polling. */
export const WATCHER_SILENT_MS = 15 * MIN;
export const WATCHER_HEALTH = join(WATCH, "health.json");

export interface WatcherHealth {
  consecutiveErrors: number;
  cursor: string;
  lagSec: number;
  lastError: string | null;
  lastOkAt: string | null;
  lastPollAt: string;
}

export const readWatcherHealth = () =>
  readJson<WatcherHealth>(WATCHER_HEALTH) ?? null;

/** The watcher is polling: a good poll in the last 15 minutes. */
export const isWatcherPolling = (h: WatcherHealth, now = clock().getTime()) =>
  h.lastOkAt !== null && now - Date.parse(h.lastOkAt) < WATCHER_SILENT_MS;
