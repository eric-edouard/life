// The iPhone app on TestFlight: archived, dSYM-verified, exported, and delivered to the app's internal Pilots group
// via `asc` with a durable attempted receipt pinned before upload and ASC confirmation/reconciliation.
// Manual usage:
//   bun scripts/release/testflight.ts [--notes "what to test"] [--force]
// It adds no testers and targets only the internal group "Pilots" (no external beta or beta app review).
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { clock, SECOND } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";
import { exec, execOk } from "@life/server/src/core/proc";

import { inHeavyLane } from "../gates/heavy-lane";
import { maskCredentials } from "../gates/scrub-check";
import { parseScriptArgs, withScratchDir } from "../shared/script-cli";
import { archive, verifyAppSymbols } from "./dsyms";
import {
  LAUNCH_FAILED_EXIT,
  LAUNCH_UNAVAILABLE_EXIT,
  LaunchCheckFailed,
  LaunchCheckUnavailable,
} from "./phone-launch-check";
import { latestMergedVersionTagOf, releaseVersionOf } from "./release-version";
import { checkLaunchAway } from "./testflight-launch-check";
import type {
  AscRunner,
  ConfirmedDelivery,
  ManualAttempt,
  PilotsTarget,
  TestFlightState,
} from "./testflight-state";
import {
  appendConfirmedDelivery,
  claimTestFlight,
  defaultAscRunner,
  knownBuildNumbersOf,
  listAscBuilds,
  PILOTS_GROUP_NAME,
  pickPinnedBuildNumber,
  readIosProjectConfig,
  readTestFlightState,
  finishPilotsDelivery,
  RELEASE_DIR_NAME,
  RELEASE_TIMEOUT,
  resolvePilotsTarget,
  upsertManualAttempt,
  writeTestFlightState,
} from "./testflight-state";

const ROOT = join(import.meta.dir, "../..");
/** Covers archive (30 m) + simulator launch gate (20 m build + boot/launch) + signing/export. */
const IPA_LIMIT: number = 3 * RELEASE_TIMEOUT;

interface BuildAndPublishOptions {
  beforeUpload: () => Promise<void>;
  buildNumber: string;
  commit: string;
  developmentTeam: string;
  marketingVersion: string;
  notes?: string;
  runAsc?: AscRunner;
  scriptRoot?: string;
  sourceDir: string;
  target: PilotsTarget;
}

const childBundlesIn = async (
  dir: string,
  suffix: string
): Promise<string[]> => {
  try {
    const entries = await readdir(dir);
    return entries
      .filter((entry) => entry.endsWith(suffix))
      .map((entry) => join(dir, entry));
  } catch {
    return [];
  }
};

/** Verifies `CFBundleShortVersionString` in the archived app and every embedded extension/Watch bundle before upload. */
const verifyArchiveMarketingVersion = async (
  archivePath: string,
  expectedVersion: string
): Promise<void> => {
  const expected = releaseVersionOf(expectedVersion).full;
  const appPath = join(archivePath, "Products/Applications/Life.app");
  const bundles = [
    appPath,
    ...(await childBundlesIn(join(appPath, "PlugIns"), ".appex")),
  ];
  const watchApps = await childBundlesIn(join(appPath, "Watch"), ".app");
  for (const watchApp of watchApps) {
    bundles.push(
      watchApp,
      ...(await childBundlesIn(join(watchApp, "PlugIns"), ".appex"))
    );
  }
  for (const bundle of bundles) {
    const plist = join(bundle, "Info.plist");
    const actual = (
      await execOk([
        "plutil",
        "-extract",
        "CFBundleShortVersionString",
        "raw",
        "-o",
        "-",
        plist,
      ])
    ).trim();
    if (actual !== expected) {
      throw new Error(
        `Archived ${plist} has CFBundleShortVersionString "${actual}", expected "${expected}"`
      );
    }
  }
};

/**
 * Uploads the IPA, then checks Apple until the build is in Pilots, has failed, or 30 minutes pass. `asc publish --ipa`
 * can't do this wait: it compares build numbers as text, and Apple drops the leading zero of one pinned before 10:00
 * UTC, so it held the release lane until its timeout. The caller's own check decides the outcome.
 */
