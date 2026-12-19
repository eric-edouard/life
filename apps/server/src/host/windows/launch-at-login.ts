// Life at login on Windows: one value under his own Run key, written every time the supervisor starts while his
// `openAtLogin` setting is on (an update moves the exe), removed when it is off and by Velopack's uninstall hook
// (`velopack.ts`). The path is the installed `life.exe`.

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const VALUE = "Life";

/** `reg` with `args`: the one way Life edits the registry, quietly and without a window. */
const reg = (...args: string[]) => {
  Bun.spawnSync(["reg", ...args], { timeout: 10_000, windowsHide: true });
};

/** Life starts at login as `exe` (the supervisor's own path by default). */
export const writeRunKey = (exe = process.execPath) =>
  reg("add", RUN_KEY, "/v", VALUE, "/t", "REG_SZ", "/d", `"${exe}"`, "/f");

/** Life no longer starts at login. */
export const removeRunKey = () => reg("delete", RUN_KEY, "/v", VALUE, "/f");
