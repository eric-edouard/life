import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, release, totalmem } from "node:os";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { reportToDeveloper } from "../../core/developer-reporting";
import { LIFE_STATE_DIR } from "../../core/paths";
import { isAgentServiceOn, isBackupOn, settings } from "../../core/settings";
import { hasPairedPhone } from "../connector/oauth-store";
import { hostPlatform } from "../platform/host-platform";

const STAMP_FILE = "install-active.day";
const GB = 1024 * 1024 * 1024;

function archOf(): "arm64" | "x64" | "other" {
  const a = arch();
  return a === "arm64" ? "arm64" : a === "x64" ? "x64" : "other";
}

function osMajorOf(): string {
  const prefix = hostPlatform.resticPlatform === "win32" ? "win" : "mac";
  const major = release().split(".")[0] ?? "0";
  const safe = /^[0-9]{1,4}$/u.test(major) ? major : "0";
  return `${prefix}_${safe}`;
}

function ramBucketOf(): "<8gb" | "8-16gb" | "16-32gb" | ">32gb" {
  const gb = totalmem() / GB;
  return gb < 8 ? "<8gb" : gb < 16 ? "8-16gb" : gb < 32 ? "16-32gb" : ">32gb";
}

/** Emits `install_active` at most once per UTC day under `reporting.analytics` (no PII, coarse booleans + host tier). */
export function reportInstallActiveIfDue(
  stateDir = LIFE_STATE_DIR,
  now = clock()
): boolean {
  if (!stateDir) {
    return false;
  }
  const day = now.toISOString().slice(0, 10);
  const watchDir = join(stateDir, "watch");
  const stampPath = join(watchDir, STAMP_FILE);
  try {
    if (
      existsSync(stampPath) &&
      readFileSync(stampPath, "utf8").trim() === day
    ) {
      return false;
    }
    mkdirSync(watchDir, { recursive: true });
    writeFileSync(stampPath, `${day}\n`, "utf8");
    const s = settings();
    const hasPhone = hasPairedPhone();
    reportToDeveloper(
      stateDir,
      {
        event: "install_active",
        hasPhone,
        hasPendant: hasPhone && s.phone?.noPendant !== true,
        hasBackup: isBackupOn(s),
        hasAgentService: isAgentServiceOn(s),
        hasVoice: s.voice?.transcriber !== undefined,
        arch: archOf(),
        osMajor: osMajorOf(),
        ramBucket: ramBucketOf(),
      },
      now.getTime()
    );
    return true;
  } catch {
    return false;
  }
}
