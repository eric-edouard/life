import { describe, expect, it } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkCodexHome, linkedCodexHome } from "../../core/codex-login";
import { askCodexWith, readCodexReadiness, signInCodex } from "./codex";
import type { CodexResolveResult, StagedCodexBinary } from "./codex-binary";
import type { CodexReadiness, CodexVerificationReport } from "./codex-verify";
import { verifyCodexBinary } from "./codex-verify";

const PRIVATE_DIR_MODE = 0o700;
const SHA_HEX_LEN = 64;
const FAKE_BIN_SIZE = 128;
const SHORT_LOGIN_TIMEOUT_MS = 120;

const withTempDir = async <T>(
  prefix: string,
  fn: (dir: string) => Promise<T>
): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  await chmod(dir, PRIVATE_DIR_MODE);
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
};

const stagedAt = (tag: string, stagedPath: string): StagedCodexBinary => ({
  identity: {
    ctimeMs: 1,
    dev: 1,
    ino: 1,
    mtimeMs: 1,
    path: stagedPath,
    sha256: tag.repeat(SHA_HEX_LEN),
    size: FAKE_BIN_SIZE,
  },
  sourcePath: "/src/codex",
  stagedPath,
});

const verifiedReport = (): Promise<CodexVerificationReport> =>
  Promise.resolve({
    callerMode: "memory",
    detail: "verified",
    executedTools: [],
    exitCode: 0,
    exposedTools: [],
    finalText: '{"ok":true}',
    leakedSentinels: [],
    model: "gpt-6.3-astra",
    ok: true,
    persistedSessions: [],
  });

const writeLoginAwareFakeCodex = async (dir: string): Promise<string> => {
  const binPath = join(dir, "login-codex.sh");
  const script = [
    "#!/bin/sh",
    `if [ "$1" = debug ]; then echo '{"models":[{"slug":"gpt-6.3-astra","base_instructions":""}]}'; exit 0; fi`,
    'if [ "$1" = "login" ] && [ "$2" = "status" ]; then',
    '  test -f "$CODEX_HOME/auth.json" && exit 0',
    '  echo "Not logged in" >&2',
    "  exit 1",
    "fi",
    'out=""',
    'while [ "$#" -gt 0 ]; do',
    '  if [ "$1" = "-o" ]; then out="$2"; shift 2; continue; fi',
    "  shift",
    "done",
    'printf \'{"answer":"ok"}\' > "$out"',
    "exit 0",
    "",
  ].join("\n");
  await writeFile(binPath, script);
  await chmod(binPath, PRIVATE_DIR_MODE);
  return binPath;
};

const catchErrorName = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
    return "no_error";
  } catch (error) {
    return error instanceof Error ? error.name : String(error);
  }
};

const runOpposingHomesScenario = async (
  dir: string
): Promise<{
  signedInAnswer: string;
  signedInReadiness: CodexReadiness;
  signedOutAskError: string;
  signedOutReadiness: CodexReadiness;
}> => {
  const signedInHome = join(dir, "home-in");
  const signedOutHome = join(dir, "home-out");
  await Promise.all([
    mkdir(signedInHome, { mode: PRIVATE_DIR_MODE, recursive: true }),
    mkdir(signedOutHome, { mode: PRIVATE_DIR_MODE, recursive: true }),
  ]);
  await writeFile(join(signedInHome, "auth.json"), '{"token":"ok"}');
  const fakeBin = await writeLoginAwareFakeCodex(dir);
  const resolveBinary = (): Promise<CodexResolveResult> =>
    Promise.resolve({
      binary: stagedAt("9", fakeBin),
      ok: true,
      rejections: [],
    });
  const call = {
    dir,
    images: [],
    input: { hi: true },
    llm: {
      effort: "low" as const,
      engine: "codex" as const,
      model: "gpt-6.3-astra",
    },
    system: "SYS",
  };
  const [signedInReadiness, signedOutReadiness, ans, signedOutAskError] =
    await Promise.all([
      readCodexReadiness({
        codexHome: signedInHome,
        resolveBinary,
        verifyBinary: verifiedReport,
      }),
      readCodexReadiness({
        codexHome: signedOutHome,
        resolveBinary,
        verifyBinary: verifiedReport,
      }),
      askCodexWith(call, {
        codexHome: signedInHome,
        resolveBinary,
        verifyBinary: verifiedReport,
      }),
      catchErrorName((): Promise<unknown> =>
        askCodexWith(call, {
          codexHome: signedOutHome,
          resolveBinary,
          verifyBinary: verifiedReport,
        })
      ),
    ]);
  return {
    signedInAnswer: ans.text,
    signedInReadiness,
    signedOutAskError,
    signedOutReadiness,
  };
};

