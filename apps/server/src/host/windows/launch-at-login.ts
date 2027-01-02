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
  stdout?: string;
}

/** `reg` with `args`: the one way Life reads and edits the registry, quietly and without a window. */
export const reg = (...args: string[]): RunKeyResult => {
  const result = Bun.spawnSync(["reg", ...args], {
    stderr: "pipe",
    stdout: "pipe",
    timeout: 10_000,
    windowsHide: true,
  });
  // A `reg` killed by the timeout has no exit code: it failed.
  const code = result.exitCode ?? 1;
  return {
    code,
    ok: code === 0,
    stderr: result.stderr.toString().trim(),
    stdout: result.stdout.toString(),
  };
};

// `reg query <RUN_KEY>` lists each value as `<indent><VALUE><spaces>REG_<TYPE>...`, invariant across Windows locales.
const VALUE_PRESENT = new RegExp(`^\\s+${VALUE}\\s+REG_`, "im");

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
  const listed = run("query", RUN_KEY);
  if (listed.ok && !VALUE_PRESENT.test(listed.stdout ?? "")) {
    return { code: 0, ok: true, stderr: "" };
  }
  return deleted;
};
