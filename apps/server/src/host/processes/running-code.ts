import { codeAt } from "../../core/git";
import { settings } from "../../core/settings";

// The code and sources a kept process runs, and the wait for either to change.

/**
 * What a kept process runs: its code and the sources he turned on, read afresh. The archive, the gateway and the watcher end
 * when it changes, and the app starts them again: a network linked from his phone or the CLI is copied with no Restart.
 */
export const readRunning = (root: string) =>
  `${codeAt(root)}${settings().sources.join(",")}`;

/** Waits until `readRunning(root)` no longer gives `running` (new code, or his sources changed); its host starts it again. */
export async function untilNewCode(running: string, root: string) {
  while (readRunning(root) === running) {
    // biome-ignore lint/performance/noAwaitInLoops: waits for new code
    await Bun.sleep(30_000);
  }
}
