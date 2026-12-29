import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { exec, execOk } from "@life/server/src/core/proc";
import { z } from "zod";

import {
  bootAsync,
  bootStatus,
  checkSimulatorCapacity,
  cleanTestingClones,
  clearStatusBar,
  createSimulator,
  findDeviceType,
  grantAllPrivacy,
  overrideStatusBar,
  removeDemoSimulator,
  setAppearance,
  showSoftwareKeyboard,
  uninstall,
} from "../simulator";

// Captures screenshots and the built iPhone `.app` from two git revisions on the same simulator.
// Every subprocess has an explicit timeout and AbortSignal; simulators, worktrees and locks are always released via CleanupStack.

const GIT_TIMEOUT_MS = 120_000;
const XCODEGEN_TIMEOUT_MS = 300_000;
const BUILD_TIMEOUT_MS = 1_800_000;
const TEST_TIMEOUT_MS = 900_000;
const VISUAL_TEST_REL = "apps/ios/LifeE2E/VisualBaselineTests.swift";
const VISUAL_TEST_CLASS = "LifeE2E/VisualBaselineTests";

export const REPO_ROOT = resolve(import.meta.dir, "../../..");

export const CATALOG_ROUTES = [
  "values",
  "blocks",
  "items",
  "thread",
  "asks",
  "messaging",
  "settings",
  "settings-pictures",
] as const;

export const CATALOG_SCREENS: readonly string[] = [
  ...CATALOG_ROUTES.map((route) => `catalog-${route}-light`),
  ...CATALOG_ROUTES.map((route) => `catalog-${route}-dark`),
];

/** Each Settings page `VisualBaselineTests` shoots at its top and its foot. */
function settingsPageScreens(
  prefix: string,
  pages: readonly string[]
): string[] {
  return pages.flatMap((page) => [
    `${prefix}-settings-page-${page}-top`,
    `${prefix}-settings-page-${page}-foot`,
  ]);
}

export const FLOW_SCREENS: readonly string[] = [
  "flow-thread",
  "flow-request",
  "flow-chat-list",
  "flow-chat",
  "flow-search-empty",
  "flow-search-results",
  "flow-settings-home",
  "flow-settings-automation",
  "flow-settings-computer",
  "flow-settings-privacy",
  "flow-onboarding-pairing",
  ...settingsPageScreens("flow", [
    ...[
      "pendant",
      "phone",
      "computer",
      "interruptions",
      "automation",
      "ai-usage",
      "privacy",
    ].flatMap((area) => [area, `${area}-more`, `${area}-defaults`]),
    "security",
    "security-defaults",
  ]),
];

export const duoScreensFor = (poses: readonly string[]): string[] =>
  poses.flatMap((pose) => [
    `duo-${pose}-thread`,
    `duo-${pose}-chat-list`,
    `duo-${pose}-settings-home`,
    ...settingsPageScreens(`duo-${pose}`, [
      "computer",
      "computer-more",
      "privacy",
    ]),
  ]);

/** Exact screen names expected for a capture mode so incomplete captures always fail. */
export const expectedScreensFor = (params: {
  duoPoses: readonly string[];
  only?: "catalog" | "flows";
}): string[] => {
  const screens: string[] = [];
  if (params.only === undefined || params.only === "catalog") {
    screens.push(...CATALOG_SCREENS);
  }
  if (params.only === undefined || params.only === "flows") {
    screens.push(...FLOW_SCREENS);
  }
  if (params.duoPoses.length > 0) {
    screens.push(...duoScreensFor(params.duoPoses));
  }
  return screens.sort((a, b) => a.localeCompare(b));
};

export interface CleanupEntry {
  fn: () => Promise<void> | void;
  label: string;
}

const duoMetaSchema = z.object({
  hasHinge: z.boolean(),
  poses: z.array(z.string()),
});

export const OWNERSHIP_MARKER = ".ios-regression-owned";

