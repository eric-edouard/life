import { describe, expect, it } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { MIN } from "@life/server/src/core/clock";
import { execOk, TimedOut } from "@life/server/src/core/proc";
import { z } from "zod";

import workflow from "../../.github/workflows/phone-build.yml";
import project from "../../apps/ios/project.yml";
import { laneEnv, memoryShims } from "../gates/heavy-job-fixture";
import { withScratchDir } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import {
  archiveLocalPhone,
  otaTargetsOf,
  parseCliArgs,
} from "./install-phone-ota";
import {
  archiveFailureOf,
  inTreeAt,
  phoneArchiveCommand,
} from "./phone-archive";
import {
  ArchiveStepFailed,
  archivePhoneOnGitHub,
  archiveWithFallback,
  declaredEntitlements,
  finishRun,
  isStampOf,
  runIdOf,
  setMarketingVersion,
  signedBundlesOf,
} from "./phone-ci-archive";
import { LaunchCheckFailed } from "./phone-launch-check";

const FULL_SHA = 40;

const archive = {
  archivePath: "/out/Life.xcarchive",
  build: "20261217.1005",
  configuration: "Release",
  derived: "/out/derived",
  ios: "/repo/apps/ios",
  packages: "/out/packages",
};

describe("phone archive", () => {
  it("the Mac's fallback compiles the pinned commit while the checkout moves on (d61787407)", async () => {
    await withScratchDir("life-tree-test-", async (repo) => {
      const git = (...args: string[]) =>
        execOk(
          [
            "git",
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.com",
            ...args,
          ],
          { cwd: repo }
        );
      await git("init", "--quiet");
      await Bun.write(join(repo, "LiveWord.swift"), "struct LiveWord {}\n");
      await git("add", ".");
      await git("commit", "--quiet", "-m", "pinned");
      const pinned = (await git("rev-parse", "HEAD")).trim();
      const seen = await inTreeAt(repo, pinned, async (tree) => {
        await git("rm", "--quiet", "LiveWord.swift");
        await git("commit", "--quiet", "-m", "a later landing deletes it");
        return await Bun.file(join(tree, "LiveWord.swift")).exists();
      });
      expect(seen).toBe(true);
      expect(await git("worktree", "list")).not.toContain("life-phone-tree-");
    });
  });

  // Regression case: 105f4beb0 — local fallback `git worktree add` hit execOk's 60s default timeout without group: true,
  // failing with `fatal: Could not write new index file.` on a busy host.
  it("runs worktree prune, add, and remove with a >60s timeout and process group, and cleans up a locked registration if add times out (105f4beb0)", async () => {
    await withScratchDir("life-tree-timeout-test-", async (base) => {
      const repo = join(base, "repo");
      const otherTree = join(base, "other-tree");
      await mkdir(repo, { recursive: true });
      const git = (...args: string[]) =>
        execOk(
          [
            "git",
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.com",
            ...args,
          ],
          { cwd: repo }
        );
      await git("init", "--quiet");
      await Bun.write(join(repo, "App.swift"), "struct App {}\n");
      await git("add", ".");
      await git("commit", "--quiet", "-m", "pinned");
      const pinned = (await git("rev-parse", "HEAD")).trim();
      await git("worktree", "add", "--detach", "--quiet", otherTree, pinned);

      const calls: {
        cmd: string[];
        group?: boolean;
        timeout?: number;
      }[] = [];
      let ranCallback = false;

      const simulatedTimeout = new TimedOut("git worktree: timed out");
      const run = (async (cmd, opts = {}) => {
        calls.push({ cmd, group: opts.group, timeout: opts.timeout });
        if (cmd[0] === "git" && cmd[1] === "worktree" && cmd[2] === "add") {
          // Simulate a partial registration left locked by SIGKILL mid-checkout.
          await execOk(cmd, opts);
          const treePath = cmd[5] ?? "";
          await git("worktree", "lock", "--reason", "initializing", treePath);
          throw simulatedTimeout;
        }
        return await execOk(cmd, opts);
      }) as typeof execOk;

      await expect(
        inTreeAt(
          repo,
          pinned,
          () => {
            ranCallback = true;
            return Promise.resolve("never");
          },
          run
        )
      ).rejects.toBe(simulatedTimeout);

      expect(ranCallback).toBe(false);
      expect(calls.map((c) => c.cmd.slice(0, 3))).toStrictEqual([
        ["git", "worktree", "prune"],
        ["git", "worktree", "add"],
        ["git", "worktree", "remove"],
      ]);
      for (const call of calls) {
        expect(call.group).toBe(true);
        expect(call.timeout).toBeGreaterThan(MIN);
      }
      expect(calls[2]?.cmd.slice(0, 5)).toStrictEqual([
        "git",
        "worktree",
        "remove",
        "--force",
        "--force",
      ]);

      const listed = await git("worktree", "list");
      expect(listed).not.toContain("life-phone-tree-");
      expect(listed).toContain("other-tree");
    });
  });

  // Regression case: phone-build-local-unsigned (d976eb646: local fallback failed without iOS App Development profiles)
  it.each(["Release", "Debug"] as const)(
    "local %s archiving builds unsigned via phoneArchiveCommand and applies the declared ad hoc signature before export",
    async (configuration) => {
      const events: string[] = [];
      const declared = new Map([["com.example.life", "<plist/>"]]);
      await archiveLocalPhone({ ...archive, configuration }, declared, {
        archivePhone: (spec) => {
          const cmd = phoneArchiveCommand(spec);
          expect(cmd).toContain("CODE_SIGNING_ALLOWED=NO");
          expect(cmd).not.toContain("-allowProvisioningUpdates");
          expect(cmd.includes("DEBUG_INFORMATION_FORMAT=dwarf")).toBe(
            configuration === "Debug"
          );
          events.push(`archive:${spec.configuration}:${spec.archivePath}`);
          return Promise.resolve();
        },
        onStep: (step) => {
          events.push(`step:${step}`);
          return Promise.resolve();
        },
        signAdHoc: (app, map) => {
          events.push(`signAdHoc:${app}:${map.size}`);
          return Promise.resolve();
        },
      });
      expect(events).toStrictEqual([
        "step:mac",
        `archive:${configuration}:/out/Life.xcarchive`,
        "step:sign",
        "signAdHoc:/out/Life.xcarchive/Products/Applications/Life.app:1",
      ]);
    }
  );

  it("every bundle has the entitlements its target declares, with no Xcode variable left", async () => {
    const targets = otaTargetsOf("com.example.life");
    const parsedProject = z
      .object({
        targets: z.record(
          z.string(),
          z.object({
            entitlements: z.object({ path: z.string().optional() }).optional(),
          })
        ),
      })
      .parse(project);
    const declaredPaths = Object.values(parsedProject.targets).flatMap(
      (target) => target.entitlements?.path ?? []
    );
    expect(new Set(targets.map((t) => t.entitlements))).toStrictEqual(
      new Set(declaredPaths)
    );
    const declared = await declaredEntitlements(targets, {
      baseBundleId: "com.example.life",
      teamId: "TEAM",
    });
    expect([...declared.values()].join("")).not.toContain("$(");
    expect(declared.get("com.example.life")).toContain("aps-environment");
    expect(declared.get("com.example.life.notification-service")).toContain(
      "TEAM.com.example.life"
    );
  });

  it("a release compiles with its own version and the entitlements of its own tree", async () => {
    expect(
      phoneArchiveCommand({ ...archive, marketingVersion: "1.4.0" })
    ).toContain("MARKETING_VERSION=1.4.0");
    expect(phoneArchiveCommand(archive).join(" ")).not.toContain("MARKETING");
    await withScratchDir("life-pinned-", async (ios) => {
      await Bun.write(
        join(ios, "Life.entitlements"),
        "pinned $(PHONE_BUNDLE_ID)"
      );
      const declared = await declaredEntitlements(
        [
          {
            bundleId: "com.example.life",
            entitlements: "Life.entitlements",
            name: "Life",
            profileName: "Life",
          },
        ],
        { baseBundleId: "com.example.life", teamId: "TEAM" },
        ios
      );
      expect(declared.get("com.example.life")).toBe("pinned com.example.life");
    });
  });

  it("inner bundles are signed before the ones that contain them", async () => {
    await withScratchDir(
      "life-bundles-",
      async (dir: string): Promise<void> => {
        const app = join(dir, "Life.app");
        await mkdir(join(app, "PlugIns/A.appex"), { recursive: true });
        await mkdir(join(app, "Watch/W.app/PlugIns/B.appex"), {
          recursive: true,
        });
        const bundles = (await signedBundlesOf(app)).map((path) =>
          path.slice(dir.length)
        );
        expect(bundles).toHaveLength(4);
        expect(bundles[0]).toBe("/Life.app/Watch/W.app/PlugIns/B.appex");
        expect(bundles.at(-1)).toBe("/Life.app");
      }
    );
  });

  it.skipIf(process.platform !== "darwin")(
    "the app and everything in it take the release's version, so iOS takes it over TestFlight's",
    async () => {
      await withScratchDir("life-version-", async (dir) => {
        const app = join(dir, "Life.app");
        const plists = [
          "Info.plist",
          "PlugIns/A.appex/Info.plist",
          "Watch/W.app/Info.plist",
          "Watch/W.app/PlugIns/B.appex/Info.plist",
        ].map((path) => join(app, path));
        await Promise.all(
          plists.map((plist) =>
            Bun.write(
              plist,
              '<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>1.0</string></dict></plist>'
            )
          )
        );
        await setMarketingVersion(app, "1.8.1");
        const named = await Promise.all(
          plists.map((plist) => Bun.file(plist).text())
        );
        expect(
          named.map((text) => text.includes("<string>1.8.1</string>"))
        ).toStrictEqual([true, true, true, true]);
      });
    }
  );
});

