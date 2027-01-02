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

import { z } from "zod";

import { writeJson } from "../../../core/files";
import { installCodex } from "./codex-component";
import type {
  CodexComponentStage,
  CodexFailureReason,
} from "./codex-component-stage";
import {
  CODEX_COMPONENT_STAGES,
  CODEX_FAILURE_REASONS,
  parseCodexFailureStage,
} from "./codex-component-stage";
import { CodexUnpackError } from "./codex-package";
import { isCodexBusyError, takeCodexUse } from "./codex-use";
import { renameCodexFile } from "./codex-windows-stage";

type Options = NonNullable<Parameters<typeof installCodex>[1]>;
type StageFn = NonNullable<Options["stage"]>;
type ResolveFn = NonNullable<Options["resolve"]>;

const VERSION = "1.2.3";
const SHA_LENGTH = 64;
const PREV_SHA = "b".repeat(SHA_LENGTH);
const NEXT_SHA = "c".repeat(SHA_LENGTH);
const PRIVATE_MODE = 0o700;
const UNSAFE_DIR_MODE = 0o755;

const temporary = async (): Promise<{
  root: string;
  [Symbol.asyncDispose]: () => Promise<void>;
}> => {
  const root = await mkdtemp(join(tmpdir(), "life-component-recovery-"));
  return {
    root,
    [Symbol.asyncDispose]: () => rm(root, { force: true, recursive: true }),
  };
};

const rejectWith =
  (reason: Error): (() => Promise<never>) =>
  (): Promise<never> =>
    Promise.reject(reason);

const resolveVersion =
  (ver: string): (() => Promise<string>) =>
  (): Promise<string> =>
    Promise.resolve(ver);

const captureFailure = async (run: () => Promise<unknown>): Promise<Error> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
    throw new Error(`Expected Error, got ${String(error)}`, { cause: error });
  }
  throw new Error("Expected promise to reject");
};

const stagePairFixture =
  (sha: string, content: string): StageFn =>
  async (_: string, folder: string): ReturnType<StageFn> => {
    const dir = join(folder, sha);
    const stagedPath = join(dir, "codex");
    await mkdir(dir, { mode: PRIVATE_MODE });
    await writeFile(stagedPath, content);
    await writeFile(join(dir, "codex-code-mode-host"), `${content}-host`);
    return {
      hostSha256: sha,
      identity: {
        ctimeMs: 3,
        dev: 2,
        ino: 1,
        mtimeMs: 4,
        path: stagedPath,
        sha256: sha,
        size: content.length,
      },
      sourcePath: "fixture",
      stagedPath,
    };
  };

const baseOptionsOf = (root: string): Options => {
  const path = join(root, "versions", PREV_SHA, "codex");
  const binary = {
    identity: {
      ctimeMs: 3,
      dev: 2,
      ino: 1,
      mtimeMs: 4,
      path,
      sha256: PREV_SHA,
      size: 14,
    },
    sourcePath: path,
    stagedPath: path,
  };
  return {
    check: (): Promise<void> => Promise.resolve(),
    confirm: (): Promise<typeof binary> => Promise.resolve(binary),
    download: resolveVersion("fixture"),
    idle: (): Promise<void> => Promise.resolve(),
    latest: resolveVersion(VERSION),
    root,
    stage: stagePairFixture(PREV_SHA, "previous-codex"),
  };
};

interface InstalledFixture {
  componentRoot: string;
  loginData: string;
  loginFile: string;
  manifestPath: string;
  options: Options;
  prevBin: string;
  prevBinary: {
    identity: {
      ctimeMs: number;
      dev: number;
      ino: number;
      mtimeMs: number;
      path: string;
      sha256: string;
      size: number;
    };
    sourcePath: string;
    stagedPath: string;
  };
  prevHost: string;
  root: string;
  verifiedCurrent: ResolveFn;
}

