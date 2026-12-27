import { dlopen, FFIType } from "bun:ffi";
import { statfsSync } from "node:fs";
import { cpus, homedir, hostname, totalmem, userInfo } from "node:os";
import { basename, parse } from "node:path";

import { LOCAL_SPEECH_LANGUAGES } from "../../core/local-speech-languages";
import { APP_DATA, WINDOWS } from "../../core/platform";
import { exec } from "../../core/proc";
import { powershellCommandOf } from "../../core/windows-powershell";
import type { HostComputer } from "./computer-facts";
import { computerLineOf, freeSpaceOf } from "./computer-facts";
import {
  hasSpeechBundle,
  readSpeechModel,
  speechToRecheck,
} from "./speech-windows";

const GENERIC_ACCOUNT_NAMES = new Set([
  "admin",
  "administrator",
  "default",
  "defaultaccount",
  "defaultuser0",
  "guest",
  "localservice",
  "networkservice",
  "owner",
  "system",
  "user",
  "wdagutilityaccount",
]);

const SID_PATTERN = /^S-1-\d+(?:-\d+)+$/iu;
const GUID_PATTERN =
  /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/iu;
const AUTO_HOSTNAME_PATTERN = /^(?:DESKTOP|LAPTOP|WIN|PC)-[A-Z0-9]{4,}$/iu;
const CONTROL_CHAR_PATTERN = /\p{Cc}/u;
const HAS_LETTER_PATTERN = /\p{L}/u;

/**
 * Validates a local Windows display name before suggesting it in `YouStep`: rejects empty strings, raw hostnames,
 * account IDs, SIDs/GUIDs, email UPNs, `DOMAIN\\user`, generic built-in accounts, and profile folder names, while
 * preserving real human names including non-Latin scripts. Pure.
 */
export function trustedDisplayNameOf(
  raw: string | null | undefined,
  context: {
    hostname?: string;
    profileDirName?: string;
    username?: string;
  } = {}
): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  if (CONTROL_CHAR_PATTERN.test(trimmed)) {
    return undefined;
  }
  const cleaned = trimmed.replaceAll(/\s+/gu, " ");
  if (
    cleaned.length === 0 ||
    cleaned.length > 80 ||
    !HAS_LETTER_PATTERN.test(cleaned) ||
    cleaned.includes("\\") ||
    cleaned.includes("/") ||
    cleaned.includes("@") ||
    SID_PATTERN.test(cleaned) ||
    GUID_PATTERN.test(cleaned) ||
    AUTO_HOSTNAME_PATTERN.test(cleaned)
  ) {
    return undefined;
  }
  const lower = cleaned.toLowerCase();
  if (GENERIC_ACCOUNT_NAMES.has(lower)) {
    return undefined;
  }
  for (const reject of [
    context.hostname,
    context.username,
    context.profileDirName,
  ]) {
    if (reject !== undefined && reject.trim().toLowerCase() === lower) {
      return undefined;
    }
  }
  return cleaned;
}

const WINDOWS_DISPLAY_NAME_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "Add-Type -TypeDefinition 'using System; using System.Text; using System.Runtime.InteropServices; public static class LifeUserName { [DllImport(\"secur32.dll\", CharSet = CharSet.Unicode)] public static extern bool GetUserNameEx(int format, StringBuilder buffer, ref uint size); }'",
  "$size = [uint32]256; $buf = New-Object System.Text.StringBuilder 256",
  "if ([LifeUserName]::GetUserNameEx(3, $buf, [ref]$size) -and $buf.Length -gt 0) { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); Write-Output $buf.ToString(); exit 0 }",
  "$u = Get-LocalUser -Name $env:USERNAME",
  "if ($u -and $u.FullName) { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); Write-Output $u.FullName }",
].join("; ");

