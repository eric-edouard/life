import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { exec } from "../../core/proc";
import { hostPlatform } from "../platform/host-platform";
import {
  passedWith,
  recordingsEnvOf,
  stopVoiceServer,
  voicePathsHere,
  voiceServerLaunchOf,
  voiceStart,
} from "./voice";

/** `life voice export|import`'s exit when its place already holds something (the folder, or this computer's recordings):
 * the tray and the menu bar say so (`Supervisor.swift` reads the same number). */
export const RECORDINGS_OCCUPIED = 3;

const ExportResult = z.object({
  error: z.string().optional(),
  files: z.number().optional(),
  occupied: z.boolean().optional(),
  ok: z.boolean().optional(),
});

/** How `voice-server export|import` ended, from its last line (`{ ok, files }` or `{ ok: false, error }`): never raw JSON. */
export function recordingsLineOf(verb: string, code: number, stdout: string) {
  const last = stdout.trim().split("\n").at(-1) ?? "";
  const stopped = `it stopped with status ${code}`;
  let result: z.infer<typeof ExportResult>;
  try {
    result = ExportResult.parse(JSON.parse(last));
  } catch {
    result = { error: last === "" ? stopped : last };
  }
  const done = verb === "export" ? "Exported" : "Imported";
  return result.ok === true && code === 0
    ? { line: `${done} ${result.files ?? 0} files.`, ok: true }
    : {
        line: `The ${verb} failed: ${result.error ?? stopped}`,
        ...(result.occupied === true && { occupied: true }),
        ok: false,
      };
}

const ArchiveSeqResult = z.object({
  error: z.string().optional(),
  hasComputerCalls: z.boolean().optional(),
  maxSeq: z.number().optional(),
  ok: z.boolean().optional(),
});

/** Runs read-only `voice-server archive-seq` via the voice-server CLI boundary (never opens `archive.sqlite` directly). */
export async function readVoiceArchiveSeq(
  machineDir: string
): Promise<{ hasComputerCalls: boolean; maxSeq: number }> {
  const support = join(machineDir, "voice");
  const at = { ...voicePathsHere(), support };
  const launch = voiceServerLaunchOf(
    at,
    hostPlatform.windows,
    ["archive-seq"],
    recordingsEnvOf(support)
  );
  const res = await exec([launch.binary, ...launch.args], {
    env: passedWith(launch.env),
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

/** Runs `voice-server export|import <folder>` directly without starting voice afterwards (used by rollback-safe move). */
export async function runVoiceRecordings(
  verb: "export" | "import",
  folder: string,
  at = voicePathsHere(),
  extraArgs: string[] = []
) {
  mkdirSync(join(at.support, "audio"), { recursive: true });
  const launch = voiceServerLaunchOf(
    at,
    hostPlatform.windows,
    [verb, folder, ...extraArgs],
    recordingsEnvOf(at.support)
  );
  return await exec([launch.binary, ...launch.args], {
    env: passedWith(launch.env),
    timeout: 3_600_000,
  });
}

/**
 * `voice-server export|import <folder>` with only the recordings' paths, as one plain line. An import stops the server
 * first (the server refuses an install that holds recordings) and starts voice again after; on Windows the server is the
 * supervisor's child, which keeps it stopped meanwhile (`whileStopped`, `host/windows/supervisor-loop.ts`).
 */
export async function exportRecordings(
  verb: "export" | "import",
  folder: string,
  at = voicePathsHere()
) {
  if (verb === "import") {
    await stopVoiceServer();
  }
  const r = await runVoiceRecordings(verb, folder, at);
  if (verb === "import") {
    await voiceStart(at);
  }
  return recordingsLineOf(verb, r.code, r.stdout);
}