const setupInstalledFixture = async (
  root: string
): Promise<InstalledFixture> => {
  const loginHome = join(root, "codex-login");
  const loginFile = join(loginHome, "auth.json");
  const loginData = JSON.stringify({ login: "synthetic-session" });
  await mkdir(loginHome, { mode: PRIVATE_MODE, recursive: true });
  await writeFile(loginFile, loginData);
  await writeFile(join(root, "auth.json"), loginData);
  const componentRoot = join(root, "codex-component");
  const options = baseOptionsOf(componentRoot);
  await installCodex("install", options);
  const manifestPath = join(componentRoot, "active.json");
  const initialState = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(await readFile(manifestPath, "utf8")));
  writeJson(manifestPath, { ...initialState, model: "chosen-model" });
  const prevBin = join(componentRoot, "versions", PREV_SHA, "codex");
  const prevHost = join(
    componentRoot,
    "versions",
    PREV_SHA,
    "codex-code-mode-host"
  );
  const prevBinary = {
    identity: {
      ctimeMs: 3,
      dev: 2,
      ino: 1,
      mtimeMs: 4,
      path: prevBin,
      sha256: PREV_SHA,
      size: 14,
    },
    sourcePath: prevBin,
    stagedPath: prevBin,
  };
  return {
    componentRoot,
    loginData,
    loginFile,
    manifestPath,
    options,
    prevBin,
    prevBinary,
    prevHost,
    root,
    verifiedCurrent: (): ReturnType<ResolveFn> =>
      Promise.resolve({ binary: prevBinary, ok: true, rejections: [] }),
  };
};

interface RecoverySnapshot {
  active: { hostSha256: string; sha256: string; version: string };
  blocked: string | undefined;
  candidateExists: boolean;
  downloads: string[];
  loginMatches: boolean;
  model: string;
  prevBinText: string;
  prevHostText: string;
}

const RecoveryManifestSchema = z.object({
  active: z.object({
    hostSha256: z.string(),
    sha256: z.string(),
    version: z.string(),
  }),
  blocked: z.string().optional(),
  model: z.string(),
});

const readRecoverySnapshot = async (
  env: InstalledFixture
): Promise<RecoverySnapshot> => {
  const state = RecoveryManifestSchema.parse(
    JSON.parse(await readFile(env.manifestPath, "utf8"))
  );
  const failedDir = join(env.componentRoot, "versions", NEXT_SHA);
  const [prevBinText, prevHostText, names, homeLogin, sideLogin] =
    await Promise.all([
      readFile(env.prevBin, "utf8"),
      readFile(env.prevHost, "utf8"),
      readdir(env.componentRoot),
      readFile(env.loginFile, "utf8"),
      readFile(join(env.root, "auth.json"), "utf8"),
    ]);
  return {
    active: state.active,
    blocked: state.blocked,
    candidateExists: await Bun.file(join(failedDir, "codex")).exists(),
    downloads: names.filter((n) => n.startsWith(".download-")),
    loginMatches: homeLogin === env.loginData && sideLogin === env.loginData,
    model: state.model,
    prevBinText,
    prevHostText,
  };
};

const expectedIntact = (blocked?: string): RecoverySnapshot => ({
  active: { hostSha256: PREV_SHA, sha256: PREV_SHA, version: VERSION },
  blocked,
  candidateExists: false,
  downloads: [],
  loginMatches: true,
  model: "chosen-model",
  prevBinText: "previous-codex",
  prevHostText: "previous-codex-host",
});

const leakedErrorCases = (
  leaked: string
): {
  expected: { reason: CodexFailureReason; stage: CodexComponentStage };
  overrides: Partial<Options>;
}[] => [
  {
    expected: { reason: "network", stage: "latest" },
    overrides: { latest: rejectWith(new Error(`fetch failed: ${leaked}`)) },
  },
  {
    expected: { reason: "integrity", stage: "download" },
    overrides: {
      download: rejectWith(new Error("Codex package integrity check failed.")),
    },
  },
  {
    expected: { reason: "archive", stage: "unpack" },
    overrides: {
      download: rejectWith(
        new CodexUnpackError("Could not unpack the Codex archive.")
      ),
    },
  },
  {
    expected: { reason: "signature", stage: "stage" },
    overrides: {
      stage: rejectWith(new Error(`publisher signature failed: ${leaked}`)),
    },
  },
  {
    expected: { reason: "timeout", stage: "preflight" },
    overrides: {
      check: rejectWith(
        Object.assign(new Error(`timed out: ${leaked}`), { name: "timed_out" })
      ),
    },
  },
  {
    expected: { reason: "unknown", stage: "confirm" },
    overrides: { confirm: rejectWith(new Error(leaked)) },
  },
];

