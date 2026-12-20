// Life at login on Windows: one value under his own Run key, written every time the supervisor starts while his
// `openAtLogin` setting is on (an update moves the exe), removed when it is off and by Velopack's uninstall hook
// (`velopack.ts`). The path is the installed `life.exe`.

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const VALUE = "Life";

/** Result of updating the Windows Run registry key. */
export interface RunKeyResult {
  code: number;
  ok: boolean;
  stderr: string;
}

/** `reg` with `args`: the one way Life edits the registry, quietly and without a window. */
const reg = (...args: string[]): RunKeyResult => {
  const result = Bun.spawnSync(["reg", ...args], {
    stderr: "pipe",
    stdout: "ignore",
    timeout: 10_000,
    windowsHide: true,
  });
  const code = result.exitCode;
  return {
    code,
    ok: code === 0,
    stderr: result.stderr.toString().trim(),
  };
};

/** Life starts at login as `exe` (the supervisor's own path by default). */
export const writeRunKey = (exe = process.execPath): RunKeyResult =>
  reg("add", RUN_KEY, "/v", VALUE, "/t", "REG_SZ", "/d", `"${exe}"`, "/f");

/** Life no longer starts at login. */
export const removeRunKey = (): RunKeyResult =>
  reg("delete", RUN_KEY, "/v", VALUE, "/f");
