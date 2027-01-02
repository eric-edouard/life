import { describe, expect, it } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runModelCli } from "../cli-engines";
import {
  askCodexWith,
  codexAppServerArgsOf,
  codexQuotaWith,
  readCodexReadiness,
} from "./codex";
import type { CodexResolveResult, StagedCodexBinary } from "./codex-binary";
import type {
  CodexCallerMode,
  CodexReadiness,
  CodexVerificationReport,
} from "./codex-verify";
import {
  classifyCodexError,
  codexMemoryArgsOf,
  codexVoiceArgsOf,
  probeCodexBinary,
  verifyCodexBinary,
} from "./codex-verify";

const PRIVATE_DIR_MODE = 0o700;
const SHA_HEX_LEN = 64;
const FAKE_BIN_SIZE = 128;
const LONG_NOISE_LEN = 600;
const EXPECTED_TWO_CALLS = 2;
const EXPECTED_THREE_CALLS = 3;
const EXPECTED_QUOTA_USED = 42;
const EXPECTED_INPUT_TOKENS = 15;
const EXPECTED_CACHED_TOKENS = 3;
const EXPECTED_OUTPUT_TOKENS = 7;
const SHORT_PROBE_TIMEOUT_MS = 120;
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

const fakeStaged = (
  sha = "a".repeat(SHA_HEX_LEN),
  stagedPath = "/staged/codex"
): StagedCodexBinary => ({
  identity: {
    ctimeMs: 1,
    dev: 1,
    ino: 1,
    mtimeMs: 1,
    path: stagedPath,
    sha256: sha,
    size: FAKE_BIN_SIZE,
  },
  sourcePath: "/src/codex",
  stagedPath,
});

const okCompatReport = (
  callerMode: CodexCallerMode,
  model: string
): CodexVerificationReport => ({
  callerMode,
  detail: "verified",
  executedTools: [],
  exitCode: 0,
  exposedTools: [],
  finalText: '{"ok":true}',
  leakedSentinels: [],
  model,
  ok: true,
  persistedSessions: [],
});

const blockedCompatReport = (
  callerMode: CodexCallerMode,
  model: string
): CodexVerificationReport => ({
  callerMode,
  detail: "exposed tools: collaboration.spawn_agent",
  executedTools: ["collaboration.spawn_agent"],
  exitCode: 0,
  exposedTools: ["collaboration.spawn_agent"],
  failure: "unsupported_cli",
  finalText: '{"ok":true}',
  leakedSentinels: [],
  model,
  ok: false,
  persistedSessions: [],
});

const timedOutCompatReport = (
  callerMode: CodexCallerMode,
  model: string
): CodexVerificationReport => ({
  callerMode,
  detail: "codex probe timed out",
  executedTools: [],
  exitCode: -1,
  exposedTools: [],
  failure: "timed_out",
  finalText: "",
  leakedSentinels: [],
  model,
  ok: false,
  persistedSessions: [],
});

const seedFakeCodexBinary = async (
  dir: string
): Promise<{ codexHome: string; fakeBin: string }> => {
  const codexHome = join(dir, "codex-home");
  await mkdir(codexHome, { mode: PRIVATE_DIR_MODE, recursive: true });
  await writeFile(
    join(codexHome, "auth.json"),
    JSON.stringify({ token: "ok" })
  );
  const fakeBin = join(dir, "fake-codex.sh");
  const script = [
    "#!/bin/sh",
    `if [ "$1" = debug ]; then echo '{"models":[{"slug":"gpt-6.3-astra","base_instructions":""}]}'; exit 0; fi`,
    'if [ "$1" = "login" ] && [ "$2" = "status" ]; then',
    '  if [ -f "$CODEX_HOME/auth.json" ]; then exit 0; fi',
    '  echo "Not logged in" >&2',
    "  exit 1",
    "fi",
    'if [ "$1" = "app-server" ]; then',
    '  printf \'%s\\n\' "$*" > "$CODEX_HOME/app-server-args.txt"',
    "  read line1; read line2; read line3",
    '  echo \'{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":42,"resetsAt":1800000000}}}}\'',
    "  exit 0",
    "fi",
    'out=""',
    'while [ "$#" -gt 0 ]; do',
    '  if [ "$1" = "-o" ]; then out="$2"; shift 2; continue; fi',
    "  shift",
    "done",
    'printf \'{"answer":"ok"}\' > "$out"',
    'echo \'{"type":"turn.completed","usage":{"input_tokens":15,"cached_input_tokens":3,"output_tokens":7}}\'',
    "exit 0",
    "",
  ].join("\n");
  await writeFile(fakeBin, script);
  await chmod(fakeBin, PRIVATE_DIR_MODE);
  return { codexHome, fakeBin };
};

