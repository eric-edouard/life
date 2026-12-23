import { WINDOWS_SYSTEM } from "./platform";

// Every PowerShell Life starts on Windows: Windows' own copy by its full path, loading Windows' own modules alone. Left
// to itself, PowerShell also looks for a command in folders any program can write to. The path is set in the script: one
// handed over in the environment is rebuilt as PowerShell starts.

/** Windows PowerShell's full path. A script run with it directly keeps to Windows' modules itself. */
export const WINDOWS_POWERSHELL = `${WINDOWS_SYSTEM}\\WindowsPowerShell\\v1.0\\powershell.exe`;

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
  WINDOWS_POWERSHELL,
  "-NoProfile",
  "-NonInteractive",
  ...flags,
  "-Command",
  withWindowsModules(script),
];