describe("phone build on GitHub", () => {
  it("the run is the one GitHub says it started", () => {
    expect(runIdOf("https://x.test/actions/runs/12\n")).toBe("12");
    expect(() => runIdOf("Created workflow_dispatch event")).toThrow("no run");
  });

  it("the Mac compiles unless GitHub is asked for", () => {
    expect(parseCliArgs([]).compileOnGitHub).toBe(false);
    expect(parseCliArgs(["--compile-on", "github"]).compileOnGitHub).toBe(true);
    expect(() => parseCliArgs(["--compile-on", "elsewhere"])).toThrow(
      "mac or github"
    );
  });

  // Regression case: phone-build-wrong-commit
  it("only an app stamped with the requested commit is accepted", () => {
    const commit = `159d71e2f8${"0".repeat(FULL_SHA - "159d71e2f8".length)}`;
    expect(isStampOf("159d71e2f8", commit)).toBe(true);
    expect(isStampOf("159d71e", commit)).toBe(true);
    for (const stamp of ["", "159d", "159d71e2f8+", "nogit", "309c19f860"]) {
      expect(isStampOf(stamp, commit)).toBe(false);
    }
  });

  it("a downloaded app of another commit is refused before it is signed", async () => {
    await withScratchDir("life-wrong-", async (dir: string): Promise<void> => {
      const packed = join(dir, "packed");
      await Bun.write(
        join(
          packed,
          "Life.xcarchive",
          "Products",
          "Applications",
          "Life.app",
          "build-stamp.txt"
        ),
        "abcdef0\n"
      );
      const gh = async (args: string[]): Promise<string> => {
        if (args[1] === "download") {
          const tar = join(args.at(-1) ?? "", "phone-archive.tar.gz");
          await execOk(["tar", "-czf", tar, "-C", packed, "Life.xcarchive"]);
        }
        return args[1] === "view"
          ? "completed"
          : "https://x.test/actions/runs/12";
      };
      await expect(
        archivePhoneOnGitHub({
          archivePath: join(dir, "out/Life.xcarchive"),
          commit: "159d71e2f8",
          declared: new Map(),
          gh,
          onStep: () => Promise.resolve(),
        })
      ).rejects.toThrow("It compiled abcdef0, not 159d71e2f8");
    });
  });
});

