/** A slow line's upload, in bytes a second (2 Mbit/s): slower than this, a file that arrives late reads `may have gone`. */
const SLOW_UPLINK = 250_000;

/** How long a file of `size` bytes is waited for: `ms`, what any file gets, then its upload on a slow line. A send's waits and its `limitMs` both read it, so they agree. */
export const fileWaitMs = (ms: number, size: number) =>
  ms + Math.ceil((size / SLOW_UPLINK) * 1000);