const runLoginOperationalStates = async (
  dir: string
): Promise<
  [CodexReadiness, CodexReadiness, CodexReadiness, CodexReadiness]
> => {
  const emptyHome = join(dir, "empty-home");
  const slowBin = join(dir, "slow-login.sh");
  const brokenConfigBin = join(dir, "broken-config-login.sh");
  await mkdir(emptyHome, { mode: PRIVATE_DIR_MODE, recursive: true });
  const fakeBin = await writeLoginAwareFakeCodex(dir);
  await Promise.all([
    writeFile(slowBin, "#!/bin/sh\nexec sleep 2\n"),
    writeFile(
      brokenConfigBin,
      '#!/bin/sh\necho "Error loading config at /dev/null/no auth: not a directory" >&2\nexit 1\n'
    ),
  ]);
  await Promise.all([
    chmod(slowBin, PRIVATE_DIR_MODE),
    chmod(brokenConfigBin, PRIVATE_DIR_MODE),
  ]);
  const resolveAt =
    (binPath: string): (() => Promise<CodexResolveResult>) =>
    (): Promise<CodexResolveResult> =>
      Promise.resolve({
        binary: stagedAt("7", binPath),
        ok: true,
        rejections: [],
      });
  return await Promise.all([
    readCodexReadiness({
      codexHome: emptyHome,
      resolveBinary: resolveAt(fakeBin),
      verifyBinary: verifiedReport,
    }),
    readCodexReadiness({
      codexHome: emptyHome,
      loginTimeoutMs: SHORT_LOGIN_TIMEOUT_MS,
      resolveBinary: resolveAt(slowBin),
      verifyBinary: verifiedReport,
    }),
    readCodexReadiness({
      codexHome: emptyHome,
      resolveBinary: resolveAt(join(dir, "vanished-codex")),
      verifyBinary: verifiedReport,
    }),
    readCodexReadiness({
      codexHome: emptyHome,
      resolveBinary: resolveAt(brokenConfigBin),
      verifyBinary: verifiedReport,
    }),
  ]);
};

describe("codex verified readiness: effective codexHome parity", (): void => {
  it("uses the same effective codexHome across readiness and execution for opposing login states", async (): Promise<void> => {
    await withTempDir(
      "life-codex-homes-",
      async (dir: string): Promise<void> => {
        const out = await runOpposingHomesScenario(dir);
        expect(out.signedInReadiness).toStrictEqual({
          installed: true,
          signedIn: true,
          trusted: true,
          verified: true,
        });
        expect(out.signedInAnswer).toBe('{"answer":"ok"}');
        expect(out.signedOutReadiness).toMatchObject({
          failure: "signed_out",
          installed: true,
          signedIn: false,
          trusted: true,
          verified: true,
        });
        expect(out.signedOutAskError).toBe("signed_out");
      }
    );
  });
});

