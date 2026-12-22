import { describe, expect, it } from "bun:test";
import {
  access,
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isMac } from "../../../core/platform";
import type {
  CodexBinaryOps,
  CodexRejectionCode,
  SignatureVerifyResult,
} from "./codex-binary";
import {
  checkNativeBinaryFormat,
  discoverCodexCandidates,
} from "./codex-binary";
import { verifyOsPublisherSignature } from "./codex-signature";
import {
  resolveTrustedCodexBinary,
  stageAndVerifyCodexBinary,
} from "./codex-trust";
import { publishWindowsStage } from "./codex-windows-stage";

const PRIVATE_DIR_MODE = 0o700;
const STAGED_EXEC_MODE = 0o500;
const WORLD_WRITABLE_MODE = 0o757;
const OCTAL_MODE_MOD = 0o1000;
const GROUP_OTHER_MOD = 0o100;
const MACHO_BUF_LEN = 128;
const MACHO_MAGIC_LE = 0xcf_fa_ed_fe;
const MACHO_CPU_ARM64 = 0x01_00_00_0c;
const MACHO_CPU_X64 = 0x01_00_00_07;
const MACHO_CPU_OFF = 4;
const MACHO_TAG_OFF = 64;
const PE_BUF_LEN = 256;
const PE_MZ_0 = 0x4d;
const PE_MZ_1 = 0x5a;
const PE_OFF_PTR = 0x3c;
const PE_HEADER_OFF = 0x80;
const PE_MACHINE_OFF = 0x84;
const PE_MACHINE_X64 = 0x86_64;
const PE_MACHINE_ARM64 = 0xaa_64;
const PE_TAG_OFF = 160;
const EXPECTED_TWO_CALLS = 2;

const envOf = (entries: [string, string][]): Record<string, string> =>
  Object.fromEntries(entries);

const isPresent = async (p: string): Promise<boolean> => {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
};

const withTempDir = async <T>(
  prefix: string,
  fn: (dir: string) => Promise<T>
): Promise<T> => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  await chmod(dir, PRIVATE_DIR_MODE);
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
};

const fakeMachO = (arch: "arm64" | "x64", tag = "v1"): Buffer => {
  const buf = Buffer.alloc(MACHO_BUF_LEN);
  buf.writeUInt32BE(MACHO_MAGIC_LE, 0);
  buf.writeUInt32LE(
    arch === "arm64" ? MACHO_CPU_ARM64 : MACHO_CPU_X64,
    MACHO_CPU_OFF
  );
  buf.write(tag, MACHO_TAG_OFF, "utf8");
  return buf;
};

const fakePe = (arch: "x64" | "arm64", tag = "win1"): Buffer => {
  const buf = Buffer.alloc(PE_BUF_LEN);
  buf[0] = PE_MZ_0;
  buf[1] = PE_MZ_1;
  buf.writeUInt32LE(PE_HEADER_OFF, PE_OFF_PTR);
  buf.write("PE\0\0", PE_HEADER_OFF, "ascii");
  buf.writeUInt16LE(
    arch === "arm64" ? PE_MACHINE_ARM64 : PE_MACHINE_X64,
    PE_MACHINE_OFF
  );
  buf.write(tag, PE_TAG_OFF, "utf8");
  return buf;
};

const makeNvmCodex = async (home: string, ver: string): Promise<string> => {
  const bin = join(
    home,
    ".nvm",
    "versions",
    "node",
    ver,
    "lib",
    "node_modules",
    "@openai",
    "codex",
    "node_modules",
    "@openai",
    "codex-darwin-arm64",
    "vendor",
    "aarch64-apple-darwin",
    "bin",
    "codex"
  );
  await mkdir(join(bin, ".."), { recursive: true });
  await writeFile(bin, fakeMachO("arm64", ver));
  return bin;
};

const makeWrapperDirs = async (
  root: string
): Promise<{
  badBin: string;
  brewBin: string;
  home: string;
  hoistedPkg: string;
  hoistedVendor: string;
  projectBin: string;
}> => {
  const dirs = {
    badBin: join(root, "bad", "bin"),
    brewBin: join(root, "brew", "bin"),
    home: join(root, "home"),
    hoistedPkg: join(root, "global", "node_modules", "@openai", "codex", "bin"),
    hoistedVendor: join(
      root,
      "global",
      "node_modules",
      "@openai",
      "codex-darwin-arm64",
      "vendor",
      "aarch64-apple-darwin",
      "bin"
    ),
    projectBin: join(root, "repo", "node_modules", ".bin"),
  };
  await Promise.all(
    [...Object.values(dirs), join(dirs.home, ".local", "bin")].map(
      async (d: string): Promise<void> => {
        await mkdir(d, { recursive: true });
      }
    )
  );
  return dirs;
};