describe("codex privacy-safe failure stages", () => {
  it("redacts paths, raw output and tokens while emitting fixed stages", async () => {
    await using dir = await temporary();
    const options = baseOptionsOf(dir.root);
    const samplePath = ["C:", "Users", "sample", "codex", "auth.json"].join(
      "\\"
    );
    const leaked = `EPERM: open '${samplePath}'\nBearer sample-value`;
    for (const entry of leakedErrorCases(leaked)) {
      const err = await captureFailure(() =>
        installCodex("update", { ...options, ...entry.overrides })
      );
      expect(parseCodexFailureStage(err.message)).toStrictEqual(entry.expected);
      expect(err.message).not.toContain("Users");
      expect(err.message).not.toContain("auth.json");
      expect(err.message).not.toContain("Bearer");
      expect(err.message).not.toContain("sample-value");
      expect(err.message).not.toContain("\n");
    }
  });
});

describe("codex stage alignment and lock ACL", () => {
  it("reports lock ACL failure with a fixed privacy-safe stage on POSIX", async () => {
    if (process.platform === "win32") {
      return;
    }
    await using dir = await temporary();
    const options = baseOptionsOf(dir.root);
    const unsafe = join(dir.root, "unsafe-root");
    await mkdir(unsafe, { mode: UNSAFE_DIR_MODE });
    await chmod(unsafe, UNSAFE_DIR_MODE);
    const lockErr = await captureFailure(() =>
      installCodex("update", { ...options, root: unsafe })
    );
    expect(parseCodexFailureStage(lockErr.message)).toStrictEqual({
      reason: "acl",
      stage: "lock",
    });
  });

  it("keeps the Windows workflow stage allowlist aligned with codex-component", async () => {
    const workflow = await readFile(
      join(
        import.meta.dir,
        "../../../../../../.github/workflows/windows-codex.yml"
      ),
      "utf8"
    );
    const stageList = CODEX_COMPONENT_STAGES.join("|");
    const reasonList = CODEX_FAILURE_REASONS.join("|");
    expect(workflow).toContain(
      `\\[stage:(${stageList}) reason:(${reasonList})\\]`
    );
  });
});

const prePublishFailures: {
  expected: { reason: CodexFailureReason; stage: CodexComponentStage };
  overrides: Partial<Options>;
}[] = [
  {
    expected: { reason: "downgrade", stage: "latest" },
    overrides: { latest: resolveVersion("1.0.0") },
  },
  {
    expected: { reason: "integrity", stage: "download" },
    overrides: {
      download: rejectWith(new Error("Codex package integrity check failed.")),
      latest: resolveVersion("2.0.0"),
    },
  },
  {
    expected: { reason: "archive", stage: "unpack" },
    overrides: {
      download: rejectWith(new CodexUnpackError("Unsafe Codex archive.")),
      latest: resolveVersion("2.0.0"),
    },
  },
  {
    expected: { reason: "signature", stage: "stage" },
    overrides: {
      latest: resolveVersion("2.0.0"),
      stage: rejectWith(
        new Error("Could not verify the Codex publisher signature.")
      ),
    },
  },
];

describe("codex failed-update recovery before publish", () => {
  it("preserves previous component and login across downgrade, integrity, unpack, signature and busy failures", async () => {
    await using dir = await temporary();
    const env = await setupInstalledFixture(dir.root);
    for (const item of prePublishFailures) {
      const err = await captureFailure(() =>
        installCodex("update", { ...env.options, ...item.overrides })
      );
      expect(parseCodexFailureStage(err.message)).toStrictEqual(item.expected);
      expect(await readRecoverySnapshot(env)).toStrictEqual(expectedIntact());
    }
    const release = await takeCodexUse(env.componentRoot);
    try {
      const busyErr = await captureFailure(() =>
        installCodex("update", {
          ...env.options,
          latest: resolveVersion("2.0.0"),
          stage: stagePairFixture(NEXT_SHA, "candidate-codex"),
        })
      );
      expect(isCodexBusyError(busyErr)).toBe(true);
      expect(parseCodexFailureStage(busyErr.message)).toStrictEqual({
        reason: "busy",
        stage: "idle",
      });
    } finally {
      release();
    }
    expect(await readRecoverySnapshot(env)).toStrictEqual(expectedIntact());
  });
});

