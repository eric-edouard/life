import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import process from "node:process";

import { exec, execOk } from "@life/server/src/core/proc";
import { z } from "zod";

import workflow from "../../.github/workflows/phone-build.yml";
import { laneEnv } from "../gates/heavy-job-fixture";
import { withScratchDir } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import {
  acceptArchive,
  ArchiveStepFailed,
  archivePhoneAway,
  compileCommandOf,
  NoPhoneArchive,
  runCompileCommand,
} from "./phone-ci-archive";
import { LAUNCH_FAILED_EXIT, LaunchCheckFailed } from "./phone-launch-check";

// The owner's compile command (LIFE_PHONE_COMPILE): made-up commands and a made-up GitHub, never a real compile.

const MODULE = JSON.stringify(join(import.meta.dir, "phone-ci-archive"));
const COMMIT = "159d71e2f8";
const Seen = z.object({
  args: z.array(z.string()),
  cwd: z.string(),
  env: z.array(z.string()),
  folder: z.array(z.string()),
  found: z.string(),
});
const Workflow = z.object({
  jobs: z.record(
    z.string(),
    z.object({ steps: z.array(z.object({ name: z.string().optional() })) })
  ),
});
const BUNDLES = ["", "PlugIns/A.appex"];
interface Contents {
  bundles?: string[];
  stamp?: string;
  dsyms?: string[];
}
type Fault = Contents | "cut" | "nothing";
const DECLARED = new Map([
  ["a.life", ""],
  ["a.life.a", ""],
]);

