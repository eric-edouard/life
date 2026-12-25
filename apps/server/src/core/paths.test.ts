import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";

import {
  IS_COMPILED_HELPER,
  isToolsFirstOnPath,
  windowsBundledGitBashOf,
  windowsBundledPathOf,
  windowsGitBashEnvValueOf,
} from "./helper-environment";
import {
  LIFE_CODE_DIR,
  mayDefaultOwnerDataDirOf,
  real,
  selfCommandOf,
} from "./paths";

const PATHS_MODULE = join(LIFE_CODE_DIR, "apps/server/src/core/paths.ts");
const runBun = (
  args: string[],
  options: {
    cwd?: string;
    env: Record<string, string | undefined>;
    stdin?: Uint8Array;
  }
) =>
  Bun.spawnSync([process.execPath, ...args], {
    cwd: options.cwd,
    env: options.env,
    stdin: options.stdin,
    timeout: 30_000,
  });

const sandboxEnvOf = (
  sandbox: string,
  overrides: Record<string, string | undefined> = {}
): Record<string, string | undefined> => {
  const {
    LIFE_OWNER_DATA_DIR: _dataDir,
    LIFE_STATE_DIR: _stateDir,
    LIFE_TEST_DATA_COPY: _copy,
    LIFE_TEST_SHARES_COPY: _shares,
    NODE_ENV: _nodeEnv,
    ...rest
  } = process.env;
  const merged: Record<string, string | undefined> = {
    ...rest,
    HOME: join(sandbox, "home"),
    USERPROFILE: join(sandbox, "home"),
    ...overrides,
  };
  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined)
  );
};

test("a starting PATH has the exe's tools first only when its first entry is that folder", () => {
  const tools = "C:\\Users\\someone\\AppData\\Local\\Life\\tools\\bin";
  expect(
    isToolsFirstOnPath(
      `${tools};C:\\Users\\someone\\AppData\\Local\\Life\\tools\\git\\cmd;C:\\Windows`,
      tools
    )
  ).toBe(true);
  expect(isToolsFirstOnPath(tools.toUpperCase(), tools)).toBe(true);
  expect(isToolsFirstOnPath(`C:\\Windows;${tools}`, tools)).toBe(false);
  expect(isToolsFirstOnPath("C:\\Windows", tools)).toBe(false);
  expect(isToolsFirstOnPath("", tools)).toBe(false);
  expect(isToolsFirstOnPath(undefined, tools)).toBe(false);
});

test("bundled Windows Git Bash resolves paths with spaces, heals stale overrides, and keeps usr\\bin last on PATH", () => {
  const appDir = "C:\\Users\\Sam Example\\AppData\\Local\\Life App\\current";
  const binBash = `${appDir}\\tools\\git\\bin\\bash.exe`;
  const usrBash = `${appDir}\\tools\\git\\usr\\bin\\bash.exe`;

  // Prefers tools\git\bin\bash.exe when both exist.
  expect(
    windowsBundledGitBashOf(appDir, (f) => f === binBash || f === usrBash)
  ).toBe(binBash);
  // Falls back to tools\git\usr\bin\bash.exe.
  expect(windowsBundledGitBashOf(appDir, (f) => f === usrBash)).toBe(usrBash);
  // Returns undefined when absent.
  expect(windowsBundledGitBashOf(appDir, () => false)).toBeUndefined();

  // Preserves valid user override, heals broken/missing override to bundled bash.exe.
  const customBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  expect(
    windowsGitBashEnvValueOf(
      customBash,
      appDir,
      (f) => f === customBash || f === binBash
    )
  ).toBe(customBash);
  expect(
    windowsGitBashEnvValueOf(
      "C:\\Deleted\\bash.exe",
      appDir,
      (f) => f === binBash
    )
  ).toBe(binBash);
  expect(
    windowsGitBashEnvValueOf(undefined, appDir, (f) => f === binBash)
  ).toBe(binBash);

  // PATH puts tools\bin and tools\git\cmd first and appends tools\git\usr\bin at the end (no System32 shadowing).
  const built = windowsBundledPathOf(
    appDir,
    "C:\\Windows\\System32;C:\\Windows"
  );
  expect(built.split(";")).toEqual([
    `${appDir}\\tools\\bin`,
    `${appDir}\\tools\\git\\cmd`,
    "C:\\Windows\\System32",
    "C:\\Windows",
    `${appDir}\\tools\\git\\usr\\bin`,
  ]);
  // Never duplicates usr\bin if already present (case-insensitive).
  expect(
    windowsBundledPathOf(appDir, `${appDir}\\TOOLS\\GIT\\USR\\BIN`).split(";")
  ).toEqual([
    `${appDir}\\tools\\bin`,
    `${appDir}\\tools\\git\\cmd`,
    `${appDir}\\TOOLS\\GIT\\USR\\BIN`,
  ]);
});