const seedWrapperFixture = async (
  root: string
): Promise<{
  badBin: string;
  brewBin: string;
  home: string;
  native: string;
  projectBin: string;
}> => {
  const dirs = await makeWrapperDirs(root);
  const native = join(dirs.hoistedVendor, "codex");
  await Promise.all([
    writeFile(join(dirs.projectBin, "codex"), fakeMachO("arm64", "proj")),
    writeFile(join(dirs.hoistedPkg, "codex.js"), "#!/usr/bin/env node\n"),
    writeFile(native, fakeMachO("arm64", "hoisted")),
    writeFile(join(dirs.home, ".local-raw.js"), "console.log(1)\n"),
  ]);
  await Promise.all([
    symlink(join(dirs.hoistedPkg, "codex.js"), join(dirs.brewBin, "codex")),
    symlink(join(root, "missing-target"), join(dirs.badBin, "codex")),
    symlink(
      join(dirs.home, ".local-raw.js"),
      join(dirs.home, ".local", "bin", "codex")
    ),
  ]);
  return {
    badBin: dirs.badBin,
    brewBin: dirs.brewBin,
    home: dirs.home,
    native,
    projectBin: dirs.projectBin,
  };
};

const runFormatChecks = async (
  dir: string
): Promise<{ code?: string; ok: boolean }[]> => {
  const [arm, x64, winX64, script] = [
    join(dir, "codex-arm"),
    join(dir, "codex-x64"),
    join(dir, "codex.exe"),
    join(dir, "codex.sh"),
  ];
  await Promise.all([
    writeFile(arm, fakeMachO("arm64")),
    writeFile(x64, fakeMachO("x64")),
    writeFile(winX64, fakePe("x64")),
    writeFile(script, "#!/usr/bin/env node\nconsole.log('hi');\n"),
  ]);
  return await Promise.all([
    checkNativeBinaryFormat(arm, "darwin", "arm64"),
    checkNativeBinaryFormat(arm, "darwin", "x64"),
    checkNativeBinaryFormat(x64, "darwin", "x64"),
    checkNativeBinaryFormat(winX64, "win32", "x64"),
    checkNativeBinaryFormat(winX64, "win32", "arm64"),
    checkNativeBinaryFormat(script, "darwin", "arm64"),
  ]);
};

const setupSwapFixture = async (
  root: string
): Promise<{
  goodBytes: Buffer;
  opts: CodexBinaryOps;
  src: string;
  stagingRoot: string;
  state: { verifyCalls: number };
}> => {
  const binDir = join(root, "bin");
  const stagingRoot = join(root, "staged");
  await mkdir(binDir, { mode: PRIVATE_DIR_MODE, recursive: true });
  const src = join(binDir, "codex");
  const goodBytes = fakeMachO("arm64", "GOOD_SIGNED");
  await writeFile(src, goodBytes);
  const state = { verifyCalls: 0 };
  const opts: CodexBinaryOps = {
    appBinaries: [],
    arch: "arm64",
    env: envOf([["PATH", binDir]]),
    home: root,
    platform: "darwin",
    publisherCache: new Map(),
    stagingRoot,
    systemDirs: [],
    verifySignature: async (target: string): Promise<SignatureVerifyResult> => {
      state.verifyCalls += 1;
      return (await readFile(target)).includes("GOOD_SIGNED")
        ? { ok: true }
        : { detail: "impostor signature", ok: false };
    },
  };
  return { goodBytes, opts, src, stagingRoot, state };
};

