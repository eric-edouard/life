import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import process from "node:process";

import { MIN, realTime } from "@life/server/src/core/clock";
import { allowlistEnv, execOk, killGroup } from "@life/server/src/core/proc";
import { Glob } from "bun";
import { z } from "zod";

import {
  startScriptProcess,
  timedStep,
  withScratchDir,
} from "../shared/script-cli";
import type { OtaTargetSpec } from "./ota-signing";
import {
  LAUNCH_FAILED_EXIT,
  LaunchCheckFailed,
  LaunchCheckUnavailable,
} from "./phone-launch-check";

// The iPhone app compiled on GitHub (.github/workflows/phone-build.yml) and signed here: the certificate never leaves
// this Mac. Xcode's export reads a bundle's entitlements from the archive's signature and an unsigned archive has none,
// so each bundle is first signed ad hoc with the entitlements its target declares, then exported like a local archive.
// With the owner's compile command (LIFE_PHONE_COMPILE, in .env) that command compiles first, GitHub second and this Mac
// never. The command gets a public commit sha and none of this process's secrets; unset, it is never run.

const WORKFLOW = "phone-build.yml";
const ARTIFACT = "phone-archive";
// One phone build runs at a time (mac-slot-phone), then waits for a free runner. With no Mac by then, this
// Mac compiles; a job that started is never cut short by the time it queued. release-main.sh's bound holds both limits.
const QUEUE_LIMIT: number = 15 * MIN;
const RUN_MINUTES = 68;
const RUN_LIMIT: number = RUN_MINUTES * MIN;
const RUN_ID = /\/actions\/runs\/(?<id>\d+)\s*$/u;
const IOS = join(import.meta.dir, "../../apps/ios");
const BUNDLE_VARIABLE = /\$\(PHONE_BUNDLE_ID\)/gu;
const TEAM_VARIABLE = /\$\(AppIdentifierPrefix\)/gu;
const SHORT_SHA = 7;
const DOWNLOAD_LIMIT: number = 5 * MIN;
const GH_LIMIT: number = 2 * MIN;
const APP_PATH = "Products/Applications/Life.app";

const runIdOf = (output: string): string => {
  const id = RUN_ID.exec(output)?.groups?.id;
  if (id === undefined) {
    throw new Error("GitHub returned no run for the phone build");
  }
  return id;
};

/** The entitlements each bundle's target declares in `ios`, by bundle id, with Xcode's two variables filled in. */
const declaredEntitlements = async (
  targets: OtaTargetSpec[],
  ids: { baseBundleId: string; teamId: string },
  ios: string = IOS
): Promise<Map<string, string>> =>
  new Map(
    await Promise.all(
      targets.map(
        async ({
          bundleId,
          entitlements,
        }: OtaTargetSpec): Promise<[string, string]> => [
          bundleId,
          (await Bun.file(join(ios, entitlements)).text())
            .replaceAll(BUNDLE_VARIABLE, ids.baseBundleId)
            .replaceAll(TEAM_VARIABLE, `${ids.teamId}.`),
        ]
      )
    )
  );

const bundlesMatching = (app: string, pattern: string): Promise<string[]> =>
  Array.fromAsync(
    new Glob(pattern).scan({ absolute: true, cwd: app, onlyFiles: false })
  );

/** The bundles with entitlements inside `app`, itself included, innermost first: a signature seals what it contains. */
const signedBundlesOf = async (app: string): Promise<string[]> =>
  [...(await bundlesMatching(app, "**/*.{app,appex}")), app].toSorted(
    (a, b) => b.split("/").length - a.split("/").length
  );

const infoOf = async (bundle: string, key: string): Promise<string> =>
  (
    await execOk([
      "/usr/bin/plutil",
      "-extract",
      key,
      "raw",
      "-o",
      "-",
      join(bundle, "Info.plist"),
    ])
  ).trim();

/** Names `app` and every bundle in it `version`: iOS wants an extension's and a Watch app's to match. Sign it after. */
const setMarketingVersion = async (
  app: string,
  version: string
): Promise<void> => {
  const bundles = await signedBundlesOf(app);
  await Promise.all(
    bundles.map((bundle) =>
      execOk([
        "/usr/bin/plutil",
        "-replace",
        "CFBundleShortVersionString",
        "-string",
        version,
        join(bundle, "Info.plist"),
      ])
    )
  );
};

const entitlementsFor = async (
  bundle: string,
  declared: Map<string, string>
): Promise<string> => {
  const id = await infoOf(bundle, "CFBundleIdentifier");
  const entitlements = declared.get(id);
  if (entitlements === undefined) {
    throw new Error(`No declared entitlements for ${id}`);
  }
  return entitlements;
};