/** Reads the signed-in Windows user's local/domain display name without network calls; returns undefined if untrusted or unavailable. */
export async function readWindowsDisplayName(
  run: (args: string[]) => Promise<{ code: number; stdout: string }> = (args) =>
    exec(args, { timeout: 3000 }),
  context: {
    hostname?: string;
    profileDirName?: string;
    username?: string;
  } = {
    hostname: hostname(),
    profileDirName: basename(homedir()),
    username: (() => {
      try {
        return userInfo().username;
      } catch {
        return process.env.USERNAME;
      }
    })(),
  }
): Promise<string | undefined> {
  try {
    const res = await run(powershellCommandOf(WINDOWS_DISPLAY_NAME_SCRIPT));
    if (res.code !== 0) {
      return undefined;
    }
    return trustedDisplayNameOf(res.stdout, context);
  } catch {
    return undefined;
  }
}

/** Win32 `SYSTEM_POWER_STATUS.BatteryFlag` value when no system battery is present. */
const NO_SYSTEM_BATTERY = 128;

/** Maps Win32 `SYSTEM_POWER_STATUS.BatteryFlag` to a host computer shape: no battery is desktop (`mini`), otherwise `laptop` (pure). */
export const windowsHostComputerOf = (
  batteryFlag: number | null | undefined
): HostComputer => ({
  shape: batteryFlag === NO_SYSTEM_BATTERY ? "mini" : "laptop",
});

export interface PowerStatusKernel {
  getBatteryFlag: () => number | null;
}

function windowsPowerStatusKernel(): PowerStatusKernel {
  const { symbols } = dlopen("kernel32.dll", {
    GetSystemPowerStatus: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  return {
    getBatteryFlag: () => {
      const status = new Uint8Array(12);
      return symbols.GetSystemPowerStatus(status) !== 0
        ? (status[1] ?? null)
        : null;
    },
  };
}

let cachedPowerStatusKernel: PowerStatusKernel | null | undefined;
let lastKnownWindowsHostComputer: HostComputer | undefined;

/** Detects Windows desktop vs laptop from battery presence via `GetSystemPowerStatus`; keeps last-known on error. */
export function readHostComputerOnWindows(
  loadKernel?: () => PowerStatusKernel
): Promise<HostComputer> {
  try {
    let kernel: PowerStatusKernel | null;
    if (loadKernel !== undefined) {
      kernel = loadKernel();
    } else {
      if (cachedPowerStatusKernel === undefined) {
        cachedPowerStatusKernel = windowsPowerStatusKernel();
      }
      kernel = cachedPowerStatusKernel;
    }
    const detected = windowsHostComputerOf(kernel?.getBatteryFlag());
    if (loadKernel === undefined) {
      lastKnownWindowsHostComputer = detected;
    }
    return Promise.resolve(detected);
  } catch {
    if (loadKernel === undefined) {
      cachedPowerStatusKernel = null;
      return Promise.resolve(
        lastKnownWindowsHostComputer ?? { shape: "laptop" }
      );
    }
    return Promise.resolve({ shape: "laptop" });
  }
}

export const readComputerOnWindows = async () => {
  const { bavail, bsize } = statfsSync(parse(APP_DATA).root);
  const model = readSpeechModel();
  const bundled = hasSpeechBundle();
  const suggestedName = WINDOWS ? await readWindowsDisplayName() : undefined;
  return {
    capable: !!model,
    speech: bundled
      ? {
          model,
          recheck: model ? undefined : speechToRecheck(),
          models: ["ultra", "v3"],
        }
      : undefined,
    line: computerLineOf({
      chip: cpus()[0]?.model,
      free: freeSpaceOf(bavail * bsize),
      memory: `${Math.round(totalmem() / 1024 ** 3)} GB`,
    }),
    localLanguages: bundled
      ? LOCAL_SPEECH_LANGUAGES.map(([, name]) => name)
      : [],
    ...(suggestedName === undefined ? {} : { suggestedName }),
  };
};
