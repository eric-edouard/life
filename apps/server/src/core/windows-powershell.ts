import { dlopen, FFIType } from "bun:ffi";

import { WINDOWS } from "./platform";

// Every PowerShell Life starts on Windows: Windows' own copy by its full path, loading Windows' own modules alone. Left
// to itself, PowerShell also looks for a command in folders any program can write to. The path is set in the script: one
// handed over in the environment is rebuilt as PowerShell starts.

const SYSTEM_DIRECTORY = /^[A-Za-z]:\\.+/u;
const MAX_PATH = 260;

/** Windows' system folder as Windows itself says it, never the environment, which any program of the account can set. */
const readSystemDirectory = (): string => {
  let said = "";
  if (WINDOWS) {
    try {
      const { symbols } = dlopen("kernel32.dll", {
        GetSystemDirectoryW: {
          args: [FFIType.ptr, FFIType.u32],
          returns: FFIType.u32,
        },
      });
      const path = new Uint16Array(MAX_PATH);
      const length = symbols.GetSystemDirectoryW(path, MAX_PATH);
      said = String.fromCharCode(...path.subarray(0, length));
    } catch {
      // No answer: the usual folder below.
    }
  }
  return SYSTEM_DIRECTORY.test(said) ? said : "C:\\Windows\\System32";
};

/** Windows' system folder, asked once. */
export const WINDOWS_SYSTEM = readSystemDirectory();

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