const runSwapScenario = async (
  root: string
): Promise<{
  afterSwapKind: string;
  isFirstOk: boolean;
  isPreserved: boolean;
  isSecondOk: boolean;
  rootModeLow: number;
  stagedMode: number;
  verifyCalls: number;
}> => {
  const fx = await setupSwapFixture(root);
  const first = await resolveTrustedCodexBinary(fx.opts);
  const stagedPath = first.ok ? first.binary.stagedPath : "";
  const [rootStat, stagedStat] = await Promise.all([
    stat(fx.stagingRoot),
    stat(stagedPath),
  ]);
  const second = await resolveTrustedCodexBinary(fx.opts);
  await writeFile(fx.src, fakeMachO("arm64", "EVIL_SWAPPED"));
  const isPreserved = (await readFile(stagedPath)).equals(fx.goodBytes);
  const afterSwap = await resolveTrustedCodexBinary(fx.opts);
  return {
    afterSwapKind: afterSwap.ok ? "ok" : afterSwap.kind,
    isFirstOk: first.ok,
    isPreserved,
    isSecondOk: second.ok,
    rootModeLow: rootStat.mode % GROUP_OTHER_MOD,
    stagedMode: stagedStat.mode % OCTAL_MODE_MOD,
    verifyCalls: fx.state.verifyCalls,
  };
};

describe("codex-binary format validation and nvm discovery", (): void => {
  it("checks Mach-O and PE headers and rejects wrong architectures and scripts", async (): Promise<void> => {
    await withTempDir("life-codex-fmt-", async (dir: string): Promise<void> => {
      const checks = await runFormatChecks(dir);
      expect(checks.map((c): boolean => c.ok)).toStrictEqual([
        true,
        false,
        true,
        true,
        false,
        false,
      ]);
      expect(checks.map((c): string | undefined => c.code)).toStrictEqual([
        undefined,
        "wrong_arch",
        undefined,
        undefined,
        "wrong_arch",
        "wrong_format",
      ]);
    });
  });

  it("discovers nvm native binaries with empty PATH, honoring alias/default then descending versions", async (): Promise<void> => {
    await withTempDir(
      "life-codex-nvm-",
      async (home: string): Promise<void> => {
        const [v20, v22, v24] = await Promise.all([
          makeNvmCodex(home, "v20.11.0"),
          makeNvmCodex(home, "v22.5.0"),
          makeNvmCodex(home, "v24.13.0"),
        ]);
        await mkdir(join(home, ".nvm", "alias"), { recursive: true });
        await writeFile(join(home, ".nvm", "alias", "default"), "22\n");
        const { candidates } = await discoverCodexCandidates({
          appBinaries: [],
          arch: "arm64",
          env: envOf([["PATH", ""]]),
          home,
          platform: "darwin",
          systemDirs: [],
        });
        expect(candidates).toStrictEqual([v22, v24, v20]);
      }
    );
  });
});

describe("codex-binary wrapper unwrapping", (): void => {
  it("unwraps npm JS symlink to hoisted native vendor binary and rejects project bins, broken links, and raw wrappers", async (): Promise<void> => {
    await withTempDir(
      "life-codex-wrap-",
      async (root: string): Promise<void> => {
        const fx = await seedWrapperFixture(root);
        const { candidates, rejections } = await discoverCodexCandidates({
          appBinaries: [],
          arch: "arm64",
          env: envOf([["PATH", `${fx.projectBin}:${fx.badBin}:${fx.brewBin}`]]),
          home: fx.home,
          platform: "darwin",
          systemDirs: [],
        });
        expect(candidates).toStrictEqual([fx.native]);
        expect(rejections.map((r): CodexRejectionCode => r.code)).toStrictEqual(
          expect.arrayContaining([
            "project_bin",
            "missing",
            "wrapper_unresolved",
          ])
        );
      }
    );
  });
});

describe("codex-binary Windows discovery", (): void => {
  it("discovers Windows %APPDATA%\\npm native codex.exe without running cmd/Node", async (): Promise<void> => {
    await withTempDir(
      "life-codex-win-",
      async (root: string): Promise<void> => {
        const appData = join(root, "AppData", "Roaming");
        const native = join(
          appData,
          "npm",
          "node_modules",
          "@openai",
          "codex",
          "node_modules",
          "@openai",
          "codex-win32-x64",
          "vendor",
          "x86_64-pc-windows-msvc",
          "bin",
          "codex.exe"
        );
        await mkdir(join(native, ".."), { recursive: true });
        await writeFile(native, fakePe("x64"));
        const { candidates } = await discoverCodexCandidates({
          appBinaries: [],
          arch: "x64",
          env: envOf([
            ["APPDATA", appData],
            ["LOCALAPPDATA", join(root, "AppData", "Local")],
            ["PATH", ""],
          ]),
          home: root,
          platform: "win32",
          systemDirs: [],
        });
        expect(candidates).toStrictEqual([native]);
      }
    );
  });
});