describe("codex publish and rollback gates", () => {
  it("refuses reused active digests and rejects unsigned real staging without leaking paths", async () => {
    await using dir = await temporary();
    const env = await setupInstalledFixture(dir.root);
    const reusedErr = await captureFailure(() =>
      installCodex("update", {
        ...env.options,
        latest: resolveVersion("2.0.0"),
        resolve: env.verifiedCurrent,
        stage: stagePairFixture(PREV_SHA, "previous-codex"),
      })
    );
    expect(parseCodexFailureStage(reusedErr.message)).toStrictEqual({
      reason: "reused",
      stage: "publish",
    });
    expect(await readRecoverySnapshot(env)).toStrictEqual(expectedIntact());

    const realStageErr = await captureFailure(() =>
      installCodex("update", {
        ...env.options,
        download: async (folder: string): Promise<string> => {
          const fake = join(folder, "unsigned-codex");
          await writeFile(fake, "not a native signed binary");
          return fake;
        },
        latest: resolveVersion("2.2.0"),
        resolve: env.verifiedCurrent,
        stage: undefined,
      })
    );
    expect(parseCodexFailureStage(realStageErr.message)).toStrictEqual({
      reason: "identity",
      stage: "stage",
    });
    expect(realStageErr.message).not.toContain(env.componentRoot);
    expect(realStageErr.message).not.toContain("unsigned-codex");
    expect(await readRecoverySnapshot(env)).toStrictEqual(expectedIntact());
  });
});

describe("codex confirmation rollback recovery", () => {
  it("re-verifies previous component on confirm failure and never leaves unverified candidate active", async () => {
    await using dir = await temporary();
    const env = await setupInstalledFixture(dir.root);
    const confirmedDigests: string[] = [];
    const confirmErr = await captureFailure(() =>
      installCodex("update", {
        ...env.options,
        confirm: (
          _root: string,
          sha: string
        ): Promise<typeof env.prevBinary> => {
          confirmedDigests.push(sha);
          return sha === NEXT_SHA
            ? Promise.reject(new Error("Codex verification failed."))
            : Promise.resolve(env.prevBinary);
        },
        latest: resolveVersion("2.0.0"),
        resolve: env.verifiedCurrent,
        stage: stagePairFixture(NEXT_SHA, "candidate-codex"),
      })
    );
    expect(parseCodexFailureStage(confirmErr.message)).toStrictEqual({
      reason: "signature",
      stage: "confirm",
    });
    expect(confirmedDigests).toStrictEqual([NEXT_SHA, PREV_SHA]);
    expect(await readRecoverySnapshot(env)).toStrictEqual(
      expectedIntact("2.0.0")
    );

    const rollbackFailDigests: string[] = [];
    const rollbackErr = await captureFailure(() =>
      installCodex("update", {
        ...env.options,
        confirm: (_root: string, sha: string): Promise<never> => {
          rollbackFailDigests.push(sha);
          return Promise.reject(new Error("Codex verification failed."));
        },
        latest: resolveVersion("2.1.0"),
        resolve: env.verifiedCurrent,
        stage: stagePairFixture(NEXT_SHA, "candidate-codex"),
      })
    );
    expect(parseCodexFailureStage(rollbackErr.message)).toStrictEqual({
      reason: "signature",
      stage: "confirm",
    });
    expect(rollbackFailDigests).toStrictEqual([NEXT_SHA, PREV_SHA]);
    expect(await readRecoverySnapshot(env)).toStrictEqual(
      expectedIntact("2.0.0")
    );
  });
});

it("retries a transient Windows sharing failure on the same pair only", async () => {
  let count = 0;
  let delay = 0;
  const move = (a: unknown, b: unknown) => {
    count += 1;
    expect([a, b]).toEqual(["source", "target"]);
    if (count <= 2)
      return Promise.reject(
        Object.assign(new Error("locked"), { code: "EPERM" })
      );
    return Promise.resolve();
  };
  await renameCodexFile("source", "target", true, move, (ms) => {
    delay += ms;
    return Promise.resolve();
  });
  expect(count).toBe(3);
  expect(delay).toBe(350);
  for (const [windows, code] of [
    [true, "ENOENT"],
    [false, "EPERM"],
    [true, "EBUSY"],
  ] as const) {
    let attempts = 0;
    await expect(
      renameCodexFile(
        "source",
        "target",
        windows,
        () => {
          attempts += 1;
          return Promise.reject(
            Object.assign(new Error("unavailable"), { code })
          );
        },
        () => Promise.resolve()
      )
    ).rejects.toThrow("unavailable");
    expect(attempts).toBe(code === "EBUSY" ? 10 : 1);
  }
});
