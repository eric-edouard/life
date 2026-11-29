import { removeRunKey } from "./launch-at-login";

// Velopack's hooks: its installer and updater run the app with `--veloapp-install`, `--veloapp-updated`,
// `--veloapp-obsolete` or `--veloapp-uninstall` first. The supervisor does only that hook's work and ends at once, before
// anything of Life starts.

/** The hook this start is, if it is one: `--veloapp-<hook>`. */
const velopackHookOf = (args: string[]) =>
  args[0]?.startsWith("--veloapp-") ? args[0] : undefined;

/**
 * Runs the hook and says whether this start was one: uninstalling takes Life out of the Run key, so nothing starts it
 * again; the others have nothing to do but let the installer's files land.
 */
export function runVelopackHook(
  args: string[],
  remove: () => void = removeRunKey
) {
  const hook = velopackHookOf(args);
  if (hook === "--veloapp-uninstall") {
    remove();
  }
  return hook !== undefined;
}
