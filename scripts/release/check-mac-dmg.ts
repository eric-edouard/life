import { existsSync, lstatSync, readlinkSync } from "node:fs";
import { delimiter, join } from "node:path";

import { MIN, realTime } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";

import { createCleanEnv } from "../e2e/clean-env";
import {
  pickFreePortBlock,
  runPackagedOnboarding,
} from "../e2e/packaged-onboarding";
import { parseScriptArgs, withScratchDir } from "../shared/script-cli";
import { finderLayout } from "./finder-layout";

// Release DMG gate (M5): mounts the exact signed/notarized `Life-<version>.dmg` read-only without modifying it,
// verifies `/Applications` symlink, signature/Gatekeeper/stapled ticket on both the DMG and copied `Life.app`,
// runs the genuine zero-fake packaged onboarding suite (`packaged-onboarding.ts`) against `Contents/Helpers/life`
// under hostile clean-env, and verifies `Contents/MacOS/Life` stays alive for a bounded 15-second launch smoke.

const run = (cmd: string[]) => execOk(cmd, { timeout: 10 * MIN });

/** Parses the first `<key>mount-point</key><string>...</string>` from `hdiutil attach -plist` output. */
export function parseHdiutilMountPoint(plistXml: string): string {
  const match =
    /<key>mount-point<\/key>\s*<string>(?<mount>[^<]+)<\/string>/u.exec(
      plistXml
    );
  const mount = match?.groups?.mount?.trim();
  if (mount === undefined || mount === "") {
    throw new Error("hdiutil attach plist contained no mount-point");
  }
  return mount;
}

/** Verifies the mounted DMG contains `Life.app` and an `/Applications` symlink. */
export function verifyDmgVolumeLayout(mountDir: string): {
  appPath: string;
  applicationsTarget: string;
} {
  const appPath = join(mountDir, "Life.app");
  if (!existsSync(appPath)) {
    throw new Error(`mounted DMG at ${mountDir} has no Life.app`);
  }
  const appsLink = join(mountDir, "Applications");
  if (!existsSync(appsLink) && !lstatSafe(appsLink)) {
    throw new Error(`mounted DMG at ${mountDir} has no Applications symlink`);
  }
  const stat = lstatSync(appsLink);
  if (!stat.isSymbolicLink()) {
    throw new Error(`mounted DMG Applications entry is not a symlink`);
  }
  const target = readlinkSync(appsLink);
  if (target !== "/Applications") {
    throw new Error(
      `mounted DMG Applications symlink points to ${target}, expected /Applications`
    );
  }
  return { appPath, applicationsTarget: target };
}

function lstatSafe(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Detaches a mounted DMG volume cleanly, falling back to `-force` if Finder/Spotlight briefly holds it. */
export async function detachDmg(mountDir: string): Promise<void> {
  try {
    await run(["hdiutil", "detach", mountDir]);
  } catch {
    await run(["hdiutil", "detach", "-force", mountDir]);
  }
}

const MAX_LAUNCH_STDERR_BYTES = 64 * 1024;

/** Drains a stream concurrently, keeping only the last `maxBytes` so a noisy child can never block on a full pipe. */
async function drainBounded(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      chunks.push(value);
      total += value.byteLength;
      while (total > maxBytes && chunks.length > 1) {
        const dropped = chunks.shift();
        if (dropped !== undefined) {
          total -= dropped.byteLength;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = Buffer.concat(chunks);
  const sliced =
    merged.byteLength > maxBytes
      ? merged.subarray(merged.byteLength - maxBytes)
      : merged;
  return sliced.toString("utf-8");
}

function killProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // ESRCH: process group already exited.
  }
}

function isProcessGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "EPERM"
    );
  }
}

/** Terminates `pid`'s entire detached process group (SIGTERM -> bounded wait -> SIGKILL) and throws if any process survives. */
async function terminateProcessGroup(
  proc: Bun.Subprocess<"ignore", "ignore", "pipe">
): Promise<void> {
  const pid = proc.pid;
  const hasLeaderExited = () =>
    proc.exitCode !== null || proc.signalCode !== null;
  killProcessGroup(pid, "SIGTERM");
  const deadline = realTime() + 5000;
  while (realTime() < deadline) {
    if (hasLeaderExited() && !isProcessGroupAlive(pid)) {
      return;
    }
    await (hasLeaderExited()
      ? Bun.sleep(100)
      : Promise.race([proc.exited, Bun.sleep(100)]));
  }
  killProcessGroup(pid, "SIGKILL");
  if (!hasLeaderExited()) {
    await Promise.race([proc.exited, Bun.sleep(2000)]);
  }
  const killDeadline = realTime() + 2000;
  while (realTime() < killDeadline && isProcessGroupAlive(pid)) {
    killProcessGroup(pid, "SIGKILL");
    await Bun.sleep(50);
  }
  if (!hasLeaderExited() || isProcessGroupAlive(pid)) {
    throw new Error(`Life.app process group ${pid} survived SIGKILL teardown`);
  }
}