describe("phone build when GitHub fails", () => {
  // Regression case: phone-build-github-fails
  it("the Mac compiles when GitHub fails, and only then", async () => {
    let macBuilds = 0;
    const onMac = async (): Promise<string> => {
      macBuilds += 1;
      return await Promise.resolve("mac");
    };
    expect(
      await archiveWithFallback(() => Promise.resolve("github"), onMac)
    ).toBe("github");
    expect(macBuilds).toBe(0);
    expect(
      await archiveWithFallback(
        () => Promise.reject(new Error("timed out")),
        onMac
      )
    ).toBe("mac");
    expect(macBuilds).toBe(1);
  });

  it("never falls back to this Mac when GitHub's Archive or 1 MB launch check failed", async () => {
    let macBuilds = 0;
    const onMac = (): Promise<string> => {
      macBuilds += 1;
      return Promise.resolve("mac");
    };
    await expect(
      archiveWithFallback(
        () => Promise.reject(new ArchiveStepFailed("Archive failed")),
        onMac
      )
    ).rejects.toThrow(ArchiveStepFailed);
    await expect(
      archiveWithFallback(
        () => Promise.reject(new LaunchCheckFailed("died under 1024K stack")),
        onMac
      )
    ).rejects.toThrow(LaunchCheckFailed);
    expect(macBuilds).toBe(0);
  });

  it("a run that fails or times out is cancelled, and stays a failure", async () => {
    const calls: string[] = [];
    const failing = (args: string[]): Promise<string> => {
      calls.push(args.slice(0, 3).join(" "));
      return args[1] === "view"
        ? Promise.resolve("in_progress\n")
        : Promise.reject(new Error(args[1]));
    };
    await expect(finishRun(failing, "12")).rejects.toThrow("watch");
    expect(calls).toStrictEqual([
      "run view 12",
      "run watch 12",
      "run view 12",
      "run cancel 12",
    ]);
  });

  // Regression case: phone-build-no-runner (7b348c56d: 35 min without a Mac left the fallback too little time)
  it("a job no Mac picks up is cancelled at the queue's limit, never watched", async () => {
    const calls: string[] = [];
    const queued = (args: string[]): Promise<string> => {
      calls.push(args[1] ?? "");
      return Promise.resolve("queued\n");
    };
    await expect(
      finishRun(queued, "12", { limit: 20, poll: 5 })
    ).rejects.toThrow("GitHub gave no Mac");
    expect(calls).not.toContain("watch");
    expect(calls.at(-1)).toBe("cancel");
  });

  it("a job a Mac picks up after waiting is watched to its end, past an unanswered read", async () => {
    const calls: string[] = [];
    const answers = ["pending\n", undefined, "in_progress\n"];
    const late = (args: string[]): Promise<string> => {
      calls.push(args[1] ?? "");
      const answer = args[1] === "view" ? answers.shift() : "";
      return answer === undefined
        ? Promise.reject(new Error("network"))
        : Promise.resolve(answer);
    };
    await finishRun(late, "12", { limit: 5000, poll: 1 });
    expect(calls).toStrictEqual(["view", "view", "view", "watch"]);
  });

  // Regression case: phone-build-no-secrets
  it("the public phone build reads the repo only and holds no secret", async () => {
    const source = await Bun.file(
      join(import.meta.dir, "../../.github/workflows/phone-build.yml")
    ).text();
    const parsedWorkflow = z
      .object({
        on: z.record(z.string(), z.unknown()),
        permissions: z.record(z.string(), z.unknown()),
      })
      .parse(workflow);
    expect(parsedWorkflow.permissions).toStrictEqual({ contents: "read" });
    expect(Object.keys(parsedWorkflow.on)).toStrictEqual(["workflow_dispatch"]);
    expect(source).not.toContain("secrets.");
    expect(source).not.toContain("environment:");
  });
});