const stageFixture = (
  root: string
): {
  checks: string[][];
  dir: string;
  exe: string;
  publish: (
    text: string,
    inspect?: (...paths: string[]) => Promise<void>
  ) => Promise<number>;
} => {
  const dir = join(root, "digest");
  const exe = join(dir, "codex.exe");
  const checks: string[][] = [];
  const check = (...paths: string[]): Promise<void> => {
    checks.push(paths);
    return Promise.resolve();
  };
  const publish = async (text: string, inspect = check): Promise<number> => {
    const tmp = join(await mkdtemp(join(root, ".tmp-")), "codex.exe");
    await writeFile(tmp, text);
    await publishWindowsStage(tmp, dir, exe, inspect);
    return (await stat(exe)).ino;
  };
  return { checks, dir, exe, publish };
};

describe("codex-stage-reuse", () => {
  it("cold publication preserves the original executable and rechecks access", async () => {
    await withTempDir("life-cold-stage-", async (root) => {
      const { checks, dir, exe, publish } = stageFixture(root);
      expect(await publish("original")).toBe(await publish("changed"));
      expect(await readFile(exe, "utf8")).toBe("original");
      expect(checks.filter((paths) => paths.includes(exe))).toStrictEqual([
        [root, dir, exe],
        [root, dir, exe],
      ]);
    });
  });

  it("recovers after interruption immediately after publication without accepting unrelated links", async () => {
    await withTempDir("life-stage-recovery-", async (root) => {
      const { exe, publish } = stageFixture(root);
      const interrupt = (...paths: string[]): Promise<void> =>
        paths.includes(exe)
          ? Promise.reject(new Error("interrupted after rename"))
          : Promise.resolve();
      await expect(publish("original", interrupt)).rejects.toThrow(
        "interrupted after rename"
      );
      const original = await stat(exe);
      expect(original.nlink).toBe(1);
      expect(await publish("original")).toBe(original.ino);
      await link(exe, join(root, "another.exe"));
      await expect(publish("original")).rejects.toThrow(
        "Unexpected staged executable link"
      );
    });
  });
});

describe("codex-binary stage-then-verify and launch binding", (): void => {
  it("stages into private 0700/0500 dir, preserves verified bytes on swap, and rejects untrusted swaps", async (): Promise<void> => {
    await withTempDir(
      "life-codex-stage-",
      async (root: string): Promise<void> => {
        const out = await runSwapScenario(root);
        expect(out).toStrictEqual({
          afterSwapKind: "untrusted_cli",
          isFirstOk: true,
          isPreserved: true,
          isSecondOk: true,
          rootModeLow: 0,
          stagedMode: STAGED_EXEC_MODE,
          verifyCalls: EXPECTED_TWO_CALLS,
        });
      }
    );
  });

  it("rejects world-writable binaries before staging or verifying", async (): Promise<void> => {
    await withTempDir("life-codex-ww-", async (root: string): Promise<void> => {
      const binDir = join(root, "bin");
      await mkdir(binDir, { mode: PRIVATE_DIR_MODE, recursive: true });
      const src = join(binDir, "codex");
      await writeFile(src, fakeMachO("arm64"));
      await chmod(src, WORLD_WRITABLE_MODE);
      let isVerifyCalled = false;
      const res = await stageAndVerifyCodexBinary(src, {
        arch: "arm64",
        platform: "darwin",
        stagingRoot: join(root, "staged"),
        verifySignature: (): Promise<SignatureVerifyResult> => {
          isVerifyCalled = true;
          return Promise.resolve({ ok: true });
        },
      });
      expect(isVerifyCalled).toBe(false);
      expect(res).toMatchObject({
        ok: false,
        rejection: { code: "world_writable" },
      });
    });
  });

  it("returns missing_cli when no candidate exists", async (): Promise<void> => {
    await withTempDir(
      "life-codex-miss-",
      async (root: string): Promise<void> => {
        const res = await resolveTrustedCodexBinary({
          appBinaries: [],
          arch: "arm64",
          env: envOf([["PATH", ""]]),
          home: root,
          platform: "darwin",
          stagingRoot: join(root, "staged"),
          systemDirs: [],
        });
        expect(res).toMatchObject({ kind: "missing_cli", ok: false });
      }
    );
  });
});