test("this same program runs with its arguments: the compiled exe, or a checkout's bun and Life's entry", () => {
  const command = selfCommandOf(["voice", "status"]);
  // The program itself, always: never a second copy of Life's code.
  expect(command[0]).toBe(process.execPath);
  // A checkout names its entry; the compiled exe carries it (`IS_COMPILED_HELPER`).
  expect(command.slice(1, -2)).toEqual(
    IS_COMPILED_HELPER
      ? []
      : [join(LIFE_CODE_DIR, "apps/server/src/agent-service/life-entry.ts")]
  );
  expect(command.slice(-2)).toEqual(["voice", "status"]);
});

test("an inherited TMPDIR that is gone falls back to the system's before anything makes a temp folder (1 Dec 2026)", () => {
  const run = runBun(
    [
      "-e",
      `await import(${JSON.stringify(PATHS_MODULE)}); const os = await import("node:os"); const fs = await import("node:fs"); console.log(fs.existsSync(os.tmpdir()))`,
    ],
    { env: { ...process.env, NODE_ENV: "test", TMPDIR: "/nonexistent/gone" } }
  );
  expect(run.stdout.toString().trim()).toBe("true");
});

test("mayDefaultOwnerDataDirOf allows compiled helpers, CLI, search worker, repo tools and voice server on POSIX and Windows, and refuses eval, stdin and scratch scripts", () => {
  const macRepo = "/Users/example/work/life";
  const winRepo = "C:\\Users\\example\\work\\life";

  // Allowed entries (POSIX).
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: macRepo,
      isCompiledHelper: true,
      isMainThread: true,
      main: "/$bunfs/root/life-entry.ts",
      paths: posix,
    })
  ).toBe(true);
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: macRepo,
      isCompiledHelper: false,
      isMainThread: true,
      main: `${macRepo}/apps/server/src/agent-service/life-entry.ts`,
      paths: posix,
    })
  ).toBe(true);
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: macRepo,
      isCompiledHelper: false,
      isMainThread: true,
      main: `${macRepo}/apps/server/src/agent-service/runtimes/send-guard-hook.ts`,
      paths: posix,
    })
  ).toBe(true);
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: "/Applications/Life.app/Contents/Resources",
      isCompiledHelper: false,
      isMainThread: true,
      main: "/Applications/Life.app/Contents/Resources/apps/server/src/agent-service/runtimes/send-guard-hook.js",
      paths: posix,
    })
  ).toBe(true);
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: macRepo,
      isCompiledHelper: false,
      isMainThread: false,
      main: `${macRepo}/apps/server/src/host/search/search-worker.ts`,
      paths: posix,
    })
  ).toBe(true);
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: macRepo,
      isCompiledHelper: false,
      isMainThread: true,
      isTrackedTool: true,
      main: `${macRepo}/scripts/gates/scrub-check.ts`,
      paths: posix,
    })
  ).toBe(true);
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: macRepo,
      isCompiledHelper: false,
      isMainThread: true,
      isTrackedTool: true,
      main: `${macRepo}/apps/voice-server/scripts/eval-voices.ts`,
      paths: posix,
    })
  ).toBe(true);
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: macRepo,
      isCompiledHelper: false,
      isMainThread: true,
      main: `${macRepo}/apps/voice-server/src/index.ts`,
      paths: posix,
    })
  ).toBe(true);
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: "/Applications",
      isBundledVoiceServer: true,
      isCompiledHelper: false,
      isMainThread: true,
      main: "/Applications/Life.app/Contents/Resources/voice-server/index.js",
      paths: posix,
    })
  ).toBe(true);

  // Allowed entries (Windows, including drive-letter casing and bundled voice server).
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: winRepo,
      isCompiledHelper: true,
      isMainThread: true,
      main: "B:\\~BUN\\root\\life-entry.ts",
      paths: win32,
    })
  ).toBe(true);
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: winRepo,
      isCompiledHelper: false,
      isMainThread: true,
      main: "c:\\users\\example\\work\\life\\apps\\server\\src\\agent-service\\life-entry.ts",
      paths: win32,
    })
  ).toBe(true);
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: winRepo,
      isCompiledHelper: false,
      isMainThread: true,
      isTrackedTool: true,
      main: `${winRepo}\\scripts\\gates\\cases-check.ts`,
      paths: win32,
    })
  ).toBe(true);
  expect(
    mayDefaultOwnerDataDirOf({
      codeDir: "C:\\Users\\example\\AppData\\Local",
      isBundledVoiceServer: true,
      isCompiledHelper: false,
      isMainThread: true,
      main: "C:\\Users\\example\\AppData\\Local\\LifeApp\\current\\resources\\voice-server\\index.js",
      paths: win32,
    })
  ).toBe(true);

  // Refused entries (POSIX & Windows): eval, stdin (even from scripts/), scratch scripts, direct worker, prefix tricks.
  for (const [label, ctx] of [
    [
      "posix eval",
      {
        codeDir: macRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: `${macRepo}/[eval]`,
        paths: posix,
      },
    ],
    [
      "posix eval inside scripts/",
      {
        codeDir: macRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: `${macRepo}/scripts/[eval]`,
        paths: posix,
      },
    ],
    [
      "posix stdin",
      {
        codeDir: macRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: `${macRepo}/[stdin]`,
        paths: posix,
      },
    ],
    [
      "posix stdin inside scripts/",
      {
        codeDir: macRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: `${macRepo}/scripts/[stdin]`,
        paths: posix,
      },
    ],
    [
      "posix temp scratch",
      {
        codeDir: macRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: "/tmp/scratch.ts",
        paths: posix,
      },
    ],
    [
      "posix repo-root scratch",
      {
        codeDir: macRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: `${macRepo}/scratch.ts`,
        paths: posix,
      },
    ],
    [
      "posix server module scratch",
      {
        codeDir: macRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: `${macRepo}/apps/server/src/scratch.ts`,
        paths: posix,
      },
    ],
    [
      "posix scripts-sibling prefix trick",
      {
        codeDir: macRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: `${macRepo}/scripts-scratch/run.ts`,
        paths: posix,
      },
    ],
    [
      "posix search-worker on main thread",
      {
        codeDir: macRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: `${macRepo}/apps/server/src/host/search/search-worker.ts`,
        paths: posix,
      },
    ],
    [
      "posix empty main",
      {
        codeDir: macRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: "",
        paths: posix,
      },
    ],
    [
      "windows eval",
      {
        codeDir: winRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: `${winRepo}\\[eval]`,
        paths: win32,
      },
    ],
    [
      "windows eval inside scripts/",
      {
        codeDir: winRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: `${winRepo}\\scripts\\[eval]`,
        paths: win32,
      },
    ],
    [
      "windows stdin",
      {
        codeDir: winRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: `${winRepo}\\[stdin]`,
        paths: win32,
      },
    ],
    [
      "windows scratch on another drive",
      {
        codeDir: winRepo,
        isCompiledHelper: false,
        isMainThread: true,
        main: "D:\\scratch\\wipe.ts",
        paths: win32,
      },
    ],
  ] as const) {
    expect(mayDefaultOwnerDataDirOf(ctx), label).toBe(false);
  }
});