describe("phone release scheduling", () => {
  it.each(["success", "failure", "lost"])(
    "restores local exclusion after %s",
    async (result) => {
      using state = testWorkspace();
      // Swap stays high after success. For fallback it clears on the second probe.
      memoryShims(state.path, 75, 20_001);
      const probes = Bun.file(join(state.path, "probes"));
      if (result === "failure") {
        await Bun.write(
          join(state.path, "bin/sysctl"),
          `#!/bin/sh
swap=20001
[ -f "$LIFE_TOOLS_STATE/probes" ] && swap=0
echo "$swap" >> "$LIFE_TOOLS_STATE/probes"
echo "total = 0M used = \${swap}M free = 0M"
`
        );
      }
      const driver = join(state.path, "driver.ts");
      await Bun.write(
        driver,
        `
      import {archiveWithFallback, compileRemotely} from ${JSON.stringify(join(import.meta.dir, "phone-ci-archive"))};
      import {existsSync,unlinkSync} from "node:fs";
      const dir = process.env.LIFE_TOOLS_STATE + "/check.lock.release";
      const remote = () => existsSync(dir + "/remote." + process.env.HEAVY_RELEASE_OWNER);
      const outcome = await archiveWithFallback(
        () => compileRemotely(async () => {
          console.log("remote",remote());
          if (process.env.RESULT === "lost") unlinkSync(dir+"/pid");
          if (process.env.RESULT !== "success") throw Error("failed");
          return "download";
        }),
        async () => "fallback"
      );
      console.log(outcome,remote());
    `
      );
      const child = Bun.spawn(
        ["bash", "tools/heavy.sh", process.execPath, driver],
        {
          env: {
            ...laneEnv(state.path, "release"),
            PATH: `${state.path}/bin:${process.env.PATH ?? ""}`,
            LIFE_HEAVY_POLL: "0.1",
            RESULT: result,
          },
          stderr: "pipe",
          stdout: "pipe",
          timeout: 15_000,
        }
      );
      const output = await new Response(child.stdout).text();
      const errors = await new Response(child.stderr).text();
      expect(output, errors).toContain("remote true");
      expect(await child.exited, errors).toBe(result === "lost" ? 1 : 0);
      expect(errors.includes("Release lock lost")).toBe(result === "lost");
      expect(output.includes("fallback")).toBe(result === "failure");
      expect(output.includes("download false")).toBe(result === "success");
      expect(output).not.toContain("fallback true");
      const readings = (await probes.exists()) ? await probes.text() : "";
      expect(readings).toBe(result === "failure" ? "20001\n0\n" : "");
      expect(
        await Bun.file(
          join(state.path, "check.lock.release", `remote.${child.pid}`)
        ).exists()
      ).toBe(result === "lost"); // Never remove files after losing the lock.
    },
    30_000
  );
});

describe("archiveFailureOf", () => {
  it("names the compiler's error from stdout, not only stderr's placeholder noise (7ea2225c1)", () => {
    const stdout =
      "/x/LifeStore+Settings.swift:105:69: error: main actor-isolated static method 'sign' cannot be called from outside of the actor\n";
    const stderr =
      "2026-12-21 11:09:36.546 xcodebuild[66250:51933376] [MT] IDESchemeActionsInvocationRecord: Device <DVTiPhonePlaceholder> is missing operatingSystemVersion.\n** ARCHIVE FAILED **\n";
    const message = archiveFailureOf(stdout, stderr);
    expect(message.split("\n")[1]).toContain(
      "LifeStore+Settings.swift:105:69: error: main actor-isolated"
    );
    expect(message).toContain("** ARCHIVE FAILED **");
  });
});