/**
 * Verifies `--out` is either new/empty or already owned by this tool (`.ios-regression-owned`),
 * refusing to delete anything under an arbitrary pre-existing directory.
 */
export const prepareOwnedOutputDir = (
  outDir: string
): { baseShots: string; diffsDir: string; headShots: string } => {
  const marker = join(outDir, OWNERSHIP_MARKER);
  if (
    existsSync(outDir) &&
    !existsSync(marker) &&
    readdirSync(outDir).length > 0
  ) {
    throw new Error(
      `Refusing to reuse non-empty output directory ${outDir} without ${OWNERSHIP_MARKER} marker; pass a fresh --out path.`
    );
  }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(marker, "ios-regression\n");
  const baseShots = join(outDir, "shots/base");
  const headShots = join(outDir, "shots/head");
  const diffsDir = join(outDir, "diffs");
  rmSync(baseShots, { force: true, recursive: true });
  rmSync(headShots, { force: true, recursive: true });
  rmSync(diffsDir, { force: true, recursive: true });
  mkdirSync(baseShots, { recursive: true });
  mkdirSync(headShots, { recursive: true });
  mkdirSync(diffsDir, { recursive: true });
  return { baseShots, diffsDir, headShots };
};

/**
 * Race-safe LIFO cleanup stack:
 * - Aborts `signal` immediately when `runAll()` begins so active child processes terminate.
 * - Awaits all `track()`ed in-flight acquisitions before draining so late-registered cleanups always finish before exit.
 * - Any `add()` arriving after draining starts runs immediately and is awaited before `runAll()` resolves.
 */
export class CleanupStack {
  private readonly controller = new AbortController();
  private readonly entries: CleanupEntry[] = [];
  private readonly inFlight = new Set<Promise<void>>();
  private readonly lateCleanups: Promise<void>[] = [];
  private readonly lateErrors: string[] = [];
  private draining = false;
  private running: Promise<string[]> | undefined;

  public get signal(): AbortSignal {
    return this.controller.signal;
  }

  public get isDraining(): boolean {
    return this.draining;
  }

  /** Tracks an in-flight acquisition+registration block so `runAll()` waits for it to settle and its cleanup to finish. */
  public track<T>(work: () => Promise<T>): Promise<T> {
    const promise = work();
    const settled = promise.then(
      () => undefined,
      () => undefined
    );
    this.inFlight.add(settled);
    void settled.finally(() => {
      this.inFlight.delete(settled);
    });
    return promise;
  }

  public add(label: string, fn: () => Promise<void> | void): void {
    if (this.draining) {
      const task = Promise.resolve()
        .then(fn)
        .catch((error: unknown) => {
          this.lateErrors.push(
            `${label}: ${error instanceof Error ? error.message : String(error)}`
          );
        });
      this.lateCleanups.push(task);
      return;
    }
    this.entries.push({ fn, label });
  }

  public runAll(): Promise<string[]> {
    this.draining = true;
    this.controller.abort();
    this.running ??= this.drain();
    return this.running;
  }

