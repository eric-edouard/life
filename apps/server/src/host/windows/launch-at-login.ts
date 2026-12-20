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

const MISSING_VALUE = /unable to find|cannot find/iu;

/** Life starts at login as `exe` (the supervisor's own path by default). */
export const writeRunKey = (
  exe = process.execPath,
  run: (...args: string[]) => RunKeyResult = reg
): RunKeyResult =>
  run("add", RUN_KEY, "/v", VALUE, "/t", "REG_SZ", "/d", `"${exe}"`, "/f");

/** Life no longer starts at login. An already-absent value counts as removed; real registry failures stay failures. */
export const removeRunKey = (
  run: (...args: string[]) => RunKeyResult = reg
): RunKeyResult => {
  const deleted = run("delete", RUN_KEY, "/v", VALUE, "/f");
  if (deleted.ok) {
    return deleted;
  }
  const checked = run("query", RUN_KEY, "/v", VALUE);
  if (!checked.ok && MISSING_VALUE.test(checked.stderr)) {
    return { code: 0, ok: true, stderr: "" };
  }
  return deleted;
};