describe("codex verified readiness: operational login states", (): void => {
  it("distinguishes login auth rejection, timeout, missing binary, and exit-1 config failure", async (): Promise<void> => {
    await withTempDir(
      "life-codex-login-ops-",
      async (dir: string): Promise<void> => {
        const [authReject, timedOut, execFail, configFail] =
          await runLoginOperationalStates(dir);
        expect(authReject).toMatchObject({
          failure: "signed_out",
          installed: true,
          signedIn: false,
          trusted: true,
          verified: true,
        });
        expect(timedOut).toMatchObject({
          failure: "timed_out",
          installed: true,
          signedIn: false,
          trusted: true,
          verified: true,
        });
        expect(execFail).toMatchObject({
          failure: "cli_error",
          installed: false,
          signedIn: false,
          trusted: false,
          verified: false,
        });
        expect(configFail).toMatchObject({
          failure: "cli_error",
          installed: true,
          signedIn: false,
          trusted: true,
          verified: true,
        });
      }
    );
  });
});

describe("codex verified readiness: transient launch failure recovery", (): void => {
  it("classifies probe launch ENOENT as cli_error, evicts it from cache, and recovers on retry", async (): Promise<void> => {
    await withTempDir(
      "life-codex-launch-err-",
      async (dir: string): Promise<void> => {
        const vanished = stagedAt("6", join(dir, "missing-staged-codex"));
        const cache = new Map<string, Promise<CodexVerificationReport>>();
        const first = await verifyCodexBinary(vanished, {
          cache,
          callerMode: "memory",
          model: "gpt-6.3-astra",
        });
        expect(first.ok).toBe(false);
        expect(first.failure).toBe("cli_error");
        const recovered = await verifyCodexBinary(vanished, {
          cache,
          callerMode: "memory",
          model: "gpt-6.3-astra",
          runProbe: verifiedReport,
        });
        expect(recovered.ok).toBe(true);
        const readiness = await readCodexReadiness({
          resolveBinary: (): Promise<CodexResolveResult> =>
            Promise.resolve({ binary: vanished, ok: true, rejections: [] }),
        });
        expect(readiness).toMatchObject({
          failure: "cli_error",
          installed: false,
          signedIn: false,
          trusted: false,
          verified: false,
        });
        expect(readiness.message).not.toContain("Update @openai/codex");
      }
    );
  });
});

const runUncreatedHomeCases = async (
  dir: string
): Promise<[CodexReadiness, CodexReadiness, CodexReadiness]> => {
  const missingHomeBin = join(dir, "missing-home-codex.sh");
  const incompatibleBin = join(dir, "exit-2-codex.sh");
  await Promise.all([
    writeFile(
      missingHomeBin,
      '#!/bin/sh\necho "Error: CODEX_HOME points to \\"$CODEX_HOME\\", but that path does not exist" >&2\nexit 1\n'
    ),
    writeFile(
      incompatibleBin,
      '#!/bin/sh\necho "error: unexpected argument login" >&2\nexit 2\n'
    ),
  ]);
  await Promise.all([
    chmod(missingHomeBin, PRIVATE_DIR_MODE),
    chmod(incompatibleBin, PRIVATE_DIR_MODE),
  ]);
  const uncreatedHome = join(dir, "never-created-home");
  const probeAt = (binPath: string): Promise<CodexReadiness> =>
    readCodexReadiness({
      codexHome: uncreatedHome,
      resolveBinary: (): Promise<CodexResolveResult> =>
        Promise.resolve({
          binary: stagedAt("5", binPath),
          ok: true,
          rejections: [],
        }),
      verifyBinary: verifiedReport,
    });
  return await Promise.all([
    probeAt(missingHomeBin),
    probeAt(incompatibleBin),
    probeAt(join(dir, "vanished-bin")),
  ]);
};

describe("uncreated-codex-home-login-status: codex verified readiness", (): void => {
  it("classifies exit-1 missing home as signed_out while keeping exit-2 and vanished binary as cli_error", async (): Promise<void> => {
    await withTempDir(
      "life-codex-uncreated-",
      async (dir: string): Promise<void> => {
        const [signedOut, exitTwo, missingBin] =
          await runUncreatedHomeCases(dir);
        expect(signedOut).toMatchObject({
          failure: "signed_out",
          installed: true,
          signedIn: false,
          trusted: true,
          verified: true,
        });
        expect(exitTwo).toMatchObject({
          failure: "cli_error",
          installed: true,
          signedIn: false,
          trusted: true,
          verified: true,
        });
        expect(missingBin).toMatchObject({
          failure: "cli_error",
          installed: false,
          signedIn: false,
          trusted: false,
          verified: false,
        });
      }
    );
  });
});

