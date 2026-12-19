import { join } from "node:path";

import { iso, MIN, realTime } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";

// Background turns pause on a failing model provider (after Nod's `failureWindow`), per model: each run that ends on
// its provider's error (`isProviderFailure`, each runtime reads its own error shape) opens a window, doubling from
// `PAUSE_FIRST_MS` up to `PAUSE_MOST_MS`; a failure while a window is open changes nothing (runs that started before it
// all fail together); a run that ends well closes it. Any other failure (a request too large, a turn's own limits)
// leaves it as it is. The pause is the runtime's `paused`, which only the agent service's wake of a due turn reads, so a paused
// turn spends no try; his asks, starts and moves never read it. His own asks never open it (their failure is his to
// see); one that ends well closes it. Kept on disk (`PAUSE_FILE`), so a restart keeps it; it runs on real time
// (`realTime`), a frozen copy's too.

const PAUSE_FIRST_MS = 30_000;
const PAUSE_MOST_MS = 30 * MIN;

/** Every runtime's windows, by `<runtime>:<model>` (`turn.model`'s key), written whole on each change. */
const PAUSE_FILE = join(LIFE_STATE_DIR, "agent-service", "provider-pause.json");

/** HTTP statuses that say the provider can't answer now (auth, billing, rate, timeout, its own fault); a 400, 404, 413 or 422 is the request's. */
const isProviderStatus = (status: number) =>
  [401, 402, 403, 408, 429].includes(status) || status >= 500;

/** A failure with no status that still reads as the provider's: a connection lost, a limit, an overload. */
const PROVIDER_WORDS =
  /rate.?limit|too many requests|overloaded|quota|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|fetch failed|network|timed? ?out|terminated/i;

/** Whether a run failed on its provider: by `status` when it has one (a rate limit is a 429, never an overflow), else by `text`. */
export const isProviderFailure = (status: number | undefined, text = "") =>
  status === undefined ? PROVIDER_WORDS.test(text) : isProviderStatus(status);

/** How a run ended, as the pause reads it. */
export type RunVerdict = "ok" | "provider" | "other";

interface Window {
  failures: number;
  until: number;
}

/** `runtime`'s pause, its windows by model in `file`. */
export function providerPause(runtime: string, file = PAUSE_FILE) {
  const keyOf = (model: string | null) => `${runtime}:${model ?? "default"}`;
  const read = () => readJson<Record<string, Window>>(file) ?? {};
  return {
    /** Why `model`'s background turns wait now; none when they may run. */
    block: (model: string | null) => {
      const until = read()[keyOf(model)]?.until ?? 0;
      return realTime() < until
        ? `the model provider is failing: background turns wait until ${iso(until)}`
        : undefined;
    },
    /** A run on `model` ended: well, on its provider's error, or otherwise. */
    heard(model: string | null, verdict: RunVerdict) {
      const all = read();
      const key = keyOf(model);
      const w = all[key];
      if (verdict === "other" || (verdict === "ok" && !w)) {
        return;
      }
      if (verdict === "ok") {
        delete all[key];
      } else if (w && realTime() < w.until) {
        return;
      } else {
        const failures = (w?.failures ?? 0) + 1;
        all[key] = {
          failures,
          until:
            realTime() +
            Math.min(PAUSE_MOST_MS, PAUSE_FIRST_MS * 2 ** (failures - 1)),
        };
      }
      writeJson(file, all);
    },
  };
}
