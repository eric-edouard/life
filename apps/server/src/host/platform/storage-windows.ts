import { z } from "zod";

import { exec } from "../../core/proc";
import { powershellCommandOf } from "../../core/windows-powershell";

// Only fixed local drives. Never pass a path to the command interpreter or traverse a junction.
const PROBE = String.raw`
$ErrorActionPreference = 'Stop'
$paths = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
$local = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { $_.DeviceID })
$seen = @{}
function Read-Protection([string] $p) {
  if ($p -notmatch '^[A-Za-z]:\\' -or $p.Substring(2) -match '[:/]' -or $p.Substring(0,2) -notin $local) { return 'unknown' }
  $drive = $p.Substring(0,2)
  $prefix = $drive
  foreach ($part in $p.Substring(3).Split('\')) {
    if (!$part) { continue }
    if ($part -match '[. ]$') { return 'unknown' }
    $prefix += '\' + $part
    $attr = [IO.File]::GetAttributes($prefix)
    if (($attr -band [IO.FileAttributes]::ReparsePoint) -or !($attr -band [IO.FileAttributes]::Directory)) { return 'unknown' }
  }
  if (!$seen.ContainsKey($drive)) {
    $volume = @(Get-Volume -FilePath $p)
    if ($volume.Count -ne 1 -or "$($volume[0].DriveLetter):" -ne $drive -or $volume[0].DriveType -ne 'Fixed') { return 'unknown' }
    $bit = @(Get-BitLockerVolume -MountPoint $drive)
    if ($bit.Count -ne 1 -or $bit[0].MountPoint -ne $drive) { return 'unknown' }
    $seen[$drive] = @{ volume = [string]$bit[0].VolumeStatus; protection = [string]$bit[0].ProtectionStatus }
  }
  return $seen[$drive]
}
$result = @(foreach ($p in $paths) { try { Read-Protection $p } catch { 'unavailable' } })
ConvertTo-Json -InputObject $result -Compress
`;

const Evidence = z.union([
  z.enum(["unknown", "unavailable"]),
  z.object({ volume: z.string(), protection: z.string() }),
]);

export async function readWindowsVolumes(paths: string[], run = exec) {
  const result = await run(powershellCommandOf(PROBE), {
    stdin: Buffer.from(JSON.stringify(paths)).toString("base64"),
    timeout: 8000,
  });
  if (result.code !== 0 || result.timedOut)
    return paths.map(() => "unavailable");
  let output: unknown;
  try {
    output = JSON.parse(result.stdout);
  } catch {
    return paths.map(() => "unavailable");
  }
  const parsed = Evidence.array().length(paths.length).safeParse(output);
  if (!parsed.success) return paths.map(() => "unknown");
  return parsed.data.map((entry) => {
    if (typeof entry === "string") return entry;
    const { volume, protection } = entry;
    if (volume === "FullyEncrypted") {
      if (protection === "On") return "protected";
      if (protection === "Off") return "suspended";
    }
    if (volume === "FullyDecrypted" && protection === "Off") return "off";
    if (
      [
        "EncryptionInProgress",
        "DecryptionInProgress",
        "EncryptionPaused",
        "DecryptionPaused",
      ].includes(volume)
    )
      return "partial";
    return "unknown";
  });
}
