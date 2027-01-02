import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

import {
  isOldShape,
  STORE_VERSION,
  storeVersionOf,
} from "../../agent-service-reads/agent-service-shape";
import { realTime } from "../../core/clock";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { oneAtATimeAcross, serviceLock } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  selfCommandOf,
} from "../../core/paths";
import {
  isAppState,
  isPathInAppMachineDir,
  isPathInAppState,
  MACHINE_DIR,
} from "../../core/platform";
import {
  migrateSettingsFile,
  needsSettingsMigration,
  readRetiredDailyTodoLimit,
} from "../../core/settings";
import { openReadOnly } from "../../core/sqlite";
import type { VoiceArchiveSeqState } from "../../memory/delete-from-memory";
import {
  needsComputerTwinDeletionPreservation,
  preserveComputerCallTwinDeletions,
} from "../../memory/delete-from-memory";
import {
  convertedFileOf,
  convertInstructionsAtStart,
} from "../../memory/matters/convert-instructions-v2";
import { INSTRUCTIONS_FILE } from "../../memory/matters/instructions";
import { convertDailyTodoLimit } from "../../memory/matters/matter-direct";
import { readVoiceArchiveSeq as readArchiveSequence } from "../../voice-server/voice-archive-seq";
import { readSettingWords } from "../health/owner-changes";
import {
  writeConnectorOriginPolicy,
  writeUpdateChecksPolicy,
} from "../health/update-checks-policy";
import { hostPlatform } from "../platform/host-platform";
import { convertAgentNotes, notesReceipt } from "./convert-agent-notes";
import {
  chatMarksOf,
  convertChatMarks,
  needsChatMarksConversion,
} from "./convert-chat-marks";
import {
  convertLiveVoicePlugins,
  needsLiveVoiceConversion,
  sweepLiveVoiceBackups,
} from "./convert-live-voice-plugins";
import {
  convertRetiredPluginIcons,
  needsPluginIconConversion,
} from "./convert-retired-plugin-icons";
import { reportParkedUpdate } from "./host-update-report";
import { checkMacLoginMigration } from "./mac-login-preflight";
import {
  hasRecoveryTransactionFile,
  isParkedPhase,
  readActiveRecoveryTransaction,
  requestWriteBoundary,
  startMigrationHeartbeat,
  writeMigrationProgress,
} from "./recovery-handshake";

const readVoiceArchiveSeq = (path: string) =>
  readArchiveSequence(path, hostPlatform);

// Layer-clean exclusive host startup admission (plan/2026-12-22-continuous-updates-and-migrations.md §6):
// - Holds machine startup lock (`host-migrations.lock`), never wrapping the whole sequence in `memory-lock`.
// - Refuses mutating Life.app's live state from a dev checkout (`isAppState`).
// - Coordinates the write boundary with the active recovery watcher (`requestWriteBoundary` + heartbeat)
//   BEFORE executing the first durable write.
// - Delegates each store to its own owner in strict order: his to-do limit (memory) -> settings -> memory -> agent-service (via CLI boundary).

export interface AdmissionResult {
  agentServiceMigrated: boolean;
  instructionsMigrated: boolean;
  settingsMigrated: boolean;
  writeBoundaryCoordinated: boolean;
}

export interface AdmissionOptions {
  ackTimeoutMs?: number;
  dataDir?: string;
  heartbeatMs?: number;
  machineDir?: string;
  now?: () => number;
  readArchiveSeq?: (archivePath: string) => Promise<VoiceArchiveSeqState>;
  runAgentServiceMigrate?: (args: {
    staged: boolean;
    stateDir: string;
    storePath: string;
  }) => Promise<boolean>;
  staged?: boolean;
  stateDir?: string;
  version?: string;
  voiceArchivePath?: string;
}

const CALL_SOUND_PAGE = /^\d{12}-\d+$/;

const isKnownCallSoundFile = (name: string) =>
  name === "sent.json" || name.endsWith(".part") || CALL_SOUND_PAGE.test(name);

