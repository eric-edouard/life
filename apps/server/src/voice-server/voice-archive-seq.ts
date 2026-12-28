import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { isThere } from "../core/files";
import { IS_COMPILED_HELPER } from "../core/helper-environment";
import { LIFE_CODE_DIR } from "../core/paths";
import { WINDOWS } from "../core/platform";
import { exec } from "../core/proc";

const ArchiveSeqResult = z.object({
  error: z.string().optional(),
  hasComputerCalls: z.boolean().optional(),
  maxSeq: z.number().optional(),
  ok: z.boolean().optional(),
});

const PASSED_ENV = [
  "HOME",
  "USER",
  "LOGNAME",
  "PATH",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "SystemRoot",
  "WINDIR",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "COMSPEC",
  "PATHEXT",
] as const;

function launchForArchiveSeq(databasePath: string): {
  args: string[];
  binary: string;
  env: Record<string, string>;
} {
  const helpers = dirname(process.execPath);
  const resources = WINDOWS
    ? join(helpers, "resources")
    : join(dirname(helpers), "Resources");
  const bundleDir = join(resources, "voice-server");
  const bundleEntry = join(bundleDir, "index.js");
  const baseEnv: Record<string, string> = Object.fromEntries(
    PASSED_ENV.flatMap((k) => {
      const value = process.env[k];
      return value === undefined || value.length === 0 ? [] : [[k, value]];
    })
  );
  if (!IS_COMPILED_HELPER && !existsSync(bundleEntry)) {
    const devEntry = join(
      LIFE_CODE_DIR,
      "apps",
      "voice-server",
      "src",
      "index.ts"
    );
    if (existsSync(devEntry)) {
      return {
        args: ["run", devEntry, "archive-seq"],
        binary: process.execPath,
        env: { ...baseEnv, DATABASE_PATH: databasePath },
      };
    }
  }
  const bunPath = join(helpers, WINDOWS ? "bun.exe" : "bun");
  const lifePath = join(helpers, WINDOWS ? "life.exe" : "life");
  const useLifeFallback = !isThere(bunPath) && isThere(lifePath);
  return {
    args: [
      `--config=${join(bundleDir, "bunfig.toml")}`,
      "--no-env-file",
      "--no-install",
      bundleEntry,
      "archive-seq",
    ],
    binary: useLifeFallback ? lifePath : bunPath,
    env: {
      ...baseEnv,
      ...(useLifeFallback ? { BUN_BE_BUN: "1" } : {}),
      DATABASE_PATH: databasePath,
    },
  };
}

/**
 * Runs read-only `voice-server archive-seq` over the CLI boundary for `databasePath` (never opens
 * `archive.sqlite` directly in `apps/server`).
 */
export async function readVoiceArchiveSeq(
  databasePath: string
): Promise<{ hasComputerCalls: boolean; maxSeq: number }> {
  const launch = launchForArchiveSeq(databasePath);
  const res = await exec([launch.binary, ...launch.args], {
    env: launch.env,
    timeout: 30_000,
  });
  const last = res.stdout.trim().split("\n").at(-1) ?? "";
  const parsed = ArchiveSeqResult.parse(JSON.parse(last));
  if (
    res.code !== 0 ||
    parsed.ok !== true ||
    parsed.hasComputerCalls === undefined ||
    parsed.maxSeq === undefined
  ) {
    throw new Error(
      `voice-server archive-seq failed: ${parsed.error ?? `exit ${res.code}`}`
    );
  }
  return {
    hasComputerCalls: parsed.hasComputerCalls,
    maxSeq: parsed.maxSeq,
  };
}
