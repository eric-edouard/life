import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { clock } from "@life/server/src/core/clock";

import { inHeavyLane } from "../../gates/heavy-lane";
import { parseScriptArgs } from "../../shared/script-cli";
import { diffBuiltApps, formatAppDiff, inspectBuiltApp } from "./built-app";
import {
  CleanupStack,
  captureTwoCommits,
  expectedScreensFor,
  OWNERSHIP_MARKER,
} from "./capture";
import type { MaskRect } from "./pictures";
import { diffPngs } from "./pictures";
import type { ScreenComparison } from "./report";
import { writeRegressionReport } from "./report";

// One entry command comparing two commits of the iPhone app:
// 1. Pixels of `-catalog` (light & dark) + main LifeE2E flow screens (iPhone 18 Pro + iPhone Duo poses)
// 2. Built `.app` structure (Info.plist, entitlements, PlugIns, Watch app, linked frameworks)
// Usage: `bun run ios:regression [--base origin/main] [--head WORKTREE] [--out /tmp/...] [--skip-duo] [--skip-app-diff]`

/**
 * Per-channel delta tolerance (out of 255) to ignore Metal/Liquid Glass 1–2/255 GPU dithering
 * observed on main-vs-main captures; any real layout/colour regression has delta >> 2.
 */
export const GLASS_DITHER_TOLERANCE = 2;

/** Narrow, named masks for genuine non-deterministic animation frames observed on main-vs-main runs. */
export const KNOWN_MASKS: Record<string, MaskRect[]> = {
  "catalog-blocks-dark": [
    {
      height: 46,
      reason: "Animated isBusy Spinner in PillStyle catalog sample",
      width: 39,
      x: 195,
      y: 1138,
    },
    {
      height: 35,
      reason: "Animated Spinner in StillRing catalog sample",
      width: 33,
      x: 577,
      y: 1431,
    },
  ],
  "catalog-blocks-light": [
    {
      height: 46,
      reason: "Animated isBusy Spinner in PillStyle catalog sample",
      width: 39,
      x: 195,
      y: 1138,
    },
    {
      height: 39,
      reason: "Animated Spinner in StillRing catalog sample",
      width: 33,
      x: 577,
      y: 1431,
    },
  ],
  "catalog-items-dark": [
    {
      height: 44,
      reason: "Animated Spinner in ThreadItemRow catalog sample",
      width: 38,
      x: 213,
      y: 2130,
    },
  ],
  "catalog-items-light": [
    {
      height: 44,
      reason: "Animated Spinner in ThreadItemRow catalog sample",
      width: 38,
      x: 213,
      y: 2130,
    },
  ],
  "catalog-settings-dark": [
    {
      height: 27,
      reason: "Animated Spinner in SettingsBlock catalog sample",
      width: 35,
      x: 397,
      y: 562,
    },
  ],
  "catalog-settings-light": [
    {
      height: 27,
      reason: "Animated Spinner in SettingsBlock catalog sample",
      width: 35,
      x: 397,
      y: 562,
    },
  ],
  "duo-open-sideways-chat-list": [
    {
      height: 735,
      reason: "iPhone Duo sideways system home indicator fade",
      width: 15,
      x: 1968,
      y: 1059,
    },
  ],
  "duo-open-sideways-settings-home": [
    {
      height: 735,
      reason: "iPhone Duo sideways system home indicator fade",
      width: 15,
      x: 1968,
      y: 1059,
    },
    {
      height: 196,
      reason: "iPhone Duo sideways bottom-right glass fade (delta <= 11)",
      width: 86,
      x: 1879,
      y: 2557,
    },
  ],
  "duo-open-sideways-thread": [
    {
      height: 735,
      reason: "iPhone Duo sideways system home indicator fade",
      width: 15,
      x: 1968,
      y: 1059,
    },
  ],
  "duo-open-upright-chat-list": [
    {
      height: 15,
      reason: "iPhone Duo upright system home indicator fade",
      width: 717,
      x: 645,
      y: 2814,
    },
  ],
  "duo-open-upright-thread": [
    {
      height: 15,
      reason: "iPhone Duo upright system home indicator fade",
      width: 717,
      x: 645,
      y: 2814,
    },
  ],
};

