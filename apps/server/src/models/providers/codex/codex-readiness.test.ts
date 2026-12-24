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

import { checkCodexHome } from "../../../core/codex-login";
import {
  askCodexWith,
  codexCheckOf,
  readCodexReadiness,
  signInCodex,
} from "./codex";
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
        // Only an answer says he is signed out (#4994: one crash read as a sign-out).
        expect(
          [signedOut, exitTwo].map((r) => codexCheckOf(r).isUnread)
        ).toEqual([undefined, true]);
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
  it("refuses sign-in on untrusted local binary and uses the verified stagedPath on the given home", async (): Promise<void> => {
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
          resolveBinary: (): Promise<CodexResolveResult> =>
            Promise.resolve({
              binary: stagedAt("4", "/staged/verified-codex"),
              ok: true,
              rejections: [],
            }),
          runExec,
        });
        expect(okCode).toBe(0);
        expect(calls).toStrictEqual([["/staged/verified-codex", homeDir]]);
      }
    );
  });
});

it("refuses a Codex home that holds instructions, a linked sign-in or is itself a link", async () => {
  await withTempDir("codex-refuse-", async (root) => {
    const home = join(root, "codex");
    await mkdir(home);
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
