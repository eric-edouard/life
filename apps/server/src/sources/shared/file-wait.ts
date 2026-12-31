import { join } from "node:path";

import { HOME } from "../../core/platform";

/**
 * Where a file is written for Messages or Mail to read: a folder of the user's own that the app can open (a sandboxed
 * app can't read Life's state folder). A fresh folder for each send, removed after it. ponytail: ~/Pictures, a folder
 * macOS asks nothing for; if one ever refuses it, the send reads `not sent` and this is the knob.
 */
export const APP_FILES_FOLDER = join(HOME, "Pictures", "Life sends");

/** A slow line's upload, in bytes a second (2 Mbit/s): slower than this, a file that arrives late reads `may have gone`. */
const SLOW_UPLINK = 250_000;

/** How long a file of `size` bytes is waited for: `ms`, what any file gets, then its upload on a slow line. A send's waits and its `limitMs` both read it, so they agree. */
export const fileWaitMs = (ms: number, size: number) =>
  ms + Math.ceil((size / SLOW_UPLINK) * 1000);