const NOT_COVERED = [
  "Motion, swipe-back physics, keyboard animation, and scroll inertia (covered by LifeE2E flows).",
  "Real hardware features: Hey Life wake word, pendant Bluetooth reconnect, dictation, Lock Screen notifications, Watch hardware, Siri.",
  "Areas without E2E scenarios yet: ComputerScreen, ConnectedLives, Export, Health, LiveActivity, Widgets.",
];

/** Compares every PNG in `baseDir` against `headDir`, failing on any expected screen missing on base, head, or both. */
export const comparePictureDirs = (
  baseDir: string,
  headDir: string,
  diffsDir: string,
  masksByScreen: Record<string, MaskRect[]> = KNOWN_MASKS,
  channelTolerance = 0,
  expectedScreens?: readonly string[]
): ScreenComparison[] => {
  const owned =
    existsSync(join(diffsDir, OWNERSHIP_MARKER)) ||
    existsSync(join(dirname(diffsDir), OWNERSHIP_MARKER));
  if (existsSync(diffsDir) && !owned && readdirSync(diffsDir).length > 0) {
    throw new Error(
      `Refusing to clear non-empty diffs directory ${diffsDir} without ${OWNERSHIP_MARKER} marker.`
    );
  }
  rmSync(diffsDir, { force: true, recursive: true });
  mkdirSync(diffsDir, { recursive: true });
  const baseFiles = new Set(
    readdirSync(baseDir).filter((f) => f.endsWith(".png"))
  );
  const headFiles = new Set(
    readdirSync(headDir).filter((f) => f.endsWith(".png"))
  );
  const expectedFiles = (expectedScreens ?? []).map((name) => `${name}.png`);
  const allNames = [
    ...new Set([...baseFiles, ...headFiles, ...expectedFiles]),
  ].sort((a, b) => a.localeCompare(b));
  const results: ScreenComparison[] = [];

  for (const file of allNames) {
    const name = file.replace(/\.png$/u, "");
    const masks = masksByScreen[name] ?? [];
    const inBase = baseFiles.has(file);
    const inHead = headFiles.has(file);
    if (!(inBase || inHead)) {
      results.push({
        diffPixels: 0,
        equal: false,
        masks,
        maxChannelDelta: 255,
        missingOn: "both",
        name,
        sizeChanged: false,
        totalPixels: 0,
      });
      continue;
    }
    if (!inBase) {
      results.push({
        afterRel: `shots/head/${file}`,
        diffPixels: 0,
        equal: false,
        masks,
        maxChannelDelta: 255,
        missingOn: "base",
        name,
        sizeChanged: false,
        totalPixels: 0,
      });
      continue;
    }
    if (!inHead) {
      results.push({
        beforeRel: `shots/base/${file}`,
        diffPixels: 0,
        equal: false,
        masks,
        maxChannelDelta: 255,
        missingOn: "head",
        name,
        sizeChanged: false,
        totalPixels: 0,
      });
      continue;
    }
    const diff = diffPngs(
      new Uint8Array(readFileSync(join(baseDir, file))),
      new Uint8Array(readFileSync(join(headDir, file))),
      masks,
      channelTolerance
    );
    let diffRel: string | undefined;
    if (diff.diffPng) {
      writeFileSync(join(diffsDir, file), diff.diffPng);
      diffRel = `diffs/${file}`;
    }
    results.push({
      afterRel: `shots/head/${file}`,
      beforeRel: `shots/base/${file}`,
      diffBounds: diff.diffBounds,
      diffPixels: diff.diffPixels,
      diffRel,
      equal: diff.equal,
      masks,
      maxChannelDelta: diff.maxChannelDelta,
      name,
      sizeChanged: diff.sizeChanged,
      totalPixels: diff.totalPixels,
    });
  }
  return results;
};

