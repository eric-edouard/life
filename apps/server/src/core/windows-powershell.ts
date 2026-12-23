// Every PowerShell Life starts on Windows: Windows' own copy by its full path, loading Windows' own modules alone. Left
// to itself, PowerShell also looks for a command in folders any program can write to. The path is set in the script: one
// handed over in the environment is rebuilt as PowerShell starts.

const WINDOWS_DRIVE_ROOT = /^[A-Za-z]:\\/u;
const TRAILING_BACKSLASHES = /\\+$/u;
const DEFAULT_WINDOWS_ROOT = "C:\\Windows";

/** Windows' folder as `env` names it, `C:\Windows` when it names none on a drive. Pure. */
export const windowsRootOf = (
  env: Record<string, string | undefined>
): string => {
  const raw = (
    env.SystemRoot ??
    env.SYSTEMROOT ??
    env.windir ??
    env.WINDIR ??
    ""
  ).replace(TRAILING_BACKSLASHES, "");
  return WINDOWS_DRIVE_ROOT.test(raw) ? raw : DEFAULT_WINDOWS_ROOT;
};

/** Windows PowerShell's full path. Pure. */
export const windowsPowerShellOf = (
  env: Record<string, string | undefined> = process.env
): string =>
  `${windowsRootOf(env)}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;

/** The first statement of every script Life runs; a `.ps1` file carries it itself, after its `param`. */
export const WINDOWS_MODULES_ONLY = "$env:PSModulePath = $PSHOME + '\\Modules'";

/** `script` with Windows' own modules alone. Pure. */
export const withWindowsModules = (script: string): string =>
  `${WINDOWS_MODULES_ONLY}; ${script}`;

/** The command line that runs `script`; `flags` go before it. Pure. */
export const powershellCommandOf = (
  script: string,
  flags: readonly string[] = []
): string[] => [
  windowsPowerShellOf(),
  "-NoProfile",
  "-NonInteractive",
  ...flags,
  "-Command",
  withWindowsModules(script),
];