const runCatalogRejectionFixture = async (
  dir: string,
  source: "bundled" | "local"
): Promise<Error | undefined> => {
  const fakeCli = join(dir, `fake-codex-${source}.sh`);
  const noise = "x".repeat(LONG_NOISE_LEN);
  const body = [
    "#!/bin/sh",
    'echo "HTTP 400 model_not_in_accessible_catalog: The gpt-6.3-astra model is not supported when using Codex with a ChatGPT account." >&2',
    `echo "${noise}" >&2`,
    "exit 1",
    "",
  ].join("\n");
  await writeFile(fakeCli, body);
  await chmod(fakeCli, PRIVATE_DIR_MODE);
  try {
    await runModelCli("codex", (): string[] => [fakeCli], {
      classifyError: (info: {
        code: number;
        killed: number | string | null;
        stderr: string;
        stdout: string;
        timedOut: boolean;
      }): Error | undefined =>
        classifyCodexError({ ...info, model: "gpt-6.3-astra", source }),
      env: Object.fromEntries([["PATH", "/usr/bin:/bin"]]),
      stdin: "{}",
    });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
};

const createScopedCacheProbe = (): {
  runProbe: (
    path: string,
    ctx: { callerMode: CodexCallerMode; model: string }
  ) => Promise<CodexVerificationReport>;
  state: { calls: number };
} => {
  const state = { calls: 0 };
  return {
    runProbe: (
      _path: string,
      ctx: { callerMode: CodexCallerMode; model: string }
    ): Promise<CodexVerificationReport> => {
      state.calls += 1;
      return Promise.resolve(
        ctx.model === "model-zero-tools"
          ? okCompatReport(ctx.callerMode, ctx.model)
          : blockedCompatReport(ctx.callerMode, ctx.model)
      );
    },
    state,
  };
};

const runScopedCacheScenario = async (): Promise<{
  blocked: CodexVerificationReport;
  callsAfterBlocked: number;
  callsAfterHit: number;
  callsAfterVoice: number;
  isBothOk: boolean;
  voice: CodexVerificationReport;
}> => {
  const cache = new Map<string, Promise<CodexVerificationReport>>();
  const binary = fakeStaged("b".repeat(SHA_HEX_LEN));
  const { runProbe, state } = createScopedCacheProbe();
  const ok1 = await verifyCodexBinary(binary, {
    cache,
    callerMode: "memory",
    model: "model-zero-tools",
    runProbe,
  });
  const ok2 = await verifyCodexBinary(binary, {
    cache,
    callerMode: "memory",
    model: "model-zero-tools",
    runProbe,
  });
  const callsAfterHit = state.calls;
  const blocked = await verifyCodexBinary(binary, {
    cache,
    callerMode: "memory",
    model: "gpt-6.1-sol",
    runProbe,
  });
  const callsAfterBlocked = state.calls;
  const voice = await verifyCodexBinary(binary, {
    cache,
    callerMode: "voice",
    model: "model-zero-tools",
    runProbe,
  });
  return {
    blocked,
    callsAfterBlocked,
    callsAfterHit,
    callsAfterVoice: state.calls,
    isBothOk: ok1.ok && ok2.ok,
    voice,
  };
};

const readAllReadinessStates = (): Promise<
  [
    CodexReadiness,
    CodexReadiness,
    CodexReadiness,
    CodexReadiness,
    CodexReadiness,
  ]
> => {
  const staged = fakeStaged("c".repeat(SHA_HEX_LEN), "/staged/codex");
  const resolveOk = (): Promise<CodexResolveResult> =>
    Promise.resolve({ binary: staged, ok: true, rejections: [] });
  return Promise.all([
    readCodexReadiness({
      resolveBinary: (): Promise<CodexResolveResult> =>
        Promise.resolve({
          kind: "missing_cli",
          message: "Install Codex",
          ok: false,
          rejections: [],
        }),
    }),
    readCodexReadiness({
      resolveBinary: (): Promise<CodexResolveResult> =>
        Promise.resolve({
          kind: "untrusted_cli",
          message: "Bad signature",
          ok: false,
          rejections: [],
        }),
    }),
    readCodexReadiness({
      resolveBinary: resolveOk,
      verifyBinary: (): Promise<CodexVerificationReport> =>
        Promise.resolve(blockedCompatReport("memory", "gpt-6.1-sol")),
    }),
    readCodexReadiness({
      readBlock: (): Promise<string | undefined> =>
        Promise.resolve("not signed in"),
      resolveBinary: resolveOk,
      verifyBinary: (): Promise<CodexVerificationReport> =>
        Promise.resolve(okCompatReport("memory", "gpt-6.1-sol")),
    }),
    readCodexReadiness({
      readBlock: (): Promise<string | undefined> => Promise.resolve(undefined),
      resolveBinary: resolveOk,
      verifyBinary: (): Promise<CodexVerificationReport> =>
        Promise.resolve(okCompatReport("memory", "gpt-6.1-sol")),
    }),
  ]);
};

const catchAskErrorName = async (
  run: () => Promise<unknown>
): Promise<string> => {
  try {
    await run();
    return "no_error";
  } catch (error) {
    return error instanceof Error ? error.name : String(error);
  }
};

const sampleCall = (
  dir: string
): {
  dir: string;
  images: string[];
  input: { hi: boolean };
  llm: { effort: "low"; engine: "codex"; model: string };
  system: string;
} => ({
  dir,
  images: [],
  input: { hi: true },
  llm: { effort: "low", engine: "codex", model: "gpt-6.3-astra" },
  system: "SYS",
});

const runAskFailurePaths = (
  dir: string
): Promise<[string, string, string, string, string]> => {
  const staged = fakeStaged("e".repeat(SHA_HEX_LEN), "/staged/codex");
  const okResolve = (): Promise<CodexResolveResult> =>
    Promise.resolve({ binary: staged, ok: true, rejections: [] });
  const call = sampleCall(dir);
  return Promise.all([
    catchAskErrorName((): Promise<unknown> =>
      askCodexWith(call, {
        resolveBinary: (): Promise<CodexResolveResult> =>
          Promise.resolve({
            kind: "missing_cli",
            message: "missing",
            ok: false,
            rejections: [],
          }),
      })
    ),
    catchAskErrorName((): Promise<unknown> =>
      askCodexWith(call, {
        resolveBinary: (): Promise<CodexResolveResult> =>
          Promise.resolve({
            kind: "untrusted_cli",
            message: "untrusted",
            ok: false,
            rejections: [],
          }),
      })
    ),
    catchAskErrorName((): Promise<unknown> =>
      askCodexWith(call, {
        resolveBinary: okResolve,
        verifyBinary: (): Promise<CodexVerificationReport> =>
          Promise.resolve(blockedCompatReport("memory", "gpt-6.3-astra")),
      })
    ),
    catchAskErrorName((): Promise<unknown> =>
      askCodexWith(call, {
        codexHome: join(dir, "empty-local-home"),
        resolveBinary: okResolve,
        verifyBinary: (): Promise<CodexVerificationReport> =>
          Promise.resolve(okCompatReport("memory", "gpt-6.3-astra")),
      })
    ),
    catchAskErrorName((): Promise<unknown> =>
      askCodexWith(call, {
        binary: "/bundled/codex",
        codexHome: join(dir, "empty-bundled-home"),
      })
    ),
  ]);
};

const runTransientTimeoutEvictionScenario = async (): Promise<{
  callsAfterRetry: number;
  callsAfterThird: number;
  firstFailure: CodexVerificationReport["failure"];
  isRetryOk: boolean;
  isThirdOk: boolean;
}> => {
  const cache = new Map<string, Promise<CodexVerificationReport>>();
  const binary = fakeStaged("f".repeat(SHA_HEX_LEN));
  let calls = 0;
  const runProbe = (
    _path: string,
    ctx: { callerMode: CodexCallerMode; model: string }
  ): Promise<CodexVerificationReport> => {
    calls += 1;
    return Promise.resolve(
      calls === 1
        ? timedOutCompatReport(ctx.callerMode, ctx.model)
        : okCompatReport(ctx.callerMode, ctx.model)
    );
  };
  const first = await verifyCodexBinary(binary, {
    cache,
    callerMode: "memory",
    model: "gpt-6.3-astra",
    runProbe,
  });
  const second = await verifyCodexBinary(binary, {
    cache,
    callerMode: "memory",
    model: "gpt-6.3-astra",
    runProbe,
  });
  const callsAfterRetry = calls;
  const third = await verifyCodexBinary(binary, {
    cache,
    callerMode: "memory",
    model: "gpt-6.3-astra",
    runProbe,
  });
  return {
    callsAfterRetry,
    callsAfterThird: calls,
    firstFailure: first.failure,
    isRetryOk: second.ok,
    isThirdOk: third.ok,
  };
};

describe("local-codex-compatibility: classification and scoped cache", (): void => {
  it("disables Codex analytics and startup update checks in memory, voice, and app-server args", (): void => {
    const memoryArgs = codexMemoryArgsOf({
      binary: "/staged/codex",
      catalog: "/tmp/catalog.json",
      cwd: "/tmp/work",
      images: [],
      model: "gpt-6.3-astra",
      reply: "/tmp/reply.txt",
      system: "SYS",
    });
    const voiceArgs = codexVoiceArgsOf({
      binary: "/staged/codex",
      catalog: "/tmp/catalog.json",
      cwd: "/tmp/work",
      model: "gpt-6.3-astra",
      reply: "/tmp/reply.txt",
      schema: "/tmp/schema.json",
      system: "SYS",
    });
    const appServerArgs = codexAppServerArgsOf("/staged/codex");
    for (const args of [memoryArgs, voiceArgs, appServerArgs]) {
      expect(args).toContain("analytics.enabled=false");
      expect(args).toContain("check_for_update_on_startup=false");
    }
  });

  it("classifies model catalog rejection before stderr truncation with source-specific recovery", async (): Promise<void> => {
    await withTempDir("life-codex-cat-", async (dir: string): Promise<void> => {
      const [bundledErr, localErr] = await Promise.all([
        runCatalogRejectionFixture(dir, "bundled"),
        runCatalogRejectionFixture(dir, "local"),
      ]);
      expect(bundledErr?.name).toBe("model_unavailable");
      expect(bundledErr?.message).toContain("bundled Codex CLI");
      expect(bundledErr?.message).toContain("Update Life");
      expect(bundledErr?.message).not.toContain("npm install -g");
      expect(localErr?.name).toBe("model_unavailable");
      expect(localErr?.message).toContain("Update Codex in Life settings");
      expect(localErr?.message).toContain("without switching providers");
    });
  });

  it("scopes compatibility cache by (sha256, callerMode, model, configDigest)", async (): Promise<void> => {
    const out = await runScopedCacheScenario();
    expect(out.isBothOk).toBe(true);
    expect([
      out.callsAfterHit,
      out.callsAfterBlocked,
      out.callsAfterVoice,
    ]).toStrictEqual([1, EXPECTED_TWO_CALLS, EXPECTED_THREE_CALLS]);
    expect(out.blocked.ok).toBe(false);
    expect(out.blocked.failure).toBe("unsupported_cli");
    expect(out.blocked.executedTools).toContain("collaboration.spawn_agent");
    expect(out.voice.ok).toBe(true);
  });

  it("preserves timed_out on slow probes and evicts transient timeouts so retry succeeds", async (): Promise<void> => {
    await withTempDir(
      "life-codex-timeout-",
      async (dir: string): Promise<void> => {
        const slowBin = join(dir, "slow-codex.sh");
        await writeFile(slowBin, "#!/bin/sh\nexec sleep 2\n");
        await chmod(slowBin, PRIVATE_DIR_MODE);
        const probeRes = await probeCodexBinary(slowBin, {
          callerMode: "memory",
          model: "gpt-6.3-astra",
          timeoutMs: SHORT_PROBE_TIMEOUT_MS,
        });
        expect(probeRes.ok).toBe(false);
        expect(probeRes.failure).toBe("timed_out");
        expect(probeRes.detail).toContain("timed out");
      }
    );
    const evicted = await runTransientTimeoutEvictionScenario();
    expect(evicted).toStrictEqual({
      callsAfterRetry: EXPECTED_TWO_CALLS,
      callsAfterThird: EXPECTED_TWO_CALLS,
      firstFailure: "timed_out",
      isRetryOk: true,
      isThirdOk: true,
    });
  });
});

describe("local-codex-compatibility: readiness states", (): void => {
  it("surfaces distinct typed readiness states (missing, untrusted, unsupported, signed_out, ready)", async (): Promise<void> => {
    const [missing, untrusted, unsupported, signedOut, ready] =
      await readAllReadinessStates();
    expect(missing).toMatchObject({
      failure: "missing_cli",
      installed: false,
      signedIn: false,
    });
    expect(untrusted).toMatchObject({
      failure: "untrusted_cli",
      installed: true,
      trusted: false,
    });
    expect(unsupported).toMatchObject({
      failure: "unsupported_cli",
      trusted: true,
      verified: false,
    });
    expect(signedOut).toMatchObject({
      failure: "signed_out",
      signedIn: false,
      verified: true,
    });
    expect(ready).toStrictEqual({
      installed: true,
      signedIn: true,
      trusted: true,
      verified: true,
    });
  });
});

describe("local-codex-compatibility: verified execution and quota", (): void => {
  it("executes askCodexWith and codexQuotaWith through verified binary and parses usage", async (): Promise<void> => {
    await withTempDir(
      "life-codex-exec-",
      async (dir: string): Promise<void> => {
        const { codexHome, fakeBin } = await seedFakeCodexBinary(dir);
        const staged = fakeStaged("d".repeat(SHA_HEX_LEN), fakeBin);
        const ans = await askCodexWith(
          {
            dir,
            images: [],
            input: { hi: true },
            llm: { effort: "low", engine: "codex", model: "gpt-6.3-astra" },
            system: "SYS",
          },
          {
            codexHome,
            resolveBinary: (): Promise<CodexResolveResult> =>
              Promise.resolve({ binary: staged, ok: true, rejections: [] }),
            verifyBinary: (): Promise<CodexVerificationReport> =>
              Promise.resolve(okCompatReport("memory", "gpt-6.3-astra")),
          }
        );
        expect(ans.text).toBe('{"answer":"ok"}');
        expect(ans.fields.tokens).toStrictEqual({
          cached: EXPECTED_CACHED_TOKENS,
          input: EXPECTED_INPUT_TOKENS,
          output: EXPECTED_OUTPUT_TOKENS,
        });
        const quota = await codexQuotaWith(fakeBin, codexHome);
        expect(quota?.used).toBe(EXPECTED_QUOTA_USED);
        const appServerArgs = await readFile(
          join(codexHome, "app-server-args.txt"),
          "utf8"
        );
        expect(appServerArgs).toContain("-c analytics.enabled=false");
        expect(appServerArgs).toContain("-c check_for_update_on_startup=false");
      }
    );
  });
});

describe("codex-zero-tools: catalog errors", (): void => {
  const modelRow = '{"slug":"gpt-6.3-astra","base_instructions":""}';
  for (const [body, expected] of [
    [
      '{"models":[{"slug":"other","base_instructions":""}]}',
      "model_unavailable",
    ],
    [`{"models":[${modelRow},${modelRow}]}`, "unsupported_cli"],
    ['{"models":[{}]}', "unsupported_cli"],
  ] as const) {
    it(`codex-zero-tools: refuse ${body} before inference`, async (): Promise<void> => {
      await withTempDir(
        "life-restricted-",
        async (dir: string): Promise<void> => {
          const { fakeBin, codexHome } = await seedFakeCodexBinary(dir);
          const marker = join(dir, "attempt");
          await writeFile(
            fakeBin,
            `#!/bin/sh
if [ "$1" != "debug" ]; then touch "${marker}"; exit 1; fi
printf '%s' "$CODEX_HOME" > "${marker}.home"
printf '%s' '${body}'
`
          );
          const name = await catchAskErrorName(() =>
            askCodexWith(sampleCall(dir), { binary: fakeBin, codexHome })
          );
          expect(name).toBe(expected);
          expect(await Bun.file(marker).exists()).toBe(false);
          const home = await readFile(`${marker}.home`, "utf8");
          expect(home).not.toBe(codexHome);
          await expect(readdir(home)).rejects.toMatchObject({ code: "ENOENT" });
        }
      );
    });
  }
});
describe("local-codex-compatibility: typed execution failures", (): void => {
  it("enforces typed execution failures (missing, untrusted, unsupported, signed_out, no_key, timed_out)", async (): Promise<void> => {
    await withTempDir(
      "life-codex-fail-",
      async (dir: string): Promise<void> => {
        const names = await runAskFailurePaths(dir);
        expect(names).toStrictEqual([
          "missing_cli",
          "untrusted_cli",
          "unsupported_cli",
          "signed_out",
          "no_key",
        ]);
        const timedOutErr = await catchAskErrorName((): Promise<unknown> =>
          askCodexWith(sampleCall(dir), {
            resolveBinary: (): Promise<CodexResolveResult> =>
              Promise.resolve({
                binary: fakeStaged("8".repeat(SHA_HEX_LEN), "/staged/codex"),
                ok: true,
                rejections: [],
              }),
            verifyBinary: (): Promise<CodexVerificationReport> =>
              Promise.resolve(timedOutCompatReport("memory", "gpt-6.3-astra")),
          })
        );
        expect(timedOutErr).toBe("timed_out");
      }
    );
  });
});