  private async drain(): Promise<string[]> {
    const errors: string[] = [];
    // Wait for any in-flight simulator/worktree acquisitions to settle and register their cleanup handlers.
    while (this.inFlight.size > 0) {
      await Promise.all([...this.inFlight]);
    }
    while (this.entries.length > 0) {
      const entry = this.entries.pop();
      if (!entry) {
        continue;
      }
      try {
        await entry.fn();
      } catch (error) {
        errors.push(
          `${entry.label}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    let settledCount = 0;
    while (settledCount < this.lateCleanups.length) {
      const batch = this.lateCleanups.slice(settledCount);
      settledCount = this.lateCleanups.length;
      await Promise.all(batch);
    }
    errors.push(...this.lateErrors);
    return errors;
  }
}

export interface CaptureOptions {
  baseRev: string;
  headRev: string;
  only?: "catalog" | "flows";
  outDir: string;
  skipDuo?: boolean;
}

export interface CapturedSide {
  appPath: string;
  buildMs: number;
  captureMs: number;
  duoCaptureMs: number;
  rev: string;
  shotsDir: string;
}

export interface CaptureResult {
  base: CapturedSide;
  duoCovered: boolean;
  duoNote: string;
  duoPoses: string[];
  duoReduced: boolean;
  head: CapturedSide;
  phoneDeviceType: string;
}

export interface CheckoutHandle {
  checkoutDir: string;
  resolvedRev: string;
}

/** Resolves a git rev (`WORKTREE` uses the current checkout; any other rev gets a detached temporary worktree). */
export const prepareCheckout = async (
  rev: string,
  worktreeDir: string,
  cleanup: CleanupStack,
  repoRoot = REPO_ROOT,
  runOk = execOk
): Promise<CheckoutHandle> => {
  if (rev === "WORKTREE") {
    const sha = (
      await runOk(["git", "rev-parse", "--short", "HEAD"], {
        cwd: repoRoot,
        signal: cleanup.signal,
        timeout: GIT_TIMEOUT_MS,
      })
    ).trim();
    return { checkoutDir: repoRoot, resolvedRev: `${sha} (worktree)` };
  }
  const sha = (
    await runOk(["git", "rev-parse", "--short", rev], {
      cwd: repoRoot,
      signal: cleanup.signal,
      timeout: GIT_TIMEOUT_MS,
    })
  ).trim();
  await cleanup.track(async () => {
    await runOk(["git", "worktree", "add", "--detach", worktreeDir, rev], {
      cwd: repoRoot,
      signal: cleanup.signal,
      timeout: GIT_TIMEOUT_MS,
    });
    cleanup.add(`worktree ${rev}`, async () => {
      await exec(["git", "worktree", "remove", "--force", worktreeDir], {
        cwd: repoRoot,
        timeout: GIT_TIMEOUT_MS,
      });
      rmSync(worktreeDir, { force: true, recursive: true });
    });
  });
  if (cleanup.isDraining) {
    throw new Error(`Aborted after creating worktree for ${rev}`);
  }

  // If the older commit predates VisualBaselineTests.swift, copy only that test file (never app code).
  const targetTest = join(worktreeDir, VISUAL_TEST_REL);
  const currentTest = join(repoRoot, VISUAL_TEST_REL);
  if (!existsSync(targetTest) && existsSync(currentTest)) {
    copyFileSync(currentTest, targetTest);
  }
  return { checkoutDir: worktreeDir, resolvedRev: `${rev} (${sha})` };
};

/** Generates Life.xcodeproj and runs `build-for-testing` for `simulatorUdid`, returning the built `Life.app` path. */
export const buildForCapture = async (
  checkoutDir: string,
  derivedData: string,
  simulatorUdid: string,
  signal?: AbortSignal,
  sourcePackagesDir = join(REPO_ROOT, ".build/SourcePackages")
): Promise<string> => {
  const iosDir = join(checkoutDir, "apps/ios");
  await execOk(["xcodegen", "generate", "--quiet"], {
    cwd: iosDir,
    signal,
    timeout: XCODEGEN_TIMEOUT_MS,
  });
  const packageFlags = existsSync(sourcePackagesDir)
    ? [
        "-clonedSourcePackagesDirPath",
        sourcePackagesDir,
        "-skipPackageUpdates",
        "-onlyUsePackageVersionsFromResolvedFile",
      ]
    : [];
  const res = await exec(
    [
      "xcodebuild",
      "-project",
      "Life.xcodeproj",
      "-scheme",
      "Life",
      "-configuration",
      "Debug",
      "-destination",
      `platform=iOS Simulator,id=${simulatorUdid}`,
      "-derivedDataPath",
      derivedData,
      ...packageFlags,
      "-jobs",
      "8",
      "-skipPackagePluginValidation",
      "build-for-testing",
      "ARCHS=arm64",
      "ONLY_ACTIVE_ARCH=YES",
      "COMPILER_INDEX_STORE_ENABLE=NO",
    ],
    { cwd: iosDir, signal, timeout: BUILD_TIMEOUT_MS }
  );
  if (res.code !== 0) {
    const out = res.stdout + res.stderr;
    const errors = out
      .split("\n")
      .filter((line) => line.includes("error:"))
      .join("\n");
    throw new Error(
      `xcodebuild build-for-testing failed in ${checkoutDir}:\n${errors || out.slice(-2000)}`
    );
  }
  const appPath = join(
    derivedData,
    "Build/Products/Debug-iphonesimulator/Life.app"
  );
  if (!existsSync(appPath)) {
    throw new Error(`Built app missing at ${appPath}`);
  }
  return appPath;
};

/** Runs `VisualBaselineTests` on a booted simulator and writes PNGs into `shotsDir`. */
export const runVisualTest = async (params: {
  checkoutDir: string;
  derivedData: string;
  mode: "duo" | "full";
  only?: "catalog" | "flows";
  resultBundle: string;
  shotsDir: string;
  signal?: AbortSignal;
  simulatorUdid: string;
}): Promise<void> => {
  mkdirSync(params.shotsDir, { recursive: true });
  rmSync(params.resultBundle, { force: true, recursive: true });
  // Wipe the app container between commits so cached reads, badges or TipKit state never leak from base to head.
  await uninstall(params.simulatorUdid).catch(() => undefined);
  await grantAllPrivacy(params.simulatorUdid).catch(() => undefined);
  const env: Record<string, string | undefined> = {
    ...process.env,
    TEST_RUNNER_LIFE_VISUAL_MODE: params.mode,
    TEST_RUNNER_LIFE_VISUAL_OUT: params.shotsDir,
    ...(params.only ? { TEST_RUNNER_LIFE_VISUAL_ONLY: params.only } : {}),
  };
  const res = await exec(
    [
      "xcodebuild",
      "test-without-building",
      "-project",
      "Life.xcodeproj",
      "-scheme",
      "Life",
      "-derivedDataPath",
      params.derivedData,
      "-destination",
      `platform=iOS Simulator,id=${params.simulatorUdid}`,
      "-resultBundlePath",
      params.resultBundle,
      "-parallel-testing-enabled",
      "NO",
      "-collect-test-diagnostics",
      "never",
      "-test-timeouts-enabled",
      "YES",
      "-default-test-execution-time-allowance",
      "600",
      "-only-testing",
      VISUAL_TEST_CLASS,
    ],
    {
      cwd: join(params.checkoutDir, "apps/ios"),
      env,
      signal: params.signal,
      timeout: TEST_TIMEOUT_MS,
    }
  );
  if (res.code !== 0) {
    let summaryText = "";
    if (existsSync(params.resultBundle)) {
      const sumRes = await exec(
        [
          "xcrun",
          "xcresulttool",
          "get",
          "test-results",
          "summary",
          "--path",
          params.resultBundle,
        ],
        { timeout: 30_000 }
      );
      if (sumRes.code === 0 && sumRes.stdout.trim().length > 0) {
        summaryText = sumRes.stdout.trim();
      }
    }
    const captured = existsSync(params.shotsDir)
      ? readdirSync(params.shotsDir)
          .filter((f) => f.endsWith(".png"))
          .sort()
      : [];
    const out = res.stdout + res.stderr;
    throw new Error(
      `VisualBaselineTests (${params.mode}) failed (captured ${captured.length}: ${captured.join(", ")}):\n${summaryText || out.slice(-2500)}`
    );
  }
};

export interface SimulatorDeps {
  bootAsync: (udid: string) => Promise<unknown>;
  bootStatus: (udid: string) => Promise<unknown>;
  checkSimulatorCapacity: () => Promise<unknown>;
  cleanTestingClones: (name: string) => Promise<unknown>;
  clearStatusBar: (udid: string) => Promise<unknown>;
  createSimulator: (name: string, deviceType?: string) => Promise<string>;
  grantAllPrivacy: (udid: string) => Promise<unknown>;
  overrideStatusBar: (udid: string) => Promise<unknown>;
  removeDemoSimulator: (udid: string, ownsBoot: boolean) => Promise<unknown>;
  setAppearance: (
    udid: string,
    appearance: "dark" | "light"
  ) => Promise<unknown>;
  showSoftwareKeyboard: (udid: string) => Promise<unknown>;
}

/** Creates, boots, configures (privacy, appearance, fixed status bar, keyboard) and registers cleanup for one simulator. */
export const acquireSimulator = async (
  name: string,
  deviceType: string,
  cleanup: CleanupStack,
  deps: SimulatorDeps = {
    bootAsync,
    bootStatus,
    checkSimulatorCapacity,
    cleanTestingClones,
    clearStatusBar,
    createSimulator,
    grantAllPrivacy,
    overrideStatusBar,
    removeDemoSimulator,
    setAppearance,
    showSoftwareKeyboard,
  }
): Promise<string> => {
  await deps.checkSimulatorCapacity();
  let ownsBoot = false;
  const udid = await cleanup.track(async () => {
    const created = await deps.createSimulator(name, deviceType);
    cleanup.add(`simulator ${name}`, async () => {
      if (ownsBoot) {
        await deps.clearStatusBar(created).catch(() => undefined);
      }
      await deps.removeDemoSimulator(created, ownsBoot);
      await deps.cleanTestingClones(name).catch(() => undefined);
    });
    return created;
  });
  if (cleanup.isDraining) {
    throw new Error(`Aborted before booting ${name}`);
  }
  await deps.bootAsync(udid);
  ownsBoot = true;
  await deps.bootStatus(udid);
  await deps.grantAllPrivacy(udid);
  await deps.setAppearance(udid, "dark");
  await deps.showSoftwareKeyboard(udid);
  await deps.overrideStatusBar(udid);
  return udid;
};

/** Builds and captures both commits on the same iPhone 18 Pro simulator (and iPhone Duo when available). */
export const captureTwoCommits = async (
  options: CaptureOptions,
  cleanup: CleanupStack
): Promise<CaptureResult> => {
  const phoneType =
    (await findDeviceType("iPhone-18-Pro")) ??
    (await findDeviceType("iPhone-18"));
  if (phoneType === undefined) {
    throw new Error("No iPhone 18 simulator device type in installed Xcode");
  }
  const duoType =
    options.skipDuo === true ? undefined : await findDeviceType("iPhone-Duo");

  const runId = `${process.pid}-${clock().getTime()}`;
  // Always use a uniquely owned temp work directory in os.tmpdir() so we never delete anything pre-existing inside outDir.
  const workRoot = mkdtempSync(join(tmpdir(), "life-ios-regression-work-"));
  cleanup.add("temp work root", () => {
    rmSync(workRoot, { force: true, recursive: true });
  });

  const { baseShots, headShots } = prepareOwnedOutputDir(options.outDir);

  const baseCheckout = await prepareCheckout(
    options.baseRev,
    join(workRoot, "wt-base"),
    cleanup
  );
  const headCheckout = await prepareCheckout(
    options.headRev,
    join(workRoot, "wt-head"),
    cleanup
  );

  const phoneName = `visual-phone-${runId}`;
  const phoneUdid = await acquireSimulator(phoneName, phoneType, cleanup);

  const baseDd = join(workRoot, "dd-base");
  const headDd = join(workRoot, "dd-head");

  const tBaseBuild = performance.now();
  const baseApp = await buildForCapture(
    baseCheckout.checkoutDir,
    baseDd,
    phoneUdid,
    cleanup.signal
  );
  const baseBuildMs = Math.round(performance.now() - tBaseBuild);

  const tBaseCap = performance.now();
  await runVisualTest({
    checkoutDir: baseCheckout.checkoutDir,
    derivedData: baseDd,
    mode: "full",
    only: options.only,
    resultBundle: join(workRoot, "base-phone.xcresult"),
    shotsDir: baseShots,
    signal: cleanup.signal,
    simulatorUdid: phoneUdid,
  });
  const baseCaptureMs = Math.round(performance.now() - tBaseCap);

  const tHeadBuild = performance.now();
  const headApp = await buildForCapture(
    headCheckout.checkoutDir,
    headDd,
    phoneUdid,
    cleanup.signal
  );
  const headBuildMs = Math.round(performance.now() - tHeadBuild);

  const tHeadCap = performance.now();
  await runVisualTest({
    checkoutDir: headCheckout.checkoutDir,
    derivedData: headDd,
    mode: "full",
    only: options.only,
    resultBundle: join(workRoot, "head-phone.xcresult"),
    shotsDir: headShots,
    signal: cleanup.signal,
    simulatorUdid: phoneUdid,
  });
  const headCaptureMs = Math.round(performance.now() - tHeadCap);

  // Release the iPhone 18 simulator before booting Duo to keep simulator count low.
  await clearStatusBar(phoneUdid).catch(() => undefined);
  await removeDemoSimulator(phoneUdid, true);

  let duoCovered = false;
  let duoReduced = true;
  let duoNote =
    options.skipDuo === true
      ? "Skipped (--skip-duo)."
      : "iPhone Duo device type not available in installed Xcode.";
  let duoPoses: string[] = [];
  let baseDuoMs = 0;
  let headDuoMs = 0;

  if (duoType !== undefined) {
    const duoName = `visual-duo-${runId}`;
    const duoUdid = await acquireSimulator(duoName, duoType, cleanup);

    const tBaseDuo = performance.now();
    await runVisualTest({
      checkoutDir: baseCheckout.checkoutDir,
      derivedData: baseDd,
      mode: "duo",
      resultBundle: join(workRoot, "base-duo.xcresult"),
      shotsDir: baseShots,
      signal: cleanup.signal,
      simulatorUdid: duoUdid,
    });
    baseDuoMs = Math.round(performance.now() - tBaseDuo);

    const tHeadDuo = performance.now();
    await runVisualTest({
      checkoutDir: headCheckout.checkoutDir,
      derivedData: headDd,
      mode: "duo",
      resultBundle: join(workRoot, "head-duo.xcresult"),
      shotsDir: headShots,
      signal: cleanup.signal,
      simulatorUdid: duoUdid,
    });
    headDuoMs = Math.round(performance.now() - tHeadDuo);

    const metaPath = join(headShots, "duo-meta.json");
    if (existsSync(metaPath)) {
      const meta = duoMetaSchema.parse(await Bun.file(metaPath).json());
      duoPoses = meta.poses;
      duoCovered = true;
      duoReduced = !meta.hasHinge;
      duoNote = meta.hasHinge
        ? `Covered poses: ${meta.poses.join(", ")}.`
        : "Folded pose only (installed Xcode lacks XCUIHinge for open-sideways / open-upright).";
    } else {
      duoPoses = ["folded"];
      duoCovered = true;
      duoReduced = true;
      duoNote = "Covered iPhone Duo (pose metadata absent).";
    }
  }

  return {
    base: {
      appPath: baseApp,
      buildMs: baseBuildMs,
      captureMs: baseCaptureMs,
      duoCaptureMs: baseDuoMs,
      rev: baseCheckout.resolvedRev,
      shotsDir: baseShots,
    },
    duoCovered,
    duoNote,
    duoPoses,
    duoReduced,
    head: {
      appPath: headApp,
      buildMs: headBuildMs,
      captureMs: headCaptureMs,
      duoCaptureMs: headDuoMs,
      rev: headCheckout.resolvedRev,
      shotsDir: headShots,
    },
    phoneDeviceType: phoneType,
  };
};