const signAdHoc = async (
  app: string,
  declared: Map<string, string>
): Promise<void> => {
  const codesign = ["/usr/bin/codesign", "--force", "--sign", "-"];
  const frameworks = await bundlesMatching(app, "**/*.framework");
  await Promise.all(frameworks.map((path) => execOk([...codesign, path])));
  await withScratchDir("life-entitlements-", async (dir) => {
    const file = join(dir, "entitlements.plist");
    // One after the other: an outer bundle seals the inner one's finished signature.
    const signInOrder = async ([bundle, ...outer]: string[]): Promise<void> => {
      if (bundle === undefined) {
        return;
      }
      await Bun.write(file, await entitlementsFor(bundle, declared));
      await execOk([
        ...codesign,
        "--generate-entitlement-der",
        "--entitlements",
        file,
        bundle,
      ]);
      await signInOrder(outer);
    };
    await signInOrder(await signedBundlesOf(app));
  });
};

/** A bundle signed without entitlements prints nothing: it has none. */
const entitlementKeys = async (plist: string): Promise<string[]> =>
  plist.trim() === ""
    ? []
    : Object.keys(
        z
          .record(z.string(), z.unknown())
          .parse(
            JSON.parse(
              await execOk(
                ["/usr/bin/plutil", "-convert", "json", "-o", "-", "--", "-"],
                { stdin: plist }
              )
            )
          )
      );

/** The exported app must carry every entitlement its targets declare: without one, push or the shared data silently stops. */
const verifyExportedEntitlements = async (
  ipa: string,
  declared: Map<string, string>
): Promise<void> =>
  await withScratchDir("life-ipa-", async (dir) => {
    await execOk(["/usr/bin/ditto", "-x", "-k", ipa, dir]);
    const app = join(dir, "Payload/Life.app");
    await execOk(["/usr/bin/codesign", "--verify", "--deep", "--strict", app]);
    const bundles = await signedBundlesOf(app);
    if (bundles.length !== declared.size) {
      throw new Error(
        `The exported app has ${bundles.length} bundles, not ${declared.size}`
      );
    }
    await Promise.all(
      bundles.map(async (bundle) => {
        const [wanted, signed] = await Promise.all([
          entitlementsFor(bundle, declared).then(entitlementKeys),
          execOk([
            "/usr/bin/codesign",
            "--display",
            "--entitlements",
            "-",
            "--xml",
            bundle,
          ]).then(entitlementKeys),
        ]);
        const missing = wanted.filter((key) => !signed.includes(key));
        if (missing.length > 0) {
          throw new Error(
            `${bundle.slice(app.length) || "Life.app"} lost ${missing.join(", ")}`
          );
        }
      })
    );
  });

type Gh = (args: string[], timeout?: number) => Promise<string>;

/** The app's own stamp names the commit it was compiled from, as a short sha; `+` marks uncommitted changes. */
const isStampOf = (stamp: string, commit: string): boolean =>
  stamp.length >= SHORT_SHA && commit.startsWith(stamp);

/** Waits until a runner took the job: GitHub sets a waiting job's start time too, so only its status tells. */
const waitForRunner = async (
  gh: Gh,
  run: string,
  { limit, poll }: { limit: number; poll: number }
): Promise<void> => {
  const deadline = realTime() + limit;
  const query = [
    "run",
    "view",
    run,
    "--json",
    "jobs",
    "--jq",
    ".jobs[].status",
  ];
  // One unanswered read says nothing about the job: the deadline decides.
  while (
    !/in_progress|completed/u.test(await gh(query).catch((): string => ""))
  ) {
    if (realTime() >= deadline) {
      throw new Error(`GitHub gave no Mac within ${limit / MIN} min`);
    }
    await Bun.sleep(poll);
  }
};

/** No archive was accepted: the release waits and tries this commit again. */
class NoPhoneArchive extends Error {}

/** GitHub compiled the commit and the compile failed: the commit's fault. */
class ArchiveStepFailed extends Error {}

// Only relay the check's bounded summary, never arbitrary compiler output.
const checkReason = (output: string) =>
  /(?:Chat too slow: \d{1,16} instructions, |Life \(pid \d+\) (?:died|stayed alive) )[^\r\n]{1,470}/u.exec(
    output
  )?.[0];

/** The chat speed result in one whole line, without the free text around it. */
const speedResultOf = (line: string): string | undefined =>
  /^(?:Heavy chat \d: \d{1,16} instructions|speed not measured)\b/u.exec(
    line
  )?.[0];

