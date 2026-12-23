import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { MIN, realTime } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";
import { Glob } from "bun";

import { timedStep, withScratchDir } from "../shared/script-cli";
import type { OtaTargetSpec } from "./ota-signing";

// The iPhone app compiled on GitHub (.github/workflows/phone-build.yml) and signed here: the certificate never leaves
// this Mac. Xcode's export reads a bundle's entitlements from the archive's signature and an unsigned archive has none,
// so each bundle is first signed ad hoc with the entitlements its target declares, then exported like a local archive.

const WORKFLOW = "phone-build.yml";
const ARTIFACT = "phone-archive";
// The job waits behind Life CI for the shared Mac slot (mac-slot-main), then for a free runner. With no Mac by then, this
// Mac compiles; a job that started is never cut short by the time it queued. release-main.sh's bound holds both limits.
const QUEUE_LIMIT: number = 15 * MIN;
const RUN_MINUTES = 35;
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

/** The entitlements each bundle's target declares, by bundle id, with Xcode's two variables filled in. */
const declaredEntitlements = async (
  targets: OtaTargetSpec[],
  ids: { baseBundleId: string; teamId: string }
): Promise<Map<string, string>> =>
  new Map(
    await Promise.all(
      targets.map(
        async ({
          bundleId,
          entitlements,
        }: OtaTargetSpec): Promise<[string, string]> => [
          bundleId,
          (await Bun.file(join(IOS, entitlements)).text())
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

const entitlementKeys = async (plist: string): Promise<string[]> =>
  Object.keys(
    JSON.parse(
      await execOk(
        ["/usr/bin/plutil", "-convert", "json", "-o", "-", "--", "-"],
        { stdin: plist }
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
    await gh(["run", "cancel", run]).catch((): string => "");
    throw error;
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

const compileRemotely = async (run: () => Promise<string>): Promise<string> => {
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
    if (error instanceof ReleaseLaneError) {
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

/** Compiles `commit` on GitHub and leaves its archive, signed ad hoc, at `archivePath`. Returns its build number. */
const archivePhoneOnGitHub = async (opts: {
  archivePath: string;
  commit: string;
  declared: Map<string, string>;
  gh: Gh;
  /** Told as each step begins, for the install page. */
  onStep: (step: "download" | "sign") => Promise<unknown>;
}): Promise<string> => {
  const { archivePath, commit, declared, gh, onStep } = opts;
  const run = await compileRemotely(async () => {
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
  });
  return await withScratchDir("life-phone-archive-", async (dir) => {
    await onStep("download");
    await timedStep("download", () =>
      gh(
        ["run", "download", run, "--name", ARTIFACT, "--dir", dir],
        DOWNLOAD_LIMIT
      )
    );
    await rm(archivePath, { force: true, recursive: true });
    const parent = join(archivePath, "..");
    await mkdir(parent, { recursive: true });
    await execOk([
      "/usr/bin/tar",
      "-xzf",
      join(dir, `${ARTIFACT}.tar.gz`),
      "-C",
      parent,
    ]);
    const app = join(archivePath, APP_PATH);
    const stamp = (await Bun.file(join(app, "build-stamp.txt")).text()).trim();
    if (!isStampOf(stamp, commit)) {
      throw new Error(`GitHub compiled ${stamp}, not ${commit}`);
    }
    await onStep("sign");
    await timedStep("ad hoc signature", () => signAdHoc(app, declared));
    return await infoOf(app, "CFBundleVersion");
  });
};

export {
  archivePhoneOnGitHub,
  archiveWithFallback,
  compileRemotely,
  declaredEntitlements,
  finishRun,
  ghIn,
  isStampOf,
  runIdOf,
  signAdHoc,
  signedBundlesOf,
  verifyExportedEntitlements,
};