const script = async (path: string, text: string): Promise<string> => {
  await Bun.write(path, text);
  await chmod(path, 0o755);
  return path;
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A killed process stays a zombie for a moment. */
const waitUntil = async (
  done: () => boolean,
  tries = 200
): Promise<boolean> => {
  if (done() || tries === 0) {
    return done();
  }
  await Bun.sleep(20);
  return await waitUntil(done, tries - 1);
};

const pidIn = async (file: string): Promise<number> => {
  await waitUntil(() => existsSync(file));
  await Bun.sleep(20);
  return Number(await Bun.file(file).text());
};

/** A packed archive of two made-up bundles, less what a case leaves out. */
const pack = async (
  dir: string,
  {
    bundles = BUNDLES,
    stamp = COMMIT,
    dsyms = ["Life.app", "A.appex"],
  }: Contents = {}
): Promise<string> => {
  const archive = join(dir, "packed/Life.xcarchive");
  const app = join(archive, "Products/Applications/Life.app");
  await Promise.all(
    bundles.map((bundle) => mkdir(join(app, bundle), { recursive: true }))
  );
  await Bun.write(join(app, "build-stamp.txt"), `${stamp}\n`);
  await Promise.all(
    dsyms.map((name) =>
      Bun.write(join(archive, "dSYMs", `${name}.dSYM/x`), "x")
    )
  );
  const tar = join(dir, "packed.tar.gz");
  await execOk(["tar", "-czf", tar, "-C", dirname(archive), "Life.xcarchive"]);
  return tar;
};

/** GitHub as `gh` shows it: the run ends as `ends` says; a download brings nothing unless `tar` is given. */
const github = (
  ends:
    | "no Mac"
    | "success"
    | "Archive failed"
    | "Simulator unavailable"
    | "another step"
    | "unreadable",
  tar?: string
) => {
  const calls: string[] = [];
  const gh = async (args: string[]): Promise<string> => {
    calls.push(args[1] ?? "");
    // No Mac: the dispatch itself fails, so nothing polls a queue.
    if (ends === "no Mac") {
      throw new Error("GitHub gave no Mac");
    }
    if (args[1] === "watch" && ends !== "success") {
      throw new Error("run failed");
    }
    if (args.includes("--log-failed")) {
      return "Archive  Chat too slow: 450000000000 instructions, main thread: Rows.lookup\n";
    }
    if (args.includes("conclusion,jobs")) {
      if (ends === "unreadable") {
        throw new Error("network");
      }
      return ends === "Archive failed" ? "failure\n" : "";
    }
    if (args[1] === "view") {
      return "completed";
    }
    if (args[1] === "download" && tar !== undefined) {
      await execOk([
        "cp",
        tar,
        join(args.at(-1) ?? "", "phone-archive.tar.gz"),
      ]);
    }
    return "https://x.test/actions/runs/12";
  };
  return { calls, gh };
};

const away = (dir: string, command: string, gh: ReturnType<typeof github>) => {
  const steps: string[] = [];
  return {
    steps,
    run: (accept?: typeof acceptArchive) =>
      archivePhoneAway({
        accept,
        archivePath: join(dir, "out/Life.xcarchive"),
        command,
        commit: COMMIT,
        declared: DECLARED,
        gh: gh.gh,
        isCommittedRelease: true,
        onStep: (step) => Promise.resolve(steps.push(step)),
      }),
  };
};

/** A command that hands back `tar` as its archive. */
const giving = (dir: string, tar: string): Promise<string> =>
  script(join(dir, "give"), `#!/bin/sh\ncp '${tar}' "$2"\n`);

describe("phone compile command", () => {
  it("applies only to a build compiled away, and empty is unset", () => {
    expect(compileCommandOf(true, "/x/compile")).toBe("/x/compile");
    expect(compileCommandOf(true, "  ")).toBeUndefined();
    expect(compileCommandOf(true, undefined)).toBeUndefined();
    expect(compileCommandOf(false, "/x/compile")).toBeUndefined();
  });

  it("an accepted archive from the command never calls GitHub", async () => {
    await withScratchDir("life-away-", async (dir) => {
      const hub = github("success");
      const route = away(dir, await giving(dir, await pack(dir)), hub);
      expect(await route.run(() => Promise.resolve("1"))).toStrictEqual({
        build: "1",
        compiled: "by the command",
      });
      expect(hub.calls).toStrictEqual([]);
      expect(route.steps).toStrictEqual(["remote", "sign"]);
    });
  });

  // Regression case: phone-build-no-secrets
  it("the command sees no value of the checkout's .env, gets the sha and a fresh empty folder", async () => {
    await withScratchDir("life-env-", async (dir) => {
      const report = join(dir, "report.json");
      const command = await script(
        join(dir, "command.ts"),
        `#!${process.execPath}
import { readdirSync } from "node:fs";
await Bun.write(${JSON.stringify(report)}, JSON.stringify({
  args: process.argv.slice(2), env: Object.keys(process.env), found: process.env.MADE_UP_SECRET ?? "", folder: readdirSync("."), cwd: process.cwd(),
}));
`
      );
      const checkout = join(dir, "checkout");
      await Bun.write(join(checkout, ".env"), "MADE_UP_SECRET=sesame\n");
      await Bun.write(
        join(checkout, "release.ts"),
        `import { runCompileCommand } from ${MODULE};
import { mkdtemp } from "node:fs/promises";
if (process.env.MADE_UP_SECRET !== "sesame") throw Error("the release did not load .env");
const folder = await mkdtemp(${JSON.stringify(join(dir, "fresh-"))});
await runCompileCommand([${JSON.stringify(command)}, ${JSON.stringify(COMMIT)}, folder + "/a.tar.gz"], folder);
`
      );
      await execOk([process.execPath, "release.ts"], { cwd: checkout });
      const seen = Seen.parse(await Bun.file(report).json());
      expect(seen.found).toBe("");
      expect(seen.folder).toStrictEqual([]);
      expect(seen.cwd).toContain("fresh-");
      expect(seen.args[0]).toBe(COMMIT);
      expect(seen.args[1]).toEndWith("a.tar.gz");
      const allowed = ["HOME", "PATH", "TMPDIR", "USER", "LOGNAME"];
      // macOS adds its own __CF_USER_TEXT_ENCODING to every process.
      expect(
        seen.env.filter(
          (key) => !(allowed.includes(key) || key.startsWith("__CF"))
        )
      ).toStrictEqual([]);
    });
  });

  it("past its limit the command's whole group is gone", async () => {
    await withScratchDir("life-late-", async (dir) => {
      const command = await script(
        join(dir, "hang"),
        "#!/bin/sh\nsleep 100 &\necho $! >child\nwait\n"
      );
      await expect(runCompileCommand([command], dir, 500)).rejects.toThrow(
        "the command exited 124"
      );
      const child = await pidIn(join(dir, "child"));
      expect(await waitUntil(() => !isAlive(child))).toBe(true);
    });
  });

  it("a child in a session of its own, holding the output, doesn't keep Life waiting", async () => {
    await withScratchDir("life-held-", async (dir) => {
      const command = await script(
        join(dir, "leave"),
        `#!${process.execPath}
const child = Bun.spawn(["sleep", "30"], { detached: true, stdio: ["inherit", "inherit", "inherit"] });
await Bun.write("child", String(child.pid));
process.exit(0);
`
      );
      await runCompileCommand([command], dir);
      const child = await pidIn(join(dir, "child"));
      expect(isAlive(child)).toBe(true);
      process.kill(child, "SIGKILL");
    });
  }, 15_000);

  it.each(["SIGTERM", "SIGINT", "SIGHUP"] as const)(
    "%s to Life ends the command's group",
    async (signal) => {
      await withScratchDir("life-stop-", async (dir) => {
        const command = await script(
          join(dir, "hang"),
          "#!/bin/sh\nsleep 100 &\necho $! >child\nwait\n"
        );
        const driver = join(dir, "driver.ts");
        await Bun.write(
          driver,
          `import { runCompileCommand } from ${MODULE};
await runCompileCommand([${JSON.stringify(command)}], ${JSON.stringify(dir)});
`
        );
        const life = Bun.spawn([process.execPath, driver], {
          stderr: "ignore",
          stdout: "ignore",
        });
        const child = await pidIn(join(dir, "child"));
        life.kill(signal);
        await life.exited;
        expect(life.signalCode).toBe(signal);
        expect(await waitUntil(() => !isAlive(child))).toBe(true);
      });
    },
    15_000
  );

  const faults: [string, Fault][] = [
    ["no file", "nothing"],
    ["a truncated file", "cut"],
    ["another commit's app", { stamp: "abcdef0123" }],
    ["a missing extension", { bundles: [""] }],
    ["a missing dSYM", { dsyms: ["Life.app"] }],
  ];
  it.each(faults)(
    "%s is refused, then GitHub is tried; with no Mac there the release waits",
    async (_, fault) => {
      await withScratchDir("life-refused-", async (dir) => {
        let command = await script(join(dir, "none"), "#!/bin/sh\nexit 0\n");
        if (fault === "cut") {
          const whole = await Bun.file(await pack(dir)).bytes();
          await Bun.write(join(dir, "cut.tar.gz"), whole.slice(0, 60));
          command = await giving(dir, join(dir, "cut.tar.gz"));
        } else if (fault !== "nothing") {
          command = await giving(dir, await pack(dir, fault));
        }
        const hub = github("no Mac");
        const route = away(dir, command, hub);
        await expect(route.run()).rejects.toThrow(NoPhoneArchive);
        expect(hub.calls).toContain("run");
        expect(route.steps).toStrictEqual(
          fault === "nothing" || fault === "cut"
            ? ["remote", "github"]
            : ["remote", "sign", "github"]
        );
      });
    }
  );

  it.each([
    ["exits 75", "#!/bin/sh\nexit 75\n", "the command exited 75"],
    ["exits 1", "#!/bin/sh\nexit 1\n", "the command exited 1"],
    ["cannot start", undefined, "missing"],
  ])("a command that %s: GitHub is tried", async (_, text, reason) => {
    await withScratchDir("life-exit-", async (dir) => {
      const command = join(dir, "missing");
      if (text !== undefined) {
        await script(command, text);
      }
      const hub = github("no Mac");
      await expect(away(dir, command, hub).run()).rejects.toThrow(reason);
      expect(hub.calls[0]).toBe("run");
    });
  });

  it("exit 65 carries only the speed summary, even between noisy build and cleanup output", async () => {
    await withScratchDir("life-slow-", async (dir) => {
      const reason =
        "Chat too slow: 450000000000 instructions, over 2x good (166000000000). Main thread: 40 Rows.lookup";
      const command = await script(
        join(dir, "slow"),
        `#!/bin/sh\nprintf '%20000s\\n' x >&2\necho '${reason}' >&2\nprintf '%20000s\\n' y >&2\nexit 65\n`
      );
      const hub = github("success");
      await expect(away(dir, command, hub).run()).rejects.toThrow(
        new LaunchCheckFailed(reason)
      );
      expect(hub.calls).toStrictEqual([]);
    });
  });

  it("carries the hosted archive slowdown into the failure too", async () => {
    await withScratchDir("hosted-slow-", async (dir) => {
      await expect(
        away(dir, "/usr/bin/false", github("Archive failed")).run()
      ).rejects.toThrow(
        "Chat too slow: 450000000000 instructions, main thread: Rows.lookup"
      );
    });
  });

  it("a command whose 1 MB launch check failed (exit 65) fails the commit and never falls back to GitHub", async () => {
    await withScratchDir("life-launch-fail-", async (dir) => {
      const command = await script(
        join(dir, "launch-fail"),
        `#!/bin/sh\nexit ${LAUNCH_FAILED_EXIT}\n`
      );
      const hub = github("success");
      await expect(away(dir, command, hub).run()).rejects.toThrow(
        "1 MB launch check failed"
      );
      expect(hub.calls).toStrictEqual([]);
    });
  });

  it.each([
    ["Archive failed", ArchiveStepFailed],
    ["Simulator unavailable", NoPhoneArchive],
    ["another step", NoPhoneArchive],
    ["unreadable", NoPhoneArchive],
  ] as const)(
    "GitHub's run failing (%s) throws the right blame",
    async (ends, blame) => {
      await withScratchDir("life-blame-", async (dir) => {
        await expect(
          away(dir, "/usr/bin/false", github(ends)).run()
        ).rejects.toThrow(blame);
      });
    }
  );

  it("GitHub's own archive that fails the checks fails the commit", async () => {
    await withScratchDir("life-bad-", async (dir) => {
      const tar = await pack(dir, { bundles: [""] });
      const failure = await away(dir, "/usr/bin/false", github("success", tar))
        .run()
        .catch((error: unknown) => error);
      expect(failure).not.toBeInstanceOf(NoPhoneArchive);
      expect(String(failure)).toContain("has 1 bundles, not 2");
    });
  });

  it("a dirty or Debug run waits before the command starts", async () => {
    await expect(
      archivePhoneAway({
        archivePath: "/nowhere",
        command: "/nowhere",
        commit: COMMIT,
        declared: DECLARED,
        gh: github("success").gh,
        isCommittedRelease: false,
        onStep: () => Promise.reject(new Error("it started")),
      })
    ).rejects.toThrow(NoPhoneArchive);
  });

  it("a release phase that can't be entered is a wait", async () => {
    using state = testWorkspace();
    const driver = join(state.path, "driver.ts");
    await Bun.write(
      driver,
      `import { archivePhoneAway, NoPhoneArchive } from ${MODULE};
import { unlinkSync } from "node:fs";
unlinkSync(process.env.LIFE_TOOLS_STATE + "/check.lock.release/pid");
const error = await archivePhoneAway({ isCommittedRelease: true }).catch((e) => e);
console.log("waits", error instanceof NoPhoneArchive);
`
    );
    const run = await exec(
      ["bash", "tools/heavy.sh", process.execPath, driver],
      {
        env: { ...process.env, ...laneEnv(state.path, "release") },
        timeout: 15_000,
      }
    );
    expect(run.stdout, run.stderr).toContain("waits true");
  }, 30_000);

  it("GitHub's blame looks at a step the workflow has", () => {
    const { jobs } = Workflow.parse(workflow);
    const steps = Object.values(jobs).flatMap((job) =>
      job.steps.map((step) => step.name)
    );
    expect(steps).toContain("Archive");
    expect(steps).toContain("Simulator unavailable");
  });

  // codesign and plutil are Apple's.
  it.skipIf(process.platform !== "darwin")(
    "a whole archive is signed ad hoc and gives its build number",
    async () => {
      await withScratchDir("life-accept-", async (dir) => {
        const app = join(dir, "Life.xcarchive/Products/Applications/Life.app");
        await mkdir(app, { recursive: true });
        await execOk(["cp", "/usr/bin/true", join(app, "Life")]);
        await Bun.write(join(app, "build-stamp.txt"), `${COMMIT}\n`);
        await Bun.write(
          join(app, "Info.plist"),
          `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>a.life</string><key>CFBundleExecutable</key><string>Life</string>
<key>CFBundleVersion</key><string>7</string></dict></plist>`
        );
        await Bun.write(join(dir, "Life.xcarchive/dSYMs/Life.app.dSYM/x"), "x");
        expect(
          await acceptArchive({
            archivePath: join(dir, "Life.xcarchive"),
            commit: COMMIT,
            declared: new Map([
              [
                "a.life",
                '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict/></plist>',
              ],
            ]),
          })
        ).toBe("7");
      });
    }
  );
});