test("ad hoc eval, stdin and scratch scripts without NODE_ENV or LIFE_OWNER_DATA_DIR refuse to default to ~/Life and leave the request ledger untouched", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "life-ad-hoc-guard-"));
  try {
    const fakeLive = join(sandbox, "home", "Life");
    const ledger = join(fakeLive, "memory", "requests-for-owner.jsonl");
    const originalLedger = '{"id":"req_synthetic","kind":"asked"}\n';
    mkdirSync(join(fakeLive, "memory"), { recursive: true });
    writeFileSync(ledger, originalLedger);

    const probe = `const { OWNER_DATA_DIR } = await import(${JSON.stringify(PATHS_MODULE)}); console.log(OWNER_DATA_DIR);`;
    const toolScratch = join(sandbox, "scripts", "scratch.ts");
    mkdirSync(join(sandbox, "scripts"));
    writeFileSync(toolScratch, probe);
    const scratch = join(sandbox, "scratch.ts");
    writeFileSync(scratch, probe);

    const refusedRuns = [
      {
        args: [toolScratch],
        cwd: sandbox,
        env: sandboxEnvOf(sandbox, { LIFE_CODE_DIR: sandbox }),
        label: "scratch in scripts without a committed entry",
      },
      {
        args: ["-e", probe],
        cwd: LIFE_CODE_DIR,
        env: sandboxEnvOf(sandbox),
        label: "bun -e with unset env",
      },
      {
        args: ["-p", `await import(${JSON.stringify(PATHS_MODULE)})`],
        cwd: LIFE_CODE_DIR,
        env: sandboxEnvOf(sandbox),
        label: "bun -p with unset env",
      },
      {
        args: ["-e", probe],
        cwd: join(LIFE_CODE_DIR, "scripts"),
        env: sandboxEnvOf(sandbox),
        label: "bun -e from scripts/ cwd",
      },
      {
        args: ["-e", probe],
        cwd: LIFE_CODE_DIR,
        env: sandboxEnvOf(sandbox, { LIFE_OWNER_DATA_DIR: "   " }),
        label: "bun -e with whitespace LIFE_OWNER_DATA_DIR",
      },
      {
        args: ["-"],
        cwd: LIFE_CODE_DIR,
        env: sandboxEnvOf(sandbox),
        label: "bun - (stdin) with unset env",
        stdin: new TextEncoder().encode(probe),
      },
      {
        args: [scratch],
        cwd: LIFE_CODE_DIR,
        env: sandboxEnvOf(sandbox),
        label: "scratch script with unset env",
      },
    ];

    for (const entry of refusedRuns) {
      const run = runBun(entry.args, {
        cwd: entry.cwd,
        env: entry.env,
        stdin: entry.stdin,
      });
      expect(run.exitCode, entry.label).not.toBe(0);
      expect(run.stderr.toString(), entry.label).toContain(
        "Refusing to default OWNER_DATA_DIR to ~/Life"
      );
      expect(readFileSync(ledger, "utf8"), entry.label).toBe(originalLedger);
    }

    // Explicit LIFE_OWNER_DATA_DIR and NODE_ENV=test remain allowed and never touch fake ~/Life.
    const explicitData = join(sandbox, "explicit-data");
    mkdirSync(join(explicitData, "memory"), { recursive: true });
    const explicitRun = runBun(
      [
        "-e",
        `const { OWNER_DATA_DIR } = await import(${JSON.stringify(PATHS_MODULE)}); console.log(OWNER_DATA_DIR);`,
      ],
      {
        cwd: LIFE_CODE_DIR,
        env: sandboxEnvOf(sandbox, {
          LIFE_OWNER_DATA_DIR: explicitData,
          LIFE_STATE_DIR: join(sandbox, "explicit-state"),
        }),
      }
    );
    expect(explicitRun.exitCode, explicitRun.stderr.toString()).toBe(0);
    expect(explicitRun.stdout.toString().trim()).toBe(real(explicitData));

    const testModeRun = runBun(
      [
        "-e",
        `const { OWNER_DATA_DIR } = await import(${JSON.stringify(PATHS_MODULE)}); console.log(OWNER_DATA_DIR);`,
      ],
      {
        cwd: LIFE_CODE_DIR,
        env: sandboxEnvOf(sandbox, { NODE_ENV: "test" }),
      }
    );
    expect(testModeRun.exitCode, testModeRun.stderr.toString()).toBe(0);
    expect(testModeRun.stdout.toString().trim()).not.toBe(real(fakeLive));

    // Legitimate CLI and intentional repo tool still start with unset NODE_ENV and LIFE_OWNER_DATA_DIR.
    const cliRun = runBun(
      [
        join(LIFE_CODE_DIR, "apps/server/src/agent-service/life-entry.ts"),
        "--help",
      ],
      {
        cwd: LIFE_CODE_DIR,
        env: sandboxEnvOf(sandbox, {
          LIFE_STATE_DIR: join(sandbox, "cli-state"),
        }),
      }
    );
    expect(cliRun.exitCode, cliRun.stderr.toString()).toBe(0);

    const toolRun = runBun(
      [join(LIFE_CODE_DIR, "scripts/gates/scrub-check.ts"), "--help"],
      {
        cwd: LIFE_CODE_DIR,
        env: sandboxEnvOf(sandbox, {
          LIFE_STATE_DIR: join(sandbox, "tool-state"),
        }),
      }
    );
    expect(toolRun.exitCode, toolRun.stderr.toString()).toBe(0);
    expect(readFileSync(ledger, "utf8")).toBe(originalLedger);
  } finally {
    rmSync(sandbox, { force: true, recursive: true });
  }
}, 60_000);