const uploadToPilots = async (
  runAsc: AscRunner,
  upload: Parameters<typeof finishPilotsDelivery>[1] & { ipaPath: string },
  pollEvery = 30 * SECOND
): Promise<void> => {
  const { ipaPath, ...target } = upload;
  await runAsc(
    [
      "builds",
      "upload",
      "--app",
      target.appId,
      "--ipa",
      ipaPath,
      "--build-number",
      target.buildNumber,
    ],
    RELEASE_TIMEOUT
  );
  for (let waited = 0; waited < RELEASE_TIMEOUT; waited += pollEvery) {
    // A failed read is no answer: the bytes are at Apple, so look again.
    const seen = await finishPilotsDelivery(runAsc, target).catch(
      () => undefined
    );
    if (seen?.outcome === "confirmed" || seen?.outcome === "failed") return;
    await Bun.sleep(pollEvery);
  }
};

/**
 * Runs the launch gate through the compile command when it is set, unlocks distribution signing, archives `sourceDir` unsigned (`testflight-ipa.ts`), retains & verifies dSYMs
 * against `commit`, exports a signed IPA, invokes `beforeUpload` for the durable attempted receipt, then publishes to Pilots.
 */
const archiveExportAndPublish = async (
  options: BuildAndPublishOptions
): Promise<void> => {
  const runAsc = options.runAsc ?? defaultAscRunner;
  const scriptRoot = options.scriptRoot ?? ROOT;
  const isLaunchChecked = await checkLaunchAway(
    options.sourceDir,
    options.commit
  );

  // Unlocked here, before the export signs: a locked signing keychain makes codesign ask the owner for its password.
  await execOk(
    [
      "bun",
      join(scriptRoot, "scripts/release/ota-signing.ts"),
      options.developmentTeam,
    ],
    { cwd: scriptRoot, timeout: RELEASE_TIMEOUT }
  );
  await withScratchDir("life-testflight-", async (tmp) => {
    const archivePath = join(tmp, "Life.xcarchive");
    const ipaPath = join(tmp, "Life.ipa");
    const marketingVersion = releaseVersionOf(options.marketingVersion).full;

    // Two commands of this checkout: they compile the pinned source tree and sign with its own entitlements.
    const ipaCommand = async (action: "archive" | "export"): Promise<void> => {
      const result = await exec(
        [
          "bun",
          join(scriptRoot, "scripts/release/testflight-ipa.ts"),
          action,
          "--source",
          options.sourceDir,
          "--out",
          tmp,
          "--build",
          options.buildNumber,
          "--marketing",
          marketingVersion,
          ...(isLaunchChecked && action === "archive"
            ? ["--launch-checked", options.commit]
            : []),
        ],
        { cwd: scriptRoot, timeout: IPA_LIMIT }
      );
      if (result.code === 0) {
        // The chat speed result is in here, or that there was none.
        process.stdout.write(result.stdout);
        process.stderr.write(result.stderr);
        return;
      }
      const detail =
        result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`;
      if (result.code === LAUNCH_UNAVAILABLE_EXIT) {
        throw new LaunchCheckUnavailable(detail);
      }
      if (result.code === LAUNCH_FAILED_EXIT) {
        throw new LaunchCheckFailed(detail);
      }
      throw new Error(`testflight-ipa ${action} failed: ${detail}`);
    };
    await ipaCommand("archive");
    await verifyArchiveMarketingVersion(archivePath, marketingVersion);
    // Retain symbols before anything can leave this machine, even if publication later times out.
    const kept = await archive(
      join(archivePath, "dSYMs"),
      "*.dSYM",
      options.commit
    );
    await verifyAppSymbols(
      join(archivePath, "Products/Applications/Life.app/Life"),
      kept.binaries
    );
    await ipaCommand("export");

    // Durable attempted receipt with pinned build number is written strictly before any bytes upload to ASC.
    await options.beforeUpload();

    await uploadToPilots(runAsc, {
      appId: options.target.appId,
      buildNumber: options.buildNumber,
      groupId: options.target.groupId,
      ipaPath,
      notes: options.notes,
    });
  });
};

const manualStateDirOf = (): string => {
  const override = Bun.env.LIFE_TESTFLIGHT_STATE_DIR?.trim();
  if (override !== undefined && override !== "") {
    return override;
  }
  const common = gitOut(ROOT, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  return join(common, RELEASE_DIR_NAME);
};

const checkManualDuplicateGuard = async (
  stateDir: string,
  state: TestFlightState,
  commit: string,
  isClean: boolean,
  force: boolean
): Promise<TestFlightState> => {
  if (!isClean || force) {
    return state;
  }
  const existingConfirmed = state.confirmed.find(
    (entry) => entry.commit === commit
  );
  if (existingConfirmed !== undefined) {
    throw new Error(
      `Commit ${commit.slice(0, 7)} was already delivered to ${PILOTS_GROUP_NAME} (build ${existingConfirmed.buildNumber}); pass --force to upload another build`
    );
  }
  const activeAuto =
    state.attempt?.commit === commit &&
    (state.attempt.status === "uploading" ||
      state.attempt.status === "uncertain")
      ? state.attempt
      : undefined;
  if (activeAuto !== undefined) {
    throw new Error(
      `Commit ${commit.slice(0, 7)} already has an unsettled automated TestFlight upload (build ${activeAuto.buildNumber ?? "pending"}); wait for reconciliation first`
    );
  }
  const activeManual = state.manualAttempts.find(
    (entry) =>
      entry.commit === commit &&
      !entry.dirty &&
      (entry.status === "uploading" || entry.status === "uncertain")
  );
  if (activeManual === undefined) {
    return state;
  }
  const reconciled = await finishPilotsDelivery(defaultAscRunner, {
    appId: activeManual.appId,
    buildNumber: activeManual.buildNumber,
    groupId: activeManual.groupId,
    notes: activeManual.notes,
  });
  const now = clock().toISOString();
  if (reconciled.outcome === "confirmed") {
    const confirmedEntry: ConfirmedDelivery = {
      appId: activeManual.appId,
      buildId: reconciled.buildId,
      buildNumber: activeManual.buildNumber,
      commit,
      confirmedAt: now,
      groupId: activeManual.groupId,
      groupName: PILOTS_GROUP_NAME,
      source: "manual",
    };
    await writeTestFlightState(stateDir, {
      ...state,
      confirmed: appendConfirmedDelivery(state.confirmed, confirmedEntry),
      manualAttempts: upsertManualAttempt(state.manualAttempts, {
        ...activeManual,
        buildId: reconciled.buildId,
        status: "confirmed",
        updatedAt: now,
      }),
    });
    throw new Error(
      `Commit ${commit.slice(0, 7)} was already delivered to ${PILOTS_GROUP_NAME} (reconciled build ${activeManual.buildNumber}); pass --force to upload another build`
    );
  }
  if (
    reconciled.outcome === "processing" ||
    reconciled.outcome === "valid-not-in-group"
  ) {
    throw new Error(
      `Manual TestFlight build ${activeManual.buildNumber} for ${commit.slice(0, 7)} is already on ASC (${reconciled.outcome}); refusing blind duplicate upload`
    );
  }
  await writeTestFlightState(stateDir, {
    ...state,
    manualAttempts: upsertManualAttempt(state.manualAttempts, {
      ...activeManual,
      error: maskCredentials(reconciled.detail),
      status: "failed",
      updatedAt: now,
    }),
  });
  throw new Error(
    `Previous manual TestFlight upload ${activeManual.buildNumber} for ${commit.slice(0, 7)} did not complete (${reconciled.detail}); pass --force to upload a fresh build`
  );
};

const runManualCli = async (): Promise<void> => {
  const {
    values: { force, notes },
  } = parseScriptArgs({
    options: {
      force: { type: "boolean" },
      notes: { type: "string" },
    },
    usage:
      'usage: bun scripts/release/testflight.ts [--notes "what to test"] [--force]',
  });

  // An owner-facing build: the release lane.
  await inHeavyLane("release");

  const commit = gitOut(ROOT, ["rev-parse", "HEAD"]);
  const isClean = gitOut(ROOT, ["status", "--porcelain"]) === "";
  const stateDir = manualStateDirOf();
  using claim = await claimTestFlight(stateDir);
  if (claim === null) throw new Error("Another TestFlight delivery is active");
  let state = await checkManualDuplicateGuard(
    stateDir,
    await readTestFlightState(stateDir),
    commit,
    isClean,
    force === true
  );

  const projectConfig = await readIosProjectConfig(ROOT);
  const target = await resolvePilotsTarget(
    defaultAscRunner,
    projectConfig.bundleId
  );
  const existingBuilds = await listAscBuilds(defaultAscRunner, target.appId);
  const usedNumbers = knownBuildNumbersOf(state);
  for (const existing of existingBuilds) {
    usedNumbers.add(existing.version);
  }
  const build = pickPinnedBuildNumber(clock(), usedNumbers);
  const startedAt = clock().toISOString();

  const manualReceipt: ManualAttempt = {
    appId: target.appId,
    buildNumber: build,
    commit,
    dirty: !isClean,
    groupId: target.groupId,
    groupName: PILOTS_GROUP_NAME,
    startedAt,
    notes,
    status: "uploading",
    updatedAt: startedAt,
  };

  const uploadState = { started: false };
  try {
    await archiveExportAndPublish({
      beforeUpload: async (): Promise<void> => {
        uploadState.started = true;
        state = {
          ...state,
          manualAttempts: upsertManualAttempt(
            state.manualAttempts,
            manualReceipt
          ),
        };
        await writeTestFlightState(stateDir, state);
      },
      buildNumber: build,
      commit,
      developmentTeam: projectConfig.developmentTeam,
      marketingVersion: latestMergedVersionTagOf(ROOT),
      notes,
      sourceDir: ROOT,
      target,
    });
  } catch (error: unknown) {
    if (uploadState.started) {
      const updatedAt = clock().toISOString();
      const masked = maskCredentials(
        error instanceof Error ? error.message : String(error)
      );
      await writeTestFlightState(stateDir, {
        ...state,
        manualAttempts: upsertManualAttempt(state.manualAttempts, {
          ...manualReceipt,
          error: masked,
          status: "uncertain",
          updatedAt,
        }),
      });
    }
    throw error;
  }

  const confirmedAt = clock().toISOString();
  const verification = await finishPilotsDelivery(defaultAscRunner, {
    appId: target.appId,
    buildNumber: build,
    groupId: target.groupId,
    notes,
  });
  if (verification.outcome !== "confirmed") {
    const detail =
      verification.outcome === "valid-not-in-group"
        ? `ASC build ${build} (${verification.buildId}) is VALID but not in ${PILOTS_GROUP_NAME}`
        : verification.detail;
    await writeTestFlightState(stateDir, {
      ...state,
      manualAttempts: upsertManualAttempt(state.manualAttempts, {
        ...manualReceipt,
        buildId: "buildId" in verification ? verification.buildId : undefined,
        error: maskCredentials(detail),
        status: "uncertain",
        updatedAt: confirmedAt,
      }),
    });
    throw new Error(
      `TestFlight upload ${build} could not be confirmed in ${PILOTS_GROUP_NAME}: ${detail}`
    );
  }

  const confirmedEntry: ConfirmedDelivery = {
    appId: target.appId,
    buildId: verification.buildId,
    buildNumber: build,
    commit,
    confirmedAt,
    groupId: target.groupId,
    groupName: PILOTS_GROUP_NAME,
    source: "manual",
  };
  await writeTestFlightState(stateDir, {
    ...state,
    confirmed: isClean
      ? appendConfirmedDelivery(state.confirmed, confirmedEntry)
      : state.confirmed,
    manualAttempts: upsertManualAttempt(state.manualAttempts, {
      ...manualReceipt,
      buildId: verification.buildId,
      status: "confirmed",
      updatedAt: confirmedAt,
    }),
  });
  process.stdout.write(
    `${target.appName} ${build} is on TestFlight, group ${target.groupName}.\n`
  );
};

if (import.meta.main) {
  await runManualCli();
}

export type { BuildAndPublishOptions };
export { archiveExportAndPublish, uploadToPilots };