const seedImpostorDirs = async (
  root: string
): Promise<{ machoDir: string; scriptDir: string; sentinel: string }> => {
  const scriptDir = join(root, "script-bin");
  const machoDir = join(root, "macho-bin");
  const sentinel = join(root, "impostor-ran.txt");
  await Promise.all([
    mkdir(scriptDir, { mode: PRIVATE_DIR_MODE, recursive: true }),
    mkdir(machoDir, { mode: PRIVATE_DIR_MODE, recursive: true }),
  ]);
  await Promise.all([
    writeFile(
      join(scriptDir, "codex"),
      `#!/bin/sh\necho ran > "${sentinel}"\n`
    ),
    writeFile(join(machoDir, "codex"), fakeMachO("arm64", "UNSIGNED")),
  ]);
  await Promise.all([
    chmod(join(scriptDir, "codex"), PRIVATE_DIR_MODE),
    chmod(join(machoDir, "codex"), PRIVATE_DIR_MODE),
  ]);
  return { machoDir, scriptDir, sentinel };
};

const runImpostorOnPathScenario = async (
  root: string
): Promise<{ isSentinelCreated: boolean; kind: string; ok: boolean }> => {
  const { machoDir, scriptDir, sentinel } = await seedImpostorDirs(root);
  const res = await resolveTrustedCodexBinary({
    appBinaries: [],
    arch: "arm64",
    env: envOf([["PATH", `${scriptDir}:${machoDir}`]]),
    home: root,
    platform: "darwin",
    publisherCache: new Map(),
    stagingRoot: join(root, "staged"),
    systemDirs: [],
    verifySignature: (): Promise<SignatureVerifyResult> =>
      Promise.resolve({ detail: "unsigned", ok: false }),
  });
  return {
    isSentinelCreated: await isPresent(sentinel),
    kind: res.ok ? "ok" : res.kind,
    ok: res.ok,
  };
};

describe("codex-binary rejects untrusted PATH executables", (): void => {
  it("rejects untrusted executables on PATH without ever executing them", async (): Promise<void> => {
    await withTempDir(
      "life-codex-impostor-",
      async (root: string): Promise<void> => {
        const out = await runImpostorOnPathScenario(root);
        expect(out).toStrictEqual({
          isSentinelCreated: false,
          kind: "untrusted_cli",
          ok: false,
        });
      }
    );
  });

  it("propagates unwritable staging destination as cli_error instead of missing_cli", async (): Promise<void> => {
    await withTempDir(
      "life-codex-stage-err-",
      async (root: string): Promise<void> => {
        const binDir = join(root, "bin");
        await mkdir(binDir, { mode: PRIVATE_DIR_MODE, recursive: true });
        await writeFile(join(binDir, "codex"), fakeMachO("arm64", "VALID"));
        await chmod(join(binDir, "codex"), PRIVATE_DIR_MODE);
        const blockingFile = join(root, "not-a-dir");
        await writeFile(blockingFile, "blocked");
        const res = await resolveTrustedCodexBinary({
          appBinaries: [],
          arch: "arm64",
          env: envOf([["PATH", binDir]]),
          home: root,
          platform: "darwin",
          publisherCache: new Map(),
          stagingRoot: blockingFile,
          systemDirs: [],
        });
        expect(res).toMatchObject({ kind: "cli_error", ok: false });
        expect(res.ok ? "" : res.message).toContain("staging");
        expect(res.ok ? "" : res.message).not.toContain("npm install -g");
      }
    );
  });
});