describe("codex verified sign-in", (): void => {
  it("refuses sign-in on untrusted local binary and uses verified stagedPath for distinct homes", async (): Promise<void> => {
    await withTempDir(
      "life-codex-signin-",
      async (dir: string): Promise<void> => {
        const calls: [string, string | undefined][] = [];
        const runExec = (
          cmd: string[],
          opts?: { env?: Record<string, string | undefined> }
        ): Promise<{ code: 0; timedOut: false }> => {
          calls.push([cmd[0] ?? "", opts?.env?.CODEX_HOME]);
          return Promise.resolve({ code: 0, timedOut: false });
        };
        const untrustedCode = await signInCodex({
          codexHome: join(dir, "home"),
          isOwn: true,
          resolveBinary: (): Promise<CodexResolveResult> =>
            Promise.resolve({
              kind: "untrusted_cli",
              message: "bad sig",
              ok: false,
              rejections: [],
            }),
          runExec,
        });
        expect(untrustedCode).toBe(1);
        expect(calls).toStrictEqual([]);
        const homeDir = join(dir, "life-home");
        const okCode = await signInCodex({
          codexHome: homeDir,
          isOwn: true,
          resolveBinary: (): Promise<CodexResolveResult> =>
            Promise.resolve({
              binary: stagedAt("4", "/staged/verified-codex"),
              ok: true,
              rejections: [],
            }),
          runExec,
        });
        expect(okCode).toBe(0);
        expect(calls).toStrictEqual([
          ["/staged/verified-codex", undefined],
          ["/staged/verified-codex", homeDir],
        ]);
      }
    );
  });
});

describe("codex second sign-in", (): void => {
  it("says so before Life's own home asks a second browser sign-in, and not when it is already signed in", async (): Promise<void> => {
    await withTempDir(
      "life-codex-second-",
      async (dir: string): Promise<void> => {
        const run = async (lifeHomeSignedIn: boolean): Promise<string[]> => {
          const said: string[] = [];
          const runExec = (
            cmd: string[],
            opts?: { env?: Record<string, string | undefined> }
          ): Promise<{ code: 0 | 1; timedOut: false }> => {
            const isLifeHome = opts?.env?.CODEX_HOME === join(dir, "life");
            said.push(
              `${cmd.slice(1).join(" ")}${isLifeHome ? " (life)" : ""}`
            );
            const isStatus = cmd[2] === "status";
            const code = isStatus && isLifeHome && !lifeHomeSignedIn ? 1 : 0;
            return Promise.resolve({ code, timedOut: false });
          };
          const code = await signInCodex({
            codexHome: join(dir, "life"),
            isOwn: true,
            onSecondSignIn: (): void => {
              said.push("one more sign-in");
            },
            resolveBinary: (): Promise<CodexResolveResult> =>
              Promise.resolve({
                binary: stagedAt("4", "/staged/verified-codex"),
                ok: true,
                rejections: [],
              }),
            runExec,
          });
          expect(code).toBe(0);
          return said;
        };
        expect(await run(false)).toStrictEqual([
          "login status",
          "login status (life)",
          "one more sign-in",
          "login (life)",
        ]);
        expect(await run(true)).toStrictEqual([
          "login status",
          "login status (life)",
        ]);
      }
    );
  });
});