/** Only the workflow's Archive step failing is the commit's fault. An unreadable answer says nothing. */
const hasFailedArchiveStep = async (gh: Gh, run: string): Promise<boolean> =>
  (
    await gh([
      "run",
      "view",
      run,
      "--json",
      "conclusion,jobs",
      "--jq",
      'select(.conclusion == "failure") | .jobs[].steps[] | select(.name == "Archive") | .conclusion',
    ]).catch((): string => "")
  ).trim() === "failure";

/** Waits for the run to succeed. One that fails or takes too long is cancelled, so it never outlives the Mac's build. */
const finishRun = async (
  gh: Gh,
  run: string,
  queue: { limit: number; poll: number } = { limit: QUEUE_LIMIT, poll: 10_000 }
): Promise<void> => {
  try {
    await waitForRunner(gh, run, queue);
    await gh(
      ["run", "watch", run, "--exit-status", "--interval", "10"],
      RUN_LIMIT
    );
  } catch (error) {
    const isArchiveFailure = await hasFailedArchiveStep(gh, run);
    await gh(["run", "cancel", run]).catch((): string => "");
    if (!isArchiveFailure) {
      throw error;
    }
    const log = await gh(["run", "view", run, "--log-failed"], 30_000).catch(
      () => ""
    );
    throw new ArchiveStepFailed(checkReason(log) ?? String(error), {
      cause: error,
    });
  }
};

// A failed handoff must never be treated as a GitHub error that permits a local build.
class ReleaseLaneError extends Error {}

const RESUME_LIMIT = 15 * MIN;
const releasePhase = async (
  phase: "remote" | "local" | "fallback"
): Promise<void> => {
  try {
    await execOk(
      [
        "bash",
        join(import.meta.dir, "../../tools/heavy.sh"),
        `--release-${phase}`,
      ],
      { timeout: RESUME_LIMIT }
    );
  } catch (error) {
    throw new ReleaseLaneError(
      `Cannot enter ${phase} release phase: ${String(error)}`
    );
  }
};

/** Only the scheduler's direct release child can lend capacity to the default queue. */
const isReleaseChild =
  process.env.HEAVY_RELEASE_OWNER === String(process.ppid) &&
  process.env.HEAVY_LANE === "release";

const compileRemotely = async <T>(run: () => Promise<T>): Promise<T> => {
  if (!isReleaseChild) {
    return await run();
  }
  await releasePhase("remote");
  try {
    return await run();
  } finally {
    await releasePhase("local");
  }
};

/** The build number from GitHub, or from this Mac when GitHub could not deliver one. */
const archiveWithFallback = async (
  onGitHub: () => Promise<string>,
  onMac: () => Promise<string>
): Promise<string> => {
  try {
    return await onGitHub();
  } catch (error) {
    if (
      error instanceof ReleaseLaneError ||
      error instanceof ArchiveStepFailed ||
      error instanceof LaunchCheckFailed
    ) {
      throw error;
    }
    if (isReleaseChild) {
      await releasePhase("fallback");
    }
    process.stdout.write(`Compiling on this Mac instead: ${String(error)}\n`);
    return await onMac();
  }
};

const ghIn =
  (repo: string): Gh =>
  (args: string[], timeout: number = GH_LIMIT): Promise<string> =>
    execOk(["gh", ...args], { cwd: repo, timeout });

interface ArchiveRequest {
  archivePath: string;
  commit: string;
  declared: Map<string, string>;
}

const unpackArchive = async (
  tar: string,
  archivePath: string
): Promise<void> => {
  await rm(archivePath, { force: true, recursive: true });
  const parent = join(archivePath, "..");
  await mkdir(parent, { recursive: true });
  await execOk(["/usr/bin/tar", "-xzf", tar, "-C", parent]);
};

const requireStampOf = async (app: string, commit: string): Promise<void> => {
  const stamp = (await Bun.file(join(app, "build-stamp.txt")).text()).trim();
  if (!isStampOf(stamp, commit)) {
    throw new Error(`It compiled ${stamp}, not ${commit}`);
  }
};

/**
 * The same for every route: accepted only when the commit's stamp, every declared bundle, their dSYMs and the ad hoc
 * signature all pass. Returns its build number.
 */
const acceptArchive = async ({
  archivePath,
  commit,
  declared,
}: ArchiveRequest): Promise<string> => {
  const app = join(archivePath, APP_PATH);
  await requireStampOf(app, commit);
  const bundles = await signedBundlesOf(app);
  if (bundles.length !== declared.size) {
    throw new Error(
      `The archive has ${bundles.length} bundles, not ${declared.size}`
    );
  }
  const unnamed = bundles.filter(
    (bundle) =>
      !existsSync(join(archivePath, "dSYMs", `${basename(bundle)}.dSYM`))
  );
  if (unnamed.length > 0) {
    throw new Error(
      `No dSYM for ${unnamed.map((bundle) => basename(bundle)).join(", ")}`
    );
  }
  await timedStep("ad hoc signature", () => signAdHoc(app, declared));
  return await infoOf(app, "CFBundleVersion");
};

