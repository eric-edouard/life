import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { MAC_HOST } from "./host-platform-mac";
import { isWindowsHost } from "./host-platform-os";
import { WINDOWS_HOST } from "./host-platform-windows";

/** The single operating-system selection for host jobs; tests can select either contract. */
export const hostPlatformFor = (windows: boolean) =>
  windows ? WINDOWS_HOST : MAC_HOST;
export const hostPlatform = hostPlatformFor(isWindowsHost);
/** Bundled Bun runtime beside the compiled helper (`Helpers/bun` / `bun.exe`), falling back to `process.execPath` in dev checkouts or cross-builds. */
export const bundledBunPath = (execPath = process.execPath): string => {
  const beside = join(dirname(execPath), hostPlatform.bunExecutable);
  return existsSync(beside) ? beside : execPath;
};
export { isValidBcp47Tag } from "./screen-windows";
export type { StorageEncryptionEligibilityInput } from "./storage-encryption-windows";
export {
  encryptPathsIfWindowsEncrypted,
  isRootAlreadyEncrypted,
  readStorageEncryptionStatus,
  runWindowsStorageEncryption,
  storageEncryptionEligibilityOf,
} from "./storage-encryption-windows";
