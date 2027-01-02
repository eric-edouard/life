import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { WINDOWS_POWER } from "../platform/power-windows";
import { removeRunKey } from "./launch-at-login";

// Velopack's hooks: its installer and updater run the app with `--veloapp-install`, `--veloapp-updated`,
// `--veloapp-obsolete` or `--veloapp-uninstall` first. The supervisor does only that hook's work and ends at once, before
// anything of Life starts.

/** The hook this start is, if it is one: `--veloapp-<hook>`. */
const velopackHookOf = (args: string[]) =>
  args[0]?.startsWith("--veloapp-") === true ? args[0] : undefined;

/**
 * Runs the hook and says whether this start was one: uninstalling takes Life out of the Run key, so nothing starts it
 * again, and puts his power plan back as it was before never sleep; the others have nothing to do but let the
 * installer's files land.
 */
export async function runVelopackHook(
  args: string[],
  remove: () => void | Promise<void> = removeLife
) {
  const hook = velopackHookOf(args);
  if (hook === "--veloapp-uninstall") {
    await remove();
  }
  return hook !== undefined;
}

async function removeLife() {
  try {
    removeRunKey();
  } finally {
    // His plan back even if the run key failed to go; a failed restore is logged, never stops the uninstall.
    await WINDOWS_POWER.revoke().catch((error: unknown) => {
      log("windows.never-sleep.restore-failed", { error: errorOf(error) });
    });
  }
}