const winPsExpected = (root: string): [string, string] => [
  [root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"].join("\\"),
  [root, "System32"].join("\\"),
];

describe("codex-binary Windows Authenticode verifier path", (): void => {
  it("resolves Windows Authenticode verifier from SystemRoot and ignores attacker PATH", async (): Promise<void> => {
    const seen: [string | undefined, string | undefined][] = [];
    const okRes: { code: number; stderr: string; stdout: string } = {
      code: 0,
      stderr: "",
      stdout: "verified\r\n",
    };
    const runExec = (
      cmd: string[],
      opts?: { env?: Record<string, string> }
    ): Promise<{ code: number; stderr: string; stdout: string }> => {
      seen.push([cmd[0], opts?.env?.PATH]);
      return Promise.resolve(okRes);
    };
    const [customRoot, fallbackRoot] = await Promise.all([
      verifyOsPublisherSignature("C:\\staged\\codex.exe", "win32", {
        env: envOf([
          ["PATH", "C:\\Attacker\\bin;C:\\Temp"],
          ["SystemRoot", "D:\\Windows\\"],
        ]),
        runExec,
      }),
      verifyOsPublisherSignature("C:\\staged\\codex.exe", "win32", {
        env: envOf([
          ["PATH", "C:\\Evil\\powershell"],
          ["SystemRoot", "relative\\bad"],
        ]),
        runExec,
      }),
    ]);
    expect([customRoot.ok, fallbackRoot.ok]).toStrictEqual([true, true]);
    expect(seen).toStrictEqual([
      winPsExpected("D:\\Windows"),
      winPsExpected("C:\\Windows"),
    ]);
  });
});

const windowsProof = (
  stdout: string,
  code = 0,
  isTimedOut = false
): Promise<SignatureVerifyResult> =>
  verifyOsPublisherSignature("C:\\staged\\codex.exe", "win32", {
    runExec: () =>
      Promise.resolve({ code, stderr: "chain", stdout, timedOut: isTimedOut }),
  });

// A bare cmdlet name makes PowerShell scan every installed module: 20 to 45 s, up to the check's own time limit.
describe("codex-windows-signature-cmdlets: the signature check never scans modules", (): void => {
  it("names the module of every cmdlet outside PowerShell's core", async (): Promise<void> => {
    let script = "";
    await verifyOsPublisherSignature("C:\\staged\\codex.exe", "win32", {
      runExec: (cmd) => {
        script = Buffer.from(cmd.at(-1) ?? "", "base64").toString("utf16le");
        return Promise.resolve({ code: 0, stderr: "", stdout: "verified" });
      },
    });
    const core = new Set(["ForEach-Object", "Where-Object"]);
    const bare = [
      ...script.matchAll(/(?<![\w\\.-])[A-Z][a-z]+(?:[A-Z][a-z]+)*-[A-Z]\w+/gu),
    ]
      .map(([name]) => name)
      .filter((name) => !core.has(name));
    expect(script).toContain("Microsoft.PowerShell.Utility\\New-Object");
    expect(bare).toStrictEqual([]);
  });
});

describe("codex-windows-trust: Windows publisher evidence", (): void => {
  const notTimeValid = 1;
  const revoked = 4;
  const expiry = {
    chain: [notTimeValid],
    expired: true,
    issuerErrors: 0,
    leaf: [notTimeValid],
    timestamped: true,
  };
  it("requires completion even on exit zero", async (): Promise<void> => {
    expect((await windowsProof("")).ok).toBe(false);
    expect((await windowsProof("verified", 1)).ok).toBe(false);
    expect(await windowsProof("verified", 0, true)).toMatchObject({
      detail: "Windows verification interrupted during chain",
      ok: false,
    });
  });
  it("accepts only timestamped leaf expiry", async (): Promise<void> => {
    expect((await windowsProof(JSON.stringify(expiry))).ok).toBe(true);
    const invalid = [
      { timestamped: false },
      { expired: false },
      { issuerErrors: 1 },
      { leaf: [] },
      { leaf: [notTimeValid, revoked] },
      { chain: [notTimeValid, revoked] },
      { chain: [notTimeValid + revoked] },
    ];
    const results = await Promise.all(
      invalid.map((change) =>
        windowsProof(JSON.stringify({ ...expiry, ...change }))
      )
    );
    expect(results.every((result) => !result.ok)).toBe(true);
  });
});

describe.skipIf(!isMac)("codex-binary macOS live codesign", (): void => {
  it("real macOS codesign rejects /bin/ls and stages locally installed OpenAI Codex", async (): Promise<void> => {
    const lsCheck = await verifyOsPublisherSignature("/bin/ls", "darwin");
    expect(lsCheck.ok).toBe(false);
    const { candidates } = await discoverCodexCandidates();
    const [first] = candidates;
    await withTempDir(
      "life-real-stage-",
      async (root: string): Promise<void> => {
        const isStagedOk =
          first === undefined
            ? true
            : (await stageAndVerifyCodexBinary(first, { stagingRoot: root }))
                .ok;
        expect(isStagedOk).toBe(true);
      }
    );
  });
});