describe("Mac ChatGPT login", () => {
  const run = (
    root: string,
    mode: "setup" | "link" | undefined,
    authenticated = "Logged in using ChatGPT"
  ) => {
    const home = join(root, "codex");
    const calls: string[] = [];
    let signedIn = false;
    return signInCodex({
      mac: { root, personal: root },
      codexHome: home,
      mode,
      isOwn: true,
      onLinked: () => {
        calls.push("linked");
      },
      resolveBinary: () =>
        Promise.resolve({
          ok: true as const,
          binary: stagedAt("f", "/verified/codex"),
          rejections: [],
        }),
      runExec: (args, opts) => {
        const scope = opts?.env?.CODEX_HOME === home ? "life" : "native";
        if (args[2] === "status") {
          return Promise.resolve({
            code: signedIn ? 0 : 1,
            stderr: signedIn ? authenticated : "Not logged in",
            timedOut: false,
          });
        }
        calls.push(scope);
        signedIn = true;
        return Promise.resolve({ code: 0, timedOut: false });
      },
    }).then((code) => ({ code, calls }));
  };
  it("uses a single isolated login on a clean Mac and remembers the selection even after sign-out", async () => {
    await withTempDir("codex-fresh-", async (root) => {
      expect(await run(root, "setup")).toEqual({
        code: 0,
        calls: ["life", "linked"],
      });
      expect(linkedCodexHome(root, true)).toBe(join(root, "codex"));
      expect(linkedCodexHome(root, false)).toBeUndefined();
      expect(await run(root, undefined)).toEqual({
        code: 0,
        calls: ["life", "linked"],
      });
    });
  });
  for (const prior of [".codex", "voice-quiet/codex", "codex"]) {
    it("preserves " + prior + " until explicit linking", async () => {
      await withTempDir("codex-existing-", async (root) => {
        const dir = join(root, prior);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "auth.json"), "fixture");
        expect((await run(root, "setup")).calls).not.toContain("linked");
        expect(linkedCodexHome(root, true)).toBeUndefined();
        expect(await run(root, "link")).toEqual({
          code: 0,
          calls: ["life", "linked"],
        });
        expect(await Bun.file(join(dir, "auth.json")).text()).toBe("fixture");
      });
    });
  }
  it("rejects API key logins and refuses home instructions even after verification", async () => {
    await withTempDir("codex-refuse-", async (root) => {
      expect((await run(root, "link", "Logged in using an API key")).code).toBe(
        1
      );
      expect(linkedCodexHome(root, true)).toBeUndefined();
      const home = join(root, "codex");
      checkCodexHome(home);
      await symlink("missing", join(home, "auth.json"));
      expect(() => checkCodexHome(home)).toThrow();
      await rm(join(home, "auth.json"));
      await symlink("missing", join(home, "AGENTS.override.md"));
      expect(() => checkCodexHome(home)).toThrow();
      await rm(join(home, "AGENTS.override.md"));
      await writeFile(join(home, "AGENTS.md"), "fixture");
      expect(() => checkCodexHome(home)).toThrow();
      await symlink(home, join(root, "redirect"));
      expect(() => checkCodexHome(join(root, "redirect"))).toThrow();
    });
  });
});

it("leaves the Mac unlinked if sign-in is cancelled and permits a fresh retry", async () => {
  await withTempDir("codex-cancelled-", async (root) => {
    const controller = new AbortController();
    const opts = {
      mac: { root, personal: root },
      codexHome: join(root, "codex"),
      mode: "setup" as const,
      isOwn: true,
      resolveBinary: () =>
        Promise.resolve({
          ok: true as const,
          binary: stagedAt("f", "/verified/codex"),
          rejections: [],
        }),
    };
    expect(
      await signInCodex({
        ...opts,
        signal: controller.signal,
        runExec: (args) => {
          if (args[2] !== "status") controller.abort();
          return Promise.resolve({ code: 1, timedOut: false });
        },
      })
    ).toBe(1);
    expect(linkedCodexHome(root, true)).toBeUndefined();
    expect(
      await signInCodex({
        ...opts,
        runExec: () =>
          Promise.resolve({
            code: 0,
            stdout: "Logged in using ChatGPT",
            timedOut: false,
          }),
      })
    ).toBe(0);
    expect(linkedCodexHome(root, true)).toBe(opts.codexHome);
  });
});
