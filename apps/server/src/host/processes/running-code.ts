import { codeAt } from "../../core/git";
import { settings } from "../../core/settings";

// The code and sources a kept process runs, and the wait for either to change.

/**
 * What a kept process runs: its code and the sources he turned on, read afresh. The archive, the gateway and the watcher end
 * when it changes, and the app starts them again: a network linked from his phone or the CLI is copied with no Restart.
 */
export const readRunning = (root: string) =>
  `${codeAt(root)}${settings().sources.join(",")}`;

const readSources = () => {
  try {
    return settings().sources.join(",");
  } catch {
    return undefined;
  }
};

/**
 * The gateway's own wait, from the code it started on: it converts the settings itself and serves the phone while they
 * can't be read, so its sources count only once they can.
 */
export async function untilNewCodeOrSources(code: string, root: string) {
  let sources = readSources();
  while (codeAt(root) === code) {
    const now = readSources();
    if (sources !== undefined && now !== undefined && now !== sources) {
      return;
    }
    sources ??= now;
    await Bun.sleep(30_000);
  }
}

/** Waits until `readRunning(root)` no longer gives `running` (new code, or his sources changed); its host starts it again. */
export async function untilNewCode(running: string, root: string) {
  while (readRunning(root) === running) {
    await Bun.sleep(30_000);
  }
}
