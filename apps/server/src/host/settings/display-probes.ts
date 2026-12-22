import { clock } from "../../core/clock";

/** Display-only live probes cached briefly per scope and settings generation; writes invalidate immediately. */
const DISPLAY_PROBE_TTL_MS = 15_000;
const DISPLAY_PROBE_MAX_ENTRIES = 64;
let settingsProbeGeneration = 0;
/** Which settings a probe was read under: a write moves it on. */
export const settingsProbeGenerationNow = () => settingsProbeGeneration;
const displayProbeClearers: (() => void)[] = [];

export const makeDisplayProbeCache = <T>() => {
  const entries = new Map<string, { at: number; value: T }>();
  displayProbeClearers.push(() => {
    entries.clear();
  });
  return (key: string, load: () => Promise<T>): Promise<T> => {
    const now = clock().getTime();
    const hit = entries.get(key);
    if (hit !== undefined && now - hit.at < DISPLAY_PROBE_TTL_MS) {
      return Promise.resolve(hit.value);
    }
    return load().then((value) => {
      if (entries.size >= DISPLAY_PROBE_MAX_ENTRIES) {
        entries.clear();
      }
      entries.set(key, { at: clock().getTime(), value });
      return value;
    });
  };
};

export const clearDisplayProbes = () => {
  settingsProbeGeneration += 1;
  for (const clear of displayProbeClearers) {
    clear();
  }
};