/** Dispatches `commit`'s build and waits for it. Returns the run. */
const compileOnGitHub = async (commit: string, gh: Gh): Promise<string> => {
  const id = runIdOf(
    await gh([
      "workflow",
      "run",
      WORKFLOW,
      "--ref",
      "main",
      "--raw-field",
      `commit=${commit}`,
    ])
  );
  process.stdout.write(`GitHub run ${id}\n`);
  await timedStep("compile on GitHub", () => finishRun(gh, id));
  return id;
};

const downloadFromGitHub = async (
  run: string,
  gh: Gh,
  archivePath: string
): Promise<void> =>
  await withScratchDir("life-phone-archive-", async (dir) => {
    await timedStep("download", () =>
      gh(
        ["run", "download", run, "--name", ARTIFACT, "--dir", dir],
        DOWNLOAD_LIMIT
      )
    );
    await unpackArchive(join(dir, `${ARTIFACT}.tar.gz`), archivePath);
  });

/** Compiles `commit` on GitHub and leaves its archive, signed ad hoc, at `archivePath`. Returns its build number. */
const archivePhoneOnGitHub = async (
  opts: ArchiveRequest & {
    gh: Gh;
    /** Told as each step begins, for the install page. */
    onStep: (step: "download" | "sign") => Promise<unknown>;
  }
): Promise<string> => {
  const run = await compileRemotely(() =>
    compileOnGitHub(opts.commit, opts.gh)
  );
  await opts.onStep("download");
  await downloadFromGitHub(run, opts.gh, opts.archivePath);
  await opts.onStep("sign");
  return await acceptArchive(opts);
};

const COMMAND_LIMIT: number = 48 * MIN;
const COMMAND_ENV = ["HOME", "PATH", "TMPDIR", "USER", "LOGNAME"];
const STOP_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

/** The command when it applies: only to a build meant to compile away from this Mac, and only when set. */
const compileCommandOf = (
  isCompiledAway: boolean,
  value: string | undefined
): string | undefined => {
  const command = value?.trim() ?? "";
  return isCompiledAway && command !== "" ? command : undefined;
};

/**
 * Keep only a bounded stderr tail, and print the chat speed result. Never wait for a descendant to close the pipe.
 * The group ends with its leader, at the limit, or with this process.
 */
const runCompileCommand = async (
  argv: string[],
  folder: string,
  limit: number = COMMAND_LIMIT
): Promise<void> => {
  const child = startScriptProcess(argv, {
    cwd: folder,
    detached: true,
    env: allowlistEnv(COMMAND_ENV),
    stderr: "pipe",
    stdin: "ignore",
    stdout: "ignore",
  });
  const reader = child.stderr.getReader();
  let tail = "";
  let unfinished = "";
  let reason: string | undefined;
  const drain = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      const chunk = new TextDecoder().decode(value);
      const lines = (unfinished + chunk).split("\n");
      unfinished = (lines.pop() ?? "").slice(0, 8192);
      for (const line of lines) {
        const result = speedResultOf(line);
        if (result !== undefined) {
          process.stdout.write(`${result}\n`);
        }
      }
      const text = tail + chunk;
      // Read whole lines before trimming: cleanup noise must not push the summary out.
      reason = checkReason(text.slice(0, text.lastIndexOf("\n") + 1)) ?? reason;
      tail = text.slice(-8192);
    }
  })().catch(() => undefined);
  const end = (): boolean => killGroup(child.pid, "SIGKILL");
  const state = { isLate: false };
  const timer = setTimeout(() => {
    state.isLate = true;
    end();
  }, limit);
  const unlisten = (listener: (signal: NodeJS.Signals) => void): void => {
    for (const signal of STOP_SIGNALS) {
      process.off(signal, listener);
    }
  };
  const stop = (signal: NodeJS.Signals): void => {
    end();
    unlisten(stop);
    process.kill(process.pid, signal);
  };
  for (const signal of STOP_SIGNALS) {
    process.on(signal, stop);
  }
  try {
    const code = await child.exited;
    if (state.isLate) {
      throw new Error("the command exited 124");
    }
    await Promise.race([drain, Bun.sleep(200)]);
    if (code === LAUNCH_FAILED_EXIT) {
      throw new LaunchCheckFailed(
        reason ?? `the command's 1 MB launch check failed (exit ${code})`
      );
    }
    if (code !== 0) {
      throw new Error(`the command exited ${code}`);
    }
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
    end();
    unlisten(stop);
  }
};