/**
 * Cleans up leftover `<machineDir>/call-sound` and previously retired `<machineDir>/call-sound.retired-*`
 * spool directories on upgrade (owner decided not to keep computer call recordings, 28 Dec 2026):
 * - Never touches `APP_MACHINE_DIR` from a git checkout (`isPathInAppMachineDir`).
 * - Deletes known call-sound files (`sent.json`, `*.part`, `CALL_SOUND_PAGE`) while preserving any
 *   unrecognized files and never following symlinks.
 * - Removes each directory via `rmdirSync` only once empty, logging failures without blocking startup.
 */
function removeCallSoundSpools(machineDir: string): void {
  if (!existsSync(machineDir) || isPathInAppMachineDir(machineDir)) {
    return;
  }
  let topEntries: string[];
  try {
    topEntries = readdirSync(machineDir);
  } catch (error) {
    log("call-sound.spool.failed", {
      ...errorOf(error),
      action: "read",
      path: machineDir,
    });
    return;
  }
  const dirs = topEntries
    .filter(
      (name) => name === "call-sound" || name.startsWith("call-sound.retired-")
    )
    .map((name) => join(machineDir, name));

  for (const spoolDir of dirs) {
    if (isPathInAppMachineDir(spoolDir)) {
      continue;
    }
    let dirInfo: ReturnType<typeof lstatSync>;
    try {
      dirInfo = lstatSync(spoolDir);
    } catch {
      continue;
    }
    if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
      continue;
    }
    let entries: string[];
    try {
      entries = readdirSync(spoolDir);
    } catch (error) {
      log("call-sound.spool.failed", {
        ...errorOf(error),
        action: "read",
        path: spoolDir,
      });
      continue;
    }
    let pages = 0;
    let otherFiles = 0;
    let removeFailed = false;
    for (const name of entries) {
      const target = join(spoolDir, name);
      let entryInfo: ReturnType<typeof lstatSync>;
      try {
        entryInfo = lstatSync(target);
      } catch {
        continue;
      }
      if (
        entryInfo.isSymbolicLink() ||
        !entryInfo.isFile() ||
        !isKnownCallSoundFile(name)
      ) {
        otherFiles += 1;
        continue;
      }
      try {
        rmSync(target, { force: true });
        if (CALL_SOUND_PAGE.test(name)) {
          pages += 1;
        }
      } catch (error) {
        removeFailed = true;
        log("call-sound.spool.failed", {
          ...errorOf(error),
          action: "remove",
          path: target,
        });
      }
    }
    if (otherFiles === 0 && !removeFailed) {
      try {
        rmdirSync(spoolDir);
      } catch (error) {
        log("call-sound.spool.failed", {
          ...errorOf(error),
          action: "remove",
          path: spoolDir,
        });
      }
    }
    if (pages > 0 || otherFiles > 0) {
      log("call-sound.spool.retired", { otherFiles, pages, path: spoolDir });
    }
  }
}

/** Held while a start converts what it stores: no update may replace the app then. */
export const hostMigrationsLockOf = (stateDir = LIFE_STATE_DIR) =>
  join(stateDir, "host-migrations.lock");

const agentServiceStoreOf = (stateDir: string) =>
  join(stateDir, "agent-service", "agent-service.sqlite");

const instructionsFileOf = (dataDir: string) =>
  join(dataDir, "memory", INSTRUCTIONS_FILE);

const needsInstructionsMigration = (file: string): boolean => {
  if (!existsSync(file)) {
    return false;
  }
  try {
    return convertedFileOf(readFileSync(file, "utf8")).changed > 0;
  } catch {
    return true;
  }
};

const agentServiceStoreStateOf = (
  storePath: string
): "absent" | "needs_migration" | "verified" => {
  if (!existsSync(storePath)) {
    return "absent";
  }
  const db = openReadOnly(storePath);
  try {
    if (storeVersionOf(db) !== STORE_VERSION || isOldShape(db, true)) {
      return "needs_migration";
    }
    const integrity = db
      .query("pragma integrity_check")
      .values()
      .flat()
      .join(",");
    return integrity === "ok" ? "verified" : "needs_migration";
  } catch {
    return "needs_migration";
  } finally {
    db.close();
  }
};

