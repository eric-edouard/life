import { lstat, rename } from "node:fs/promises";
import { dirname } from "node:path";

import { WINDOWS } from "../../../core/platform";
import { exec } from "../../../core/proc";

const WINDOWS_VERIFY_TIMEOUT_MS = 45_000;
const WINDOWS_DRIVE_ROOT_RE = /^[A-Za-z]:\\/u;
const TRAILING_BACKSLASH_RE = /\\+$/u;
const DEFAULT_WINDOWS_ROOT = "C:\\Windows";

type SignatureExec = (
  cmd: string[],
  opts?: { env?: Record<string, string>; timeout?: number }
) => Promise<{
  code: number;
  stderr: string;
  stdout: string;
  timedOut?: boolean;
}>;

const windowsSystemRootOf = (
  env: Record<string, string | undefined>
): string => {
  const raw = (
    env.SystemRoot ??
    env.SYSTEMROOT ??
    env.windir ??
    env.WINDIR ??
    ""
  ).replace(TRAILING_BACKSLASH_RE, "");
  return WINDOWS_DRIVE_ROOT_RE.test(raw) ? raw : DEFAULT_WINDOWS_ROOT;
};

const windowsPowerShellPathOf = (
  env: Record<string, string | undefined>
): string =>
  `${windowsSystemRootOf(env)}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;

const runWindowsCheck = async (
  script: string,
  stagedPath: string,
  env: Record<string, string | undefined>,
  runExec: SignatureExec
): ReturnType<SignatureExec> => {
  const sysRoot = windowsSystemRootOf(env);
  const psPath = windowsPowerShellPathOf(env);
  return await runExec(
    [
      psPath,
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    {
      env: Object.fromEntries([
        ["LIFE_VERIFY_PATH", stagedPath],
        ["PATH", `${sysRoot}\\System32`],
        ["SYSTEMROOT", sysRoot],
        ["WINDIR", sysRoot],
        [
          "PSModulePath",
          `${sysRoot}\\System32\\WindowsPowerShell\\v1.0\\Modules`,
        ],
      ]),
      timeout: WINDOWS_VERIFY_TIMEOUT_MS,
    }
  );
};

// Check the actual NTFS objects, including inherited grants. No path enters the command text.
const WINDOWS_STAGE_ACCESS = `
$ErrorActionPreference = "Stop"
$trusted = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, "S-1-5-18", "S-1-5-32-544")
foreach ($entry in $env:LIFE_VERIFY_PATH.Split(",")) {
  $path = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($entry))
  $attributes = [IO.File]::GetAttributes($path)
  if ($attributes -band [IO.FileAttributes]::ReparsePoint) { exit 7 }
  $sections = [Security.AccessControl.AccessControlSections]"Owner,Access"
  $acl = if ($attributes -band [IO.FileAttributes]::Directory) {
    [IO.Directory]::GetAccessControl($path, $sections)
  } else {
    [IO.File]::GetAccessControl($path, $sections)
  }
  if ($trusted -notcontains $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value) { exit 8 }
  $rules = @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
  if (!$rules.Count -or !$acl.AreAccessRulesCanonical) { exit 9 }
  foreach ($rule in $rules) {
    if ($rule.AccessControlType -eq "Allow" -and $trusted -notcontains $rule.IdentityReference.Value) { exit 10 }
  }
}
[Console]::WriteLine("private")
`;

const requirePrivateStage = async (...paths: string[]): Promise<void> => {
  const result = await runWindowsCheck(
    WINDOWS_STAGE_ACCESS,
    paths
      .map((path) => Buffer.from(path, "utf16le").toString("base64"))
      .join(","),
    Bun.env,
    exec
  );
  if (
    result.timedOut ||
    result.code !== 0 ||
    result.stdout.trim() !== "private"
  ) {
    const detail = result.timedOut ? "timeout" : String(result.code);
    throw new Error(`Windows staging access check failed (${detail})`);
  }
};

const checkWindowsStage = async (
  finalDir: string,
  finalPath: string,
  check = requirePrivateStage
): Promise<void> => {
  await check(dirname(finalDir), finalDir, finalPath);
  if ((await lstat(finalPath)).nlink !== 1) {
    throw new Error("Unexpected staged executable link");
  }
};

// A scanner may briefly hold the downloaded executable open. Retry only
// the same atomic rename, never the download, trust checks or activation.
export async function renameCodexFile(
  source: string,
  destination: string,
  windows = WINDOWS,
  move = rename,
  pause: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms)
) {
  const delays = [100, 250, 500, 1000, 2000, 4000, 5000, 5000, 5000];
  for (let attempt = 0; ; attempt += 1) {
    try {
      await move(source, destination);
      return;
    } catch (error) {
      const code =
        error instanceof Error && "code" in error ? error.code : undefined;
      const delay = delays[attempt];
      if (
        !windows ||
        delay === undefined ||
        !(code === "EPERM" || code === "EBUSY" || code === "EACCES")
      )
        throw error;
      await pause(delay);
    }
  }
}

const publishWindowsStage = async (
  tmpPath: string,
  finalDir: string,
  finalPath: string,
  check = requirePrivateStage
): Promise<void> => {
  const tmpDir = dirname(tmpPath);
  await check(dirname(finalDir), tmpDir, tmpPath);
  // Both folders are siblings. A rename publishes one complete directory or leaves the winner intact.
  try {
    await renameCodexFile(tmpDir, finalDir);
  } catch (error) {
    // Windows may report access denied rather than EEXIST for an occupied directory.
    if (!(await lstat(finalDir)).isDirectory()) {
      throw error;
    }
  }
  await checkWindowsStage(finalDir, finalPath, check);
};

export {
  checkWindowsStage,
  publishWindowsStage,
  requirePrivateStage,
  runWindowsCheck,
  type SignatureExec,
};