interface AwayRequest extends ArchiveRequest {
  command: string;
  gh: Gh;
  /** A clean checkout's Release build: the only one another machine can compile. */
  isCommittedRelease: boolean;
  onStep: (step: "download" | "github" | "remote" | "sign") => Promise<unknown>;
  accept?: typeof acceptArchive;
}

const reasonOf = (error: unknown): string =>
  String(error).replaceAll(/\s+/gu, " ").slice(0, 300);

const archiveByCommand = async (opts: AwayRequest): Promise<string> =>
  await withScratchDir("life-phone-command-", async (dir) => {
    const tar = join(dir, `${ARTIFACT}.tar.gz`);
    await timedStep("compile by command", () =>
      runCompileCommand([opts.command, opts.commit, tar], dir)
    );
    await unpackArchive(tar, opts.archivePath);
    await opts.onStep("sign");
    return await (opts.accept ?? acceptArchive)(opts);
  });

/**
 * `commit`'s launch gate and chat speed check, run by the command. Its archive only proves which commit passed. Without
 * a verdict the release waits: never GitHub, never this Mac.
 */
const checkLaunchByCommand = async (
  command: string,
  commit: string
): Promise<void> => {
  try {
    await compileRemotely(() =>
      withScratchDir("life-phone-command-", async (dir) => {
        const tar = join(dir, `${ARTIFACT}.tar.gz`);
        await timedStep("launch gate by command", () =>
          runCompileCommand([command, commit, tar], dir)
        );
        const archivePath = join(dir, "checked/Life.xcarchive");
        await unpackArchive(tar, archivePath);
        await requireStampOf(join(archivePath, APP_PATH), commit);
      })
    );
  } catch (error) {
    if (error instanceof LaunchCheckFailed) {
      throw error;
    }
    throw new LaunchCheckUnavailable(
      `The compile command gave no launch verdict: ${reasonOf(error)}`,
      { cause: error }
    );
  }
};

const archiveByCommandThenGitHub = async (
  opts: AwayRequest
): Promise<{ build: string; compiled: string }> => {
  let refused: string;
  try {
    await opts.onStep("remote");
    return { build: await archiveByCommand(opts), compiled: "by the command" };
  } catch (error) {
    if (error instanceof LaunchCheckFailed) {
      throw error;
    }
    refused = reasonOf(error);
    process.stdout.write(`The command gave no archive: ${refused}\n`);
  }
  try {
    await opts.onStep("github");
    const run = await compileOnGitHub(opts.commit, opts.gh);
    await opts.onStep("download");
    await downloadFromGitHub(run, opts.gh, opts.archivePath);
  } catch (error) {
    if (error instanceof ArchiveStepFailed) {
      throw error;
    }
    throw new NoPhoneArchive(
      `command: ${refused}; GitHub: ${reasonOf(error)}`,
      { cause: error }
    );
  }
  await opts.onStep("sign");
  return {
    build: await (opts.accept ?? acceptArchive)(opts),
    compiled: `on GitHub (command: ${refused})`,
  };
};

/** The command, then GitHub, never this Mac. One remote release phase covers both. */
const archivePhoneAway = async (
  opts: AwayRequest
): Promise<{ build: string; compiled: string }> => {
  if (!opts.isCommittedRelease) {
    throw new NoPhoneArchive("only a committed Release build compiles away");
  }
  try {
    if (isReleaseChild) {
      await releasePhase("remote");
    }
    const away = await archiveByCommandThenGitHub(opts);
    process.stdout.write("PHONE_ARCHIVE_ACCEPTED\n");
    if (isReleaseChild) {
      await releasePhase("local");
    }
    return away;
  } catch (error) {
    if (error instanceof ReleaseLaneError) {
      throw new NoPhoneArchive(reasonOf(error), { cause: error });
    }
    throw error;
  }
};

export {
  acceptArchive,
  ArchiveStepFailed,
  archivePhoneAway,
  archivePhoneOnGitHub,
  archiveWithFallback,
  checkLaunchByCommand,
  compileCommandOf,
  compileRemotely,
  declaredEntitlements,
  finishRun,
  ghIn,
  isStampOf,
  NoPhoneArchive,
  runCompileCommand,
  runIdOf,
  setMarketingVersion,
  signAdHoc,
  signedBundlesOf,
  verifyExportedEntitlements,
};