/** Default cross-layer agent-service migration runner invoking `life agent-service migrate` as a subprocess. */
export async function invokeAgentServiceMigrate({
  staged,
  stateDir,
  storePath,
}: {
  staged: boolean;
  stateDir: string;
  storePath: string;
}): Promise<boolean> {
  const args = [
    "agent-service",
    "migrate",
    "--store",
    storePath,
    "--state",
    stateDir,
    ...(staged ? ["--staged"] : []),
  ];
  const proc = Bun.spawn(selfCommandOf(args), {
    stderr: "pipe",
    stdin: "ignore",
    stdout: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (exitCode !== 0) {
    throw new Error(
      `agent-service migrate failed (exit ${exitCode}): ${(stderr || stdout).trim()}`
    );
  }
  try {
    const parsed: unknown = JSON.parse(stdout.trim());
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      "migrated" in parsed &&
      parsed.migrated === true
    );
  } catch {
    return true;
  }
}

async function runAdmissionSteps(
  options: AdmissionOptions
): Promise<AdmissionResult> {
  const stateDir = options.stateDir ?? LIFE_STATE_DIR;
  const dataDir = options.dataDir ?? OWNER_DATA_DIR;
  const staged = options.staged === true;
  const now = options.now ?? realTime;
  const version = options.version ?? process.env.LIFE_VERSION ?? "";
  const settingsPath = join(stateDir, "settings.json");
  const instructionsPath = instructionsFileOf(dataDir);
  const storePath = agentServiceStoreOf(stateDir);
  const runAgentMigrate =
    options.runAgentServiceMigrate ?? invokeAgentServiceMigrate;

  const needSettings = needsSettingsMigration(settingsPath);
  const needInstructions = needsInstructionsMigration(instructionsPath);
  const chatMarksPath = chatMarksOf(stateDir);
  const needChatMarks = needsChatMarksConversion(chatMarksPath);
  // A restored backup is converted by the start that follows it.
  const needLiveVoice = !staged && needsLiveVoiceConversion(stateDir);
  // Only an installed host may follow a configured external folder. Never a checkout or staged restore.
  const needNotes =
    !staged && IS_COMPILED_HELPER && !existsSync(notesReceipt(stateDir));
  const needPluginIcons = needsPluginIconConversion(dataDir);
  const storeState = agentServiceStoreStateOf(storePath);
  const needAgentService = storeState === "needs_migration";
  const dailyTodoLimit = readRetiredDailyTodoLimit(settingsPath);
  const spoolHostDir =
    options.machineDir ??
    (options.stateDir === undefined ? MACHINE_DIR : undefined);
  const voiceArchivePath =
    options.voiceArchivePath ??
    (spoolHostDir === undefined
      ? undefined
      : join(spoolHostDir, "voice", "archive.sqlite"));
  const needTwinDeletions = needsComputerTwinDeletionPreservation({
    archivePath: voiceArchivePath,
    dataDir,
    machineDir: spoolHostDir,
    stateDir,
  });
  const pendingCount =
    Number(needSettings) +
    Number(dailyTodoLimit !== undefined) +
    Number(needTwinDeletions) +
    Number(needInstructions) +
    Number(needChatMarks) +
    Number(needLiveVoice) +
    Number(needNotes) +
    Number(needPluginIcons) +
    Number(needAgentService);

  if (
    pendingCount > 0 &&
    (isPathInAppState(settingsPath) ||
      isPathInAppState(storePath) ||
      (!staged && isAppState(stateDir)))
  ) {
    throw new Error(
      "Pending durable migrations belong to Life.app: a checkout never migrates Life.app's live state"
    );
  }

  const journal = staged ? undefined : readActiveRecoveryTransaction(stateDir);
  if (!staged && !journal && hasRecoveryTransactionFile(stateDir)) {
    throw new Error("The host update's journal can't be read, so no write yet");
  }
  const isParked = journal !== undefined && isParkedPhase(journal.phase);
  if (isParked) {
    reportParkedUpdate(journal, stateDir);
  }
  // A parked update has no watcher left, so this start converts like one after an update approved at the computer.
  const active = isParked ? undefined : journal;
  // Never the update's target by default: the previous app, put back, would ask for a boundary that isn't its own.
  const effectiveVersion = version.length > 0 ? version : "0.0.0";
  let coordinated = false;
  let heartbeat: ReturnType<typeof startMigrationHeartbeat> | undefined;

  try {
    if (!staged && active && active.recoveryProtocol >= 2) {
      writeMigrationProgress(
        {
          at: now(),
          attempt: active.id,
          requestWriteBoundary: false,
          stage: "preflight",
          step: 0,
          total: Math.max(pendingCount, 1),
          version: effectiveVersion,
        },
        stateDir
      );
    }

    if (
      hostPlatform.unlocksFromPhone &&
      active &&
      ["installing", "preflight", "validating"].includes(active.phase)
    ) {
      await checkMacLoginMigration();
    }

    // Some stores convert after admission, in their own process (the voice server's database), so an update that stores
    // data differently crosses the boundary even with nothing to convert here.
    if (!staged && (pendingCount > 0 || active?.changesStoredData === true)) {
      const boundary = await requestWriteBoundary({
        ...(options.ackTimeoutMs === undefined
          ? {}
          : {
              pollMs: Math.min(20, options.ackTimeoutMs),
              timeoutMs: options.ackTimeoutMs,
            }),
        now,
        stateDir,
        step: 1,
        total: Math.max(pendingCount, 1),
        version: effectiveVersion,
      });
      coordinated = boundary.coordinated;
      if (boundary.attemptId !== undefined) {
        heartbeat = startMigrationHeartbeat(
          {
            attempt: boundary.attemptId,
            requestWriteBoundary: true,
            stage: "migrating",
            step: 1,
            total: Math.max(pendingCount, 1),
            version: effectiveVersion,
          },
          {
            ...(options.heartbeatMs === undefined
              ? {}
              : { intervalMs: options.heartbeatMs }),
            now,
            stateDir,
          }
        );
      }
    }

    let step = 0;

    // 0. Memory owner: the limit he set is kept and committed as his words before the settings drop it.
    if (dailyTodoLimit !== undefined) {
      await convertDailyTodoLimit({
        commit: !staged,
        daily: dailyTodoLimit,
        dataDir,
        said: readSettingWords(
          "preferences.autoAddDaily",
          dailyTodoLimit,
          stateDir
        ),
      });
      step += 1;
      heartbeat?.update({ step });
    }

    // 0b. Memory owner: preserve Pendant twins of previously deleted computer speech before voice store refolds to v5.
    if (needTwinDeletions) {
      const hasArchive =
        voiceArchivePath !== undefined && existsSync(voiceArchivePath);
      const archiveState = hasArchive
        ? await (options.readArchiveSeq ?? readVoiceArchiveSeq)(
            voiceArchivePath
          )
        : undefined;
      await preserveComputerCallTwinDeletions({
        ...(archiveState === undefined ? {} : { archiveState }),
        archivePath: voiceArchivePath,
        commit: !staged,
        dataDir,
        machineDir: spoolHostDir,
        now,
        stateDir,
      });
      step += 1;
      heartbeat?.update({ step });
    }

    // 1. Settings owner (acquires settings.lock, validates, backs up, writes).
    const settingsRes = migrateSettingsFile(settingsPath, stateDir, { staged });
    if (settingsRes.changed) {
      step += 1;
      heartbeat?.update({ step });
    }
    if (!staged) {
      writeUpdateChecksPolicy(
        settingsRes.settings.updateChecks !== false,
        stateDir,
        now()
      );
      writeConnectorOriginPolicy(
        settingsRes.settings.connector?.off === true
          ? { off: true }
          : { off: false, origin: settingsRes.settings.connector?.origin },
        stateDir,
        now()
      );
    }

    // 2. Memory owner (acquires memory-lock + instruction lock internally, backs up, writes).
    let instructionsMigrated = false;
    if (needInstructions) {
      await convertInstructionsAtStart({
        backupDir: join(stateDir, "instructions-v1-backup"),
        commit: !staged,
        file: instructionsPath,
      });
      instructionsMigrated = true;
      step += 1;
      heartbeat?.update({ step });
    }

    // 3. Messaging owner (in the chat marks' turn, beside a copy).
    if (needChatMarks) {
      await convertChatMarks(chatMarksPath);
      step += 1;
      heartbeat?.update({ step });
    }

    // 3b. Live voice owner (his keys and choices leave the two plugins, beside a copy). Its failure is its own: Life starts.
    if (needLiveVoice) {
      try {
        convertLiveVoicePlugins(stateDir, { now });
      } catch (error) {
        log("run.error", { ...errorOf(error), step: "live-voice-plugins" });
      }
      step += 1;
      heartbeat?.update({ step });
    }
    if (!staged) sweepLiveVoiceBackups(stateDir, now());

    // 3c. Memory owner: cards of the retired live voice plugins keep an icon today's record reads. Its failure is its own.
    if (needPluginIcons) {
      try {
        await convertRetiredPluginIcons({
          commit: !staged,
          dataDir,
          now,
          stateDir,
        });
      } catch (error) {
        log("run.error", { ...errorOf(error), step: "plugin-icons" });
      }
      step += 1;
      heartbeat?.update({ step });
    }

    // 4. Agent service owner (runs store steps + verifies openAgentServiceStore + integrity across CLI boundary).
    let agentServiceMigrated = false;
    if (needAgentService) {
      agentServiceMigrated = await runAgentMigrate({
        staged,
        stateDir,
        storePath,
      });
      step += 1;
      heartbeat?.update({ step });
    }

    if (needNotes) {
      try {
        await convertAgentNotes({
          dataDir,
          lock: serviceLock("agent-service"),
          notes: settingsRes.settings.agentService?.agentsRepo,
          now,
          stateDir,
        });
      } catch {
        // Keep paths, subjects and git diagnostics private. No receipt means retry at the next start.
        log("run.error", {
          step: "agent-notes",
          error: "Agent notes conversion deferred",
        });
      }
      step += 1;
      heartbeat?.update({ step });
    }

    // 5. Remove leftover computer call-recording spools outside checkouts (never touches live APP_MACHINE_DIR from git).
    if (!staged && spoolHostDir !== undefined) {
      removeCallSoundSpools(spoolHostDir);
    }

    if (heartbeat) {
      heartbeat.update({ stage: "verifying", step: Math.max(step, 1) });
    } else if (!staged && active && active.recoveryProtocol >= 2) {
      writeMigrationProgress(
        {
          at: now(),
          attempt: active.id,
          requestWriteBoundary: false,
          stage: "verifying",
          step: 1,
          total: 1,
          version: effectiveVersion,
        },
        stateDir
      );
    }

    return {
      agentServiceMigrated,
      instructionsMigrated,
      settingsMigrated: settingsRes.changed,
      writeBoundaryCoordinated: coordinated,
    };
  } catch (error) {
    if (!staged && active && active.recoveryProtocol >= 2) {
      writeMigrationProgress(
        {
          at: now(),
          attempt: active.id,
          error: errorOf(error).error,
          requestWriteBoundary: coordinated,
          stage: "failed",
          version: effectiveVersion,
        },
        stateDir
      );
    }
    log("run.error", { ...errorOf(error), step: "startup-admission" });
    throw error;
  } finally {
    heartbeat?.stop();
  }
}

/**
 * Runs exclusive machine startup admission serialized by `<stateDir>/host-migrations.lock`.
 * Safe to call concurrently from supervisor (`life admit`) and `life gateway` — the second caller waits on the lock
 * and immediately observes the converged state (or the same failure).
 */
export async function runStartupAdmission(
  options: AdmissionOptions = {}
): Promise<AdmissionResult> {
  const stateDir = options.stateDir ?? LIFE_STATE_DIR;
  const serialized = oneAtATimeAcross(hostMigrationsLockOf(stateDir));
  return await serialized(() => runAdmissionSteps(options));
}

/**
 * Runs supported forward migrations against an isolated staged backup restore directory BEFORE
 * `rehomeRestoredAgentServiceNotes()` and before publishing live directories.
 */
export async function migrateStagedRestore(options: {
  dataDir: string;
  readArchiveSeq?: AdmissionOptions["readArchiveSeq"];
  runAgentServiceMigrate?: AdmissionOptions["runAgentServiceMigrate"];
  stateDir: string;
  voiceArchivePath?: string;
}): Promise<AdmissionResult> {
  return await runAdmissionSteps({
    dataDir: options.dataDir,
    readArchiveSeq: options.readArchiveSeq,
    runAgentServiceMigrate: options.runAgentServiceMigrate,
    staged: true,
    stateDir: options.stateDir,
    voiceArchivePath: options.voiceArchivePath,
  });
}
