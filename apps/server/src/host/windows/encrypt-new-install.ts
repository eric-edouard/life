import { mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { SECOND } from "../../core/clock";
import { sha256Hex } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { OWNER_DATA_DIR } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";
import { powershellCommandOf } from "../../core/windows-powershell";
import { readRecoveryKey, recoveryKeyForNewInstall } from "../backups/backup";
import { readStorageEncryptionEligibility } from "../health/storage-encryption-gate";
import {
  isRootAlreadyEncrypted,
  recordInability,
  runWindowsStorageEncryption,
} from "../platform/storage-encryption-windows";
import type { WinEfsOps } from "../platform/storage-encryption-windows";
import { isEmpty } from "../setup/init";
import { reg } from "./launch-at-login";

// A new Windows install's files are encrypted from the first one. Windows loses its EFS key when an administrator resets
// the account's password, so its certificate is copied first, outside the encrypted folder, locked with the recovery key.

/** Where the copies go, named by the recovery key's id and the certificate's: another key, as a restore brings, or a
 * renewed certificate gets its own, and the older ones stay. Importing one into Windows with its key as the password
 * opens the files again. */
export const certificateCopyPrefixOf = (
  key: string,
  machineDir = MACHINE_DIR
): string =>
  join(
    dirname(machineDir),
    "Life Storage",
    `encryption-${sha256Hex(key).slice(0, 16)}-`
  );

const EFS_KEYS = String.raw`HKCU\Software\Microsoft\Windows NT\CurrentVersion\EFS\CurrentKeys`;

/** The certificate Windows encrypts this account's files with now, by its thumbprint. */
const certificateInUse = (): string | undefined =>
  /CertificateHash\s+REG_BINARY\s+(?<hash>[0-9A-F]{40})\b/iu
    .exec(reg("query", EFS_KEYS, "/v", "CertificateHash").stdout ?? "")
    ?.groups?.hash?.toUpperCase();

/**
 * Makes the account's EFS certificate by encrypting an empty file, exports the one Windows uses, and reads the copy back
 * and puts it on the disk before it takes its name. The key goes in by the environment, never on the command line.
 */
const EXPORT_CERTIFICATE = String.raw`
$ErrorActionPreference = 'Stop'
$prefix = $env:LIFE_CERTIFICATE_PREFIX
$probe = "$prefix$PID.probe"
$copy = "$prefix$PID.tmp"
try {
  [IO.File]::WriteAllText($probe, '')
  [IO.File]::Encrypt($probe)
  $hash = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\EFS\CurrentKeys').CertificateHash
  $thumbprint = [BitConverter]::ToString($hash).Replace('-', '')
  $password = ConvertTo-SecureString $env:LIFE_CERTIFICATE_PASSWORD -AsPlainText -Force
  Export-PfxCertificate -Cert "Cert:\CurrentUser\My\$thumbprint" -FilePath $copy -Password $password -CryptoAlgorithmOption AES256_SHA256 | Out-Null
  $kept = (Get-PfxData -FilePath $copy -Password $password).EndEntityCertificates
  if ($kept.Thumbprint -ne $thumbprint -or -not $kept.HasPrivateKey) { throw 'the copy does not hold the key' }
  $written = [IO.File]::Open($copy, 'Open', 'ReadWrite')
  try { $written.Flush($true) } finally { $written.Close() }
  Move-Item -LiteralPath $copy -Destination "$prefix$thumbprint.pfx" -Force
} finally {
  Remove-Item -LiteralPath $probe, $copy -Force -ErrorAction SilentlyContinue
}
# Else the last line decides: removing a file already moved would count as a failure.
exit 0
`;

/** Throws when Windows can't encrypt here, or the copy can't be made or read back. */
export function exportEncryptionCertificate(prefix: string, key: string): void {
  mkdirSync(dirname(prefix), { recursive: true });
  const done = Bun.spawnSync(powershellCommandOf(EXPORT_CERTIFICATE), {
    env: {
      ...process.env,
      LIFE_CERTIFICATE_PASSWORD: key,
      LIFE_CERTIFICATE_PREFIX: prefix,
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
 * Encrypts a new install's folder, before setup is served, and keeps a copy of the certificate of an encrypted one. New
 * means the owner's folder is empty: one that can't be read is never new. The folder is marked last: whatever stops this
 * leaves a plain folder, never files only a lost key could open. Life goes on either way.
 */
export function encryptNewInstall(
  options: {
    certificateInUse?: () => string | undefined;
    exportCertificate?: typeof exportEncryptionCertificate;
    isNew?: () => boolean;
    machineDir?: string;
    ops?: WinEfsOps;
  } = {}
): void {
  const { machineDir = MACHINE_DIR, ops } = options;
  try {
    const isEncrypted = isRootAlreadyEncrypted(machineDir, ops);
    if (!isEncrypted && !(options.isNew ?? (() => isEmpty(OWNER_DATA_DIR)))()) {
      return;
    }
    const key = isEncrypted ? readRecoveryKey() : recoveryKeyForNewInstall();
    if (key === undefined) return;
    const prefix = certificateCopyPrefixOf(key, machineDir);
    const inUse = (options.certificateInUse ?? certificateInUse)();
    const copy = statSync(`${prefix}${inUse}.pfx`, { throwIfNoEntry: false });
    if (copy === undefined || copy.size === 0) {
      try {
        (options.exportCertificate ?? exportEncryptionCertificate)(prefix, key);
      } catch (error) {
        if (!isEncrypted) recordInability(machineDir, ops);
        throw error;
      }
    }
    if (isEncrypted) return;
    runWindowsStorageEncryption({
      // What is left after this, the start's own pass encrypts while setup shows.
      budgetMs: 10 * SECOND,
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
