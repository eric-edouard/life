import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { SECOND } from "../../core/clock";
import { sha256Hex } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { MACHINE_DIR } from "../../core/platform";
import { powershellCommandOf } from "../../core/windows-powershell";
import { readRecoveryKey, recoveryKeyForNewInstall } from "../backups/backup";
import { readStorageEncryptionEligibility } from "../health/storage-encryption-gate";
import {
  isRootAlreadyEncrypted,
  runWindowsStorageEncryption,
} from "../platform/storage-encryption-windows";
import type { WinEfsOps } from "../platform/storage-encryption-windows";
import { isSetUp } from "../setup/init";

// A new Windows install's files are encrypted from the first one. Windows loses its EFS key when an administrator resets
// the account's password, so its certificate is copied first, outside the encrypted folder, locked with the recovery key.

/** Where that copy goes, named by the recovery key's id: a restore brings another key, which then gets its own copy.
 * Importing it into Windows with that key as its password opens the files again. */
export const certificateFileOf = (
  key: string,
  machineDir = MACHINE_DIR
): string =>
  join(
    dirname(machineDir),
    "Life Storage",
    `encryption-${sha256Hex(key).slice(0, 16)}.pfx`
  );

/**
 * Makes the account's EFS certificate by encrypting an empty file, exports the one Windows uses, and reads the copy back
 * before it takes its name. The key goes in by the environment, never on the command line.
 */
const EXPORT_CERTIFICATE = String.raw`
$ErrorActionPreference = 'Stop'
$file = $env:LIFE_CERTIFICATE_FILE
$probe = "$file.probe"
$copy = "$file.tmp"
try {
  [IO.File]::WriteAllText($probe, '')
  [IO.File]::Encrypt($probe)
  $hash = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\EFS\CurrentKeys').CertificateHash
  $thumbprint = [BitConverter]::ToString($hash).Replace('-', '')
  $password = ConvertTo-SecureString $env:LIFE_CERTIFICATE_PASSWORD -AsPlainText -Force
  Export-PfxCertificate -Cert "Cert:\CurrentUser\My\$thumbprint" -FilePath $copy -Password $password -CryptoAlgorithmOption AES256_SHA256 | Out-Null
  $kept = (Get-PfxData -FilePath $copy -Password $password).EndEntityCertificates
  if ($kept.Thumbprint -ne $thumbprint -or -not $kept.HasPrivateKey) { throw 'the copy does not hold the key' }
  Move-Item -LiteralPath $copy -Destination $file -Force
} finally {
  Remove-Item -LiteralPath $probe, $copy -Force -ErrorAction SilentlyContinue
}
# Else the last line decides: removing a file already moved would count as a failure.
exit 0
`;

/** Throws when Windows can't encrypt here, or the copy can't be made or read back. */
export function exportEncryptionCertificate(file: string, key: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const done = Bun.spawnSync(powershellCommandOf(EXPORT_CERTIFICATE), {
    env: {
      ...process.env,
      LIFE_CERTIFICATE_FILE: file,
      LIFE_CERTIFICATE_PASSWORD: key,
    },
    stderr: "pipe",
    stdin: "ignore",
    stdout: "ignore",
    timeout: 60 * SECOND,
    windowsHide: true,
  });
  if (done.exitCode !== 0) {
    throw new Error(
      `encryption certificate not copied: ${done.stderr.toString().trim().slice(0, 300)}`
    );
  }
}

/**
 * Encrypts a new install's folder, before setup is served, and keeps the certificate's copy of an encrypted one. The
 * folder is marked last: whatever stops this leaves a plain folder that the next start tries again, never files only a
 * lost key could open. Life goes on either way.
 */
export function encryptNewInstall(
  options: {
    exportCertificate?: typeof exportEncryptionCertificate;
    hasOwner?: () => boolean;
    machineDir?: string;
    ops?: WinEfsOps;
  } = {}
): void {
  const { machineDir = MACHINE_DIR, ops } = options;
  try {
    const isEncrypted = isRootAlreadyEncrypted(machineDir, ops);
    if (!isEncrypted && (options.hasOwner ?? isSetUp)()) return;
    const key = isEncrypted ? readRecoveryKey() : recoveryKeyForNewInstall();
    if (key === undefined) return;
    const copy = certificateFileOf(key, machineDir);
    if (!existsSync(copy)) {
      (options.exportCertificate ?? exportEncryptionCertificate)(copy, key);
    }
    if (isEncrypted) return;
    runWindowsStorageEncryption({
      eligibility: readStorageEncryptionEligibility({ machineDir }),
      isNewInstall: true,
      machineDir,
      ops,
    });
  } catch (error) {
    log("run.error", {
      ...errorOf(error),
      step: "windows.encrypt-new-install",
    });
  }
}
