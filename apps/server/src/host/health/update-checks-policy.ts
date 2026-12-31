import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { realTime } from "../../core/clock";
import { writeWhole } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";

// Independent fail-closed `updateChecks` permission mirror (SECURITY.md:739-750):
// readable during host startup admission and diagnostic gateway mode even when strict `settings.json` fails to parse.
// Never defaults to enabled when permission is unknown.

export type UpdateChecksPermission = "disabled" | "enabled" | "unknown";

const POLICY_DIR = "host-update";
const POLICY_FILE = "update-checks-policy.json";
const CONNECTOR_MIRROR_FILE = "connector-origin.json";

const PolicyRecord = z.strictObject({
  at: z.number().int().positive(),
  enabled: z.boolean(),
});

const OriginRecord = z.strictObject({
  at: z.number().int().positive(),
  off: z.boolean().optional(),
  origin: z.string().min(1).optional(),
});

const policyPathOf = (stateDir: string) =>
  join(stateDir, POLICY_DIR, POLICY_FILE);

const originPathOf = (stateDir: string) =>
  join(stateDir, POLICY_DIR, CONNECTOR_MIRROR_FILE);

/** Persists the owner's `updateChecks` opt-out mirror beside host-update state. */
export function writeUpdateChecksPolicy(
  enabled: boolean,
  stateDir = LIFE_STATE_DIR,
  now = realTime()
): void {
  const dir = join(stateDir, POLICY_DIR);
  mkdirSync(dir, { recursive: true });
  writeWhole(policyPathOf(stateDir), JSON.stringify({ at: now, enabled }));
}

/**
 * Persists the trusted connector origin / off state independently of `settings.json` so diagnostic minimal gateway
 * mode still validates already-issued remote phone tokens (matching issuer and audience) when `settings.json` is corrupt.
 */
export function writeConnectorOriginPolicy(
  entry: { off?: boolean; origin?: string },
  stateDir = LIFE_STATE_DIR,
  now = realTime()
): void {
  const dir = join(stateDir, POLICY_DIR);
  mkdirSync(dir, { recursive: true });
  const normalized =
    entry.origin !== undefined && URL.canParse(entry.origin)
      ? entry.origin.replace(/\/+$/u, "")
      : undefined;
  writeWhole(
    originPathOf(stateDir),
    JSON.stringify({
      at: now,
      ...(entry.off === undefined ? {} : { off: entry.off }),
      ...(normalized === undefined ? {} : { origin: normalized }),
    })
  );
}

/** Reads the independent connector origin mirror, or `undefined` when absent or corrupt. */
export function readConnectorOriginPolicy(
  stateDir = LIFE_STATE_DIR
): { off?: boolean; origin?: string } | undefined {
  const file = originPathOf(stateDir);
  if (!existsSync(file)) {
    return undefined;
  }
  try {
    const parsed = OriginRecord.safeParse(
      JSON.parse(readFileSync(file, "utf8"))
    );
    if (!parsed.success) {
      return undefined;
    }
    return {
      ...(parsed.data.off === undefined ? {} : { off: parsed.data.off }),
      ...(parsed.data.origin === undefined || !URL.canParse(parsed.data.origin)
        ? {}
        : { origin: parsed.data.origin.replace(/\/+$/u, "") }),
    };
  } catch {
    return undefined;
  }
}

const JsonObject = z.record(z.string(), z.unknown());

const readRawSettingsUpdateChecks = (
  settingsPath: string
): boolean | "absent" | "corrupt" => {
  if (!existsSync(settingsPath)) {
    return "absent";
  }
  try {
    const parsed = JsonObject.safeParse(
      JSON.parse(readFileSync(settingsPath, "utf8"))
    );
    if (!parsed.success) {
      return "corrupt";
    }
    const val = parsed.data.updateChecks;
    if (val === undefined) {
      return true;
    }
    return typeof val === "boolean" ? val : "corrupt";
  } catch {
    return "corrupt";
  }
};

const readPolicyMirror = (stateDir: string): boolean | undefined => {
  const file = policyPathOf(stateDir);
  if (!existsSync(file)) {
    return undefined;
  }
  try {
    const parsed = PolicyRecord.safeParse(
      JSON.parse(readFileSync(file, "utf8"))
    );
    return parsed.success ? parsed.data.enabled : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Resolves `updateChecks` permission without invoking strict `settings()` parsing.
 * Fails closed (`"disabled"` or `"unknown"`) whenever opted out or unreadable.
 */
export function readUpdateChecksPermission(
  stateDir = LIFE_STATE_DIR
): UpdateChecksPermission {
  const raw = readRawSettingsUpdateChecks(join(stateDir, "settings.json"));
  const mirror = readPolicyMirror(stateDir);
  if (raw === false || mirror === false) {
    return "disabled";
  }
  if (raw === "corrupt") {
    return mirror === true ? "enabled" : "unknown";
  }
  if (raw === "absent") {
    return "enabled";
  }
  return "enabled";
}

/** True only when `updateChecks` is positively verified enabled (never on opt-out or unknown/corrupt state). */
export const isUpdateChecksAllowed = (stateDir = LIFE_STATE_DIR): boolean =>
  readUpdateChecksPermission(stateDir) === "enabled";

/** True only when he turned `updateDownloads` on and checks are allowed: anything unreadable downloads nothing. */
export const isUpdateDownloadsAllowed = (
  stateDir = LIFE_STATE_DIR
): boolean => {
  try {
    const parsed = JsonObject.safeParse(
      JSON.parse(readFileSync(join(stateDir, "settings.json"), "utf8"))
    );
    return (
      parsed.success &&
      parsed.data.updateDownloads === true &&
      isUpdateChecksAllowed(stateDir)
    );
  } catch {
    return false;
  }
};