/** Launches `Contents/MacOS/Life` in its own detached process group under clean-env and verifies it stays alive for `seconds`. */
export async function checkAppLaunchAlive(
  appPath: string,
  seconds: number
): Promise<void> {
  const bin = join(appPath, "Contents", "MacOS", "Life");
  if (!existsSync(bin)) {
    throw new Error(`copied app has no executable at ${bin}`);
  }
  const resourcesLife = join(appPath, "Contents", "Resources", "life");
  const clean = createCleanEnv({
    hostileGit: true,
    lifeCodeDir: resourcesLife,
  });
  const port = await pickFreePortBlock();
  const helpers = join(appPath, "Contents", "Helpers");
  const toolsBin = join(helpers, "tools", "bin");
  const launchEnv: Record<string, string> = {
    ...clean.env,
    GIT_TEMPLATE_DIR: "",
    LIFE_PORT: String(port),
    PATH: [toolsBin, helpers, clean.env.PATH ?? ""]
      .filter(Boolean)
      .join(delimiter),
  };
  try {
    const proc = Bun.spawn([bin], {
      detached: true,
      env: launchEnv,
      stderr: "pipe",
      stdin: "ignore",
      stdout: "ignore",
    });
    const stderrPromise = drainBounded(proc.stderr, MAX_LAUNCH_STDERR_BYTES);
    try {
      const outcome = await Promise.race([
        proc.exited.then((code) => ({ code, kind: "exited" as const })),
        Bun.sleep(seconds * 1000).then(() => ({ kind: "alive" as const })),
      ]);
      if (outcome.kind === "exited") {
        // Kill any surviving descendant before reading stderr so an inherited stderr fd cannot hang early-exit reporting.
        await terminateProcessGroup(proc);
        const err = await Promise.race([
          stderrPromise,
          Bun.sleep(2000).then(() => "<stderr timed out>"),
        ]);
        throw new Error(
          `Life.app exited early within ${seconds}s (code ${outcome.code}): ${err.slice(0, 400)}`
        );
      }
    } finally {
      await terminateProcessGroup(proc);
      await Promise.race([stderrPromise, Bun.sleep(2000)]);
    }
  } finally {
    clean.cleanup();
  }
}

/** Runs the complete Mac DMG verification gate without mutating the DMG file. */
export async function checkMacDmg(
  dmgPath: string,
  options: { launchSeconds?: number; skipSignature?: boolean } = {}
): Promise<void> {
  const launchSeconds = options.launchSeconds ?? 15;
  const skipSignature = options.skipSignature === true;

  if (!existsSync(dmgPath)) {
    throw new Error(`DMG not found: ${dmgPath}`);
  }
  if (!skipSignature) {
    await run(["codesign", "--verify", "--strict", dmgPath]);
    await run([
      "spctl",
      "--assess",
      "--type",
      "open",
      "--context",
      "context:primary-signature",
      "-vv",
      dmgPath,
    ]);
    await run(["xcrun", "stapler", "validate", dmgPath]);
    process.stdout.write(
      `dmg: ${dmgPath} signature, Gatekeeper assessment, and stapled notarization valid\n`
    );
  }

  const plist = await run([
    "hdiutil",
    "attach",
    "-nobrowse",
    "-noautoopen",
    "-readonly",
    "-plist",
    dmgPath,
  ]);
  const mountDir = parseHdiutilMountPoint(plist);
  try {
    const { appPath } = verifyDmgVolumeLayout(mountDir);
    await finderLayout("check", mountDir);
    process.stdout.write(
      `dmg: mounted at ${mountDir} with /Applications symlink\n`
    );

    await withScratchDir("life-dmg-check-", async (scratch) => {
      const copiedApp = join(scratch, "Life.app");
      await run(["ditto", appPath, copiedApp]);

      if (!skipSignature) {
        await run(["codesign", "--verify", "--deep", "--strict", copiedApp]);
        await run(["spctl", "--assess", "--type", "execute", "-vv", copiedApp]);
        await run(["xcrun", "stapler", "validate", copiedApp]);
        process.stdout.write(
          "dmg: copied Life.app passes Gatekeeper and stapler\n"
        );
      }

      const helper = join(copiedApp, "Contents", "Helpers", "life");
      const resourcesLife = join(copiedApp, "Contents", "Resources", "life");
      const report = await runPackagedOnboarding({
        cmd: [helper],
        lifeCodeDir: resourcesLife,
        syntheticProviders: false,
      });
      if (
        !(
          report.genuinePassed &&
          report.dataRepoHasZeroRemotes &&
          report.pairedAndPersisted &&
          report.staleLockFiles.length === 0
        )
      ) {
        throw new Error(
          `DMG packaged onboarding failed: ${JSON.stringify(report)}`
        );
      }
      process.stdout.write(
        `dmg: packaged onboarding passed (${report.mcpReadsVerified} /mcp reads, zero stale locks, paired restart persisted)\n`
      );

      if (launchSeconds > 0) {
        await checkAppLaunchAlive(copiedApp, launchSeconds);
        process.stdout.write(
          `dmg: Life.app launch-alive check passed (${launchSeconds}s)\n`
        );
      }
    });
  } finally {
    await detachDmg(mountDir);
  }
}

if (import.meta.main) {
  const DMG_CHECK_USAGE =
    "Usage: bun scripts/release/check-mac-dmg.ts <Life-x.y.z.dmg> [--skip-signature] [--launch-seconds <n>]";
  const {
    positionals: [dmgPath],
    values: { "launch-seconds": launchRaw, "skip-signature": skipSignature },
  } = parseScriptArgs({
    allowPositionals: true,
    options: {
      "launch-seconds": { type: "string" },
      "skip-signature": { type: "boolean" },
    },
    usage: DMG_CHECK_USAGE,
  });
  if (dmgPath === undefined || dmgPath === "") {
    throw new Error(DMG_CHECK_USAGE);
  }
  const launchSeconds =
    launchRaw === undefined ? 15 : Number.parseInt(launchRaw, 10);
  if (!Number.isFinite(launchSeconds) || launchSeconds < 0) {
    throw new Error(`Invalid --launch-seconds: ${launchRaw}`);
  }
  await checkMacDmg(dmgPath, {
    launchSeconds,
    skipSignature: Boolean(skipSignature),
  });
}