if (import.meta.main) {
  const parsed = parseScriptArgs({
    options: {
      base: { default: "origin/main", type: "string" },
      head: { default: "WORKTREE", type: "string" },
      only: { type: "string" },
      out: { type: "string" },
      "skip-app-diff": { default: false, type: "boolean" },
      "skip-duo": { default: false, type: "boolean" },
    },
    usage:
      "Usage: bun run ios:regression [--base <rev>] [--head <rev|WORKTREE>] [--out <dir>] [--only catalog|flows] [--skip-duo] [--skip-app-diff]",
  });

  const only = parsed.values.only;
  if (only !== undefined && only !== "catalog" && only !== "flows") {
    process.stderr.write("--only must be 'catalog' or 'flows'\n");
    process.exit(2);
  }

  if (process.env.CI !== "true") {
    await inHeavyLane("sim");
  }

  const outDir =
    parsed.values.out ??
    `/tmp/life-ios-regression-${clock().toISOString().replaceAll(/[:.]/gu, "-")}`;
  mkdirSync(outDir, { recursive: true });

  const cleanup = new CleanupStack();
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const) {
    process.on(signal, () => {
      void cleanup
        .runAll()
        .catch(() => undefined)
        .finally(() => process.exit(code));
    });
  }

  const totalStart = performance.now();
  let exitCode = 1;
  try {
    const captured = await captureTwoCommits(
      {
        baseRev: parsed.values.base,
        headRev: parsed.values.head,
        only,
        outDir,
        skipDuo: Boolean(parsed.values["skip-duo"]),
      },
      cleanup
    );

    const expectedScreens = expectedScreensFor({
      duoPoses: captured.duoPoses,
      only,
    });
    const tDiff = performance.now();
    const screens = comparePictureDirs(
      captured.base.shotsDir,
      captured.head.shotsDir,
      join(outDir, "diffs"),
      KNOWN_MASKS,
      GLASS_DITHER_TOLERANCE,
      expectedScreens
    );
    const pictureDiffMs = Math.round(performance.now() - tDiff);

    const appDiffSkipped = Boolean(parsed.values["skip-app-diff"]);
    const tApp = performance.now();
    const appDiffs = appDiffSkipped
      ? []
      : diffBuiltApps(
          await inspectBuiltApp(captured.base.appPath),
          await inspectBuiltApp(captured.head.appPath)
        );
    const appDiffMs = Math.round(performance.now() - tApp);

    const totalMs = Math.round(performance.now() - totalStart);
    const { htmlPath, mdPath } = writeRegressionReport({
      appDiffs,
      appDiffSkipped,
      baseLabel: captured.base.rev,
      duoNote: captured.duoNote,
      duoReduced: captured.duoReduced,
      headLabel: captured.head.rev,
      notCovered: NOT_COVERED,
      outDir,
      phoneDeviceType: captured.phoneDeviceType,
      screens,
      timings: {
        "Base build": captured.base.buildMs,
        "Base phone capture": captured.base.captureMs,
        ...(captured.base.duoCaptureMs > 0
          ? { "Base Duo capture": captured.base.duoCaptureMs }
          : {}),
        "Head build": captured.head.buildMs,
        "Head phone capture": captured.head.captureMs,
        ...(captured.head.duoCaptureMs > 0
          ? { "Head Duo capture": captured.head.duoCaptureMs }
          : {}),
        "Picture comparison": pictureDiffMs,
        "Built-app comparison": appDiffMs,
        Total: totalMs,
      },
    });

    const differing = screens.filter((s) => !s.equal);
    process.stdout.write(
      `Compared ${screens.length} screens (${differing.length} differing) and built app (${appDiffs.length} differing) in ${(totalMs / 1000).toFixed(1)}s\n`
    );
    if (appDiffs.length > 0) {
      process.stdout.write(`${formatAppDiff(appDiffs)}\n`);
    }
    for (const s of differing) {
      process.stdout.write(
        `- [Picture] ${s.name}: ${s.missingOn ? `missing on ${s.missingOn}` : `${s.diffPixels} px differ`}\n`
      );
    }
    process.stdout.write(`Report: ${mdPath}\n`);
    if (existsSync(htmlPath)) {
      process.stdout.write(`Visual HTML: ${htmlPath}\n`);
    }
    exitCode = differing.length === 0 && appDiffs.length === 0 ? 0 : 1;
  } finally {
    const cleanupErrors = await cleanup.runAll();
    for (const err of cleanupErrors) {
      process.stderr.write(`cleanup warning: ${err}\n`);
    }
  }
  process.exit(exitCode);
}
