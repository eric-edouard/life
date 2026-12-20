import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { z } from "zod";

import { WINDOWS } from "../../apps/server/src/core/platform";

// Clean-machine isolation harness for packaged onboarding tests on macOS and Windows.
// Isolates every platform directory (HOME, USERPROFILE, LOCALAPPDATA, APPDATA, XDG_*, TMPDIR, LIFE_*),
// strips developer tools from PATH, blocks outbound reporting/credentials, optionally plants hostile
// inherited git config/hooks/env (reproducing the 0.14.0 SSH-signing pilot failure), and provides
// invocation-marker shims to prove synthetic provider binaries are actually executed (never shadowed).

export interface CleanEnvOptions {
  /** Additional directories to place on PATH (e.g. a shim dir for synthetic provider tests). */
  extraPath?: string[];
  /** Plant hostile ~/.gitconfig (mandatory SSH signing + failing hooks) + hostile GIT_* env vars. */
  hostileGit?: boolean;
  /** Optional LIFE_CODE_DIR to preserve (required by compiled Mac helper for checkout/runtime lookup). */
  lifeCodeDir?: string;
  /** Optional base directory; defaults to a fresh mkdtemp folder under os.tmpdir(). */
  root?: string;
}

export interface CleanEnv {
  dataDir: string;
  decoyGitDir?: string;
  env: Record<string, string>;
  homeDir: string;
  localAppData: string;
  root: string;
  stateDir: string;
  tmpDir: string;
  cleanup: () => void;
}

export interface ShimMarker {
  argv: string[];
  bin: string;
  cwd: string;
  pid: number;
  ts: string;
}

const HOSTILE_GITCONFIG = `[user]
\tname = Pilot Hostile
\temail = hostile-pilot@example.test
\tsigningkey = /nonexistent/id_ed25519.pub
[gpg]
\tformat = ssh
[commit]
\tgpgsign = true
[tag]
\tgpgsign = true
`;

/**
 * Plants hostile global git defaults (mandatory SSH signing with missing key + failing pre-commit hook)
 * inside `homeDir`. Used both by `createCleanEnv({ hostileGit: true })` and disposable CI runners.
 */
export function plantHostileGitConfig(homeDir: string): {
  gitconfigPath: string;
  hooksDir: string;
} {
  mkdirSync(homeDir, { recursive: true });
  const hooksDir = join(homeDir, ".hostile-git-hooks");
  mkdirSync(hooksDir, { recursive: true });
  if (WINDOWS) {
    writeFileSync(
      join(hooksDir, "pre-commit"),
      "#!/bin/sh\necho 'hostile pre-commit hook refused commit' >&2\nexit 1\n"
    );
  } else {
    const hook = join(hooksDir, "pre-commit");
    writeFileSync(
      hook,
      "#!/bin/sh\necho 'hostile pre-commit hook refused commit' >&2\nexit 1\n"
    );
    chmodSync(hook, 0o755);
  }
  const gitconfigPath = join(homeDir, ".gitconfig");
  const normalizedHooks = hooksDir.replaceAll("\\", "/");
  writeFileSync(
    gitconfigPath,
    `${HOSTILE_GITCONFIG}[core]\n\thooksPath = ${normalizedHooks}\n`
  );
  return { gitconfigPath, hooksDir };
}

/** Minimal OS-only base PATH with all developer toolchains (Homebrew, Bun, nvm, Cargo, ~/.local) stripped. */
export function minimalSystemPath(): string {
  if (WINDOWS) {
    const root = Bun.env.SystemRoot ?? "C:\\Windows";
    return [join(root, "System32"), root, join(root, "System32", "Wbem")].join(
      delimiter
    );
  }
  return ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter);
}

/**
 * Creates a fully isolated clean-machine environment for running packaged Life binaries without touching
 * real user data, credentials, or developer tools.
 */
export function createCleanEnv(options: CleanEnvOptions = {}): CleanEnv {
  const root =
    options.root ?? mkdtempSync(join(tmpdir(), "life-clean-machine-"));
  const homeDir = join(root, "home");
  const localAppData = join(root, "local-app-data");
  const appData = join(root, "roaming-app-data");
  const xdgConfig = join(root, "xdg-config");
  const xdgData = join(root, "xdg-data");
  const xdgState = join(root, "xdg-state");
  const xdgCache = join(root, "xdg-cache");
  const tmpDir = join(root, "tmp");
  const dataDir = join(root, "life-data");
  const stateDir = join(root, "life-state");

  for (const dir of [
    homeDir,
    localAppData,
    appData,
    xdgConfig,
    xdgData,
    xdgState,
    xdgCache,
    tmpDir,
    dataDir,
    stateDir,
  ]) {
    mkdirSync(dir, { recursive: true });
  }

  const pathParts = [...(options.extraPath ?? []), minimalSystemPath()];
  const env: Record<string, string> = {
    APPDATA: appData,
    HOME: homeDir,
    LANG: "en_US.UTF-8",
    LIFE_DISABLE_REPORTING: "1",
    LIFE_OWNER_DATA_DIR: dataDir,
    LIFE_STATE_DIR: stateDir,
    LOCALAPPDATA: localAppData,
    PATH: pathParts.join(delimiter),
    TEMP: tmpDir,
    TMP: tmpDir,
    TMPDIR: tmpDir,
    USERPROFILE: homeDir,
    XDG_CACHE_HOME: xdgCache,
    XDG_CONFIG_HOME: xdgConfig,
    XDG_DATA_HOME: xdgData,
    XDG_STATE_HOME: xdgState,
  };

  if (WINDOWS) {
    if (Bun.env.SystemRoot !== undefined && Bun.env.SystemRoot !== "") {
      env.SystemRoot = Bun.env.SystemRoot;
    }
    if (Bun.env.COMSPEC !== undefined && Bun.env.COMSPEC !== "") {
      env.COMSPEC = Bun.env.COMSPEC;
    }
    if (Bun.env.PATHEXT !== undefined && Bun.env.PATHEXT !== "") {
      env.PATHEXT = Bun.env.PATHEXT;
    }
  }
  if (options.lifeCodeDir !== undefined && options.lifeCodeDir !== "") {
    env.LIFE_CODE_DIR = options.lifeCodeDir;
  }

  let decoyGitDir: string | undefined;
  if (options.hostileGit === true) {
    plantHostileGitConfig(homeDir);
    // Decoy git repo WITH a remote: verifies Life's data-repo git strips GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE / GIT_CONFIG_COUNT.
    const decoyWork = join(root, "decoy-repo");
    decoyGitDir = join(decoyWork, ".git");
    mkdirSync(decoyGitDir, { recursive: true });
    writeFileSync(
      join(decoyGitDir, "config"),
      '[core]\n\trepositoryformatversion = 0\n\tbare = false\n[remote "origin"]\n\turl = https://invalid.test/decoy.git\n'
    );
    writeFileSync(join(decoyGitDir, "HEAD"), "ref: refs/heads/main\n");
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "commit.gpgsign";
    env.GIT_CONFIG_VALUE_0 = "true";
    env.GIT_DIR = decoyGitDir;
    env.GIT_INDEX_FILE = join(decoyGitDir, "index");
    env.GIT_WORK_TREE = decoyWork;
  }

  return {
    cleanup: () => {
      rmSync(root, { force: true, recursive: true });
    },
    dataDir,
    decoyGitDir,
    env,
    homeDir,
    localAppData,
    root,
    stateDir,
    tmpDir,
  };
}

/**
 * Installs an executable synthetic provider shim into `shimDir` that appends a JSONL marker record
 * (`{ bin, argv, cwd, pid, ts }`) to `markerFile` every time it runs. Proves the fake was actually
 * invoked and was never silently shadowed by a real bundled binary.
 */
export function installMarkerShim(
  shimDir: string,
  binName: string,
  markerFile: string,
  options: {
    exitCode?: number;
    stderr?: string;
    stdout?: string;
  } = {}
): string {
  mkdirSync(shimDir, { recursive: true });
  const exitCode = options.exitCode ?? 0;
  const stdout = options.stdout ?? "";
  const stderr = options.stderr ?? "";

  if (WINDOWS) {
    const scriptPath = join(shimDir, `${binName}.cmd`);
    const escapedMarker = markerFile.replaceAll('"', '""');
    const lines = [
      "@echo off",
      `echo {"bin":"${binName}","argv":["%*"],"cwd":"%CD%","pid":0,"ts":"shim"}>>"${escapedMarker}"`,
      ...(stdout ? [`echo ${stdout}`] : []),
      ...(stderr ? [`echo ${stderr} 1>&2`] : []),
      `exit /b ${exitCode}`,
    ];
    writeFileSync(scriptPath, `${lines.join("\r\n")}\r\n`);
    return scriptPath;
  }

  const scriptPath = join(shimDir, binName);
  const markerJson = JSON.stringify(markerFile);
  const binJson = JSON.stringify(binName);
  const outJson = JSON.stringify(stdout);
  const errJson = JSON.stringify(stderr);
  const script = `#!/bin/sh
/usr/bin/python3 -c '
import json, os, sys, time
rec = {"bin": ${binJson}, "argv": sys.argv[1:], "cwd": os.getcwd(), "pid": os.getpid(), "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
with open(${markerJson}, "a", encoding="utf-8") as f:
    f.write(json.dumps(rec) + "\\n")
out = ${outJson}
err = ${errJson}
if out: sys.stdout.write(out)
if err: sys.stderr.write(err)
' "$@"
exit ${exitCode}
`;
  writeFileSync(scriptPath, script);
  chmodSync(scriptPath, 0o755);
  return scriptPath;
}

const ShimMarkerSchema = z.object({
  argv: z.array(z.string()),
  bin: z.string(),
  cwd: z.string(),
  pid: z.number(),
  ts: z.string(),
});

/** Reads all recorded shim invocation markers from `markerFile`. */
export function readMarkerLog(markerFile: string): ShimMarker[] {
  if (!existsSync(markerFile)) {
    return [];
  }
  return readFileSync(markerFile, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => ShimMarkerSchema.parse(JSON.parse(line)));
}

/** Runs an installed shim with `--version` under `env` and asserts it succeeded and wrote a marker. */
export function verifyMarkerShim(
  binName: string,
  markerFile: string,
  env: Record<string, string>
): void {
  const probe = Bun.spawnSync([binName, "--version"], {
    env,
    stderr: "pipe",
    stdout: "pipe",
  });
  if (probe.exitCode !== 0) {
    throw new Error(
      `synthetic shim ${binName} failed (${probe.exitCode}): ${probe.stderr.toString()}`
    );
  }
  const markers = readMarkerLog(markerFile);
  if (!markers.some((m) => m.bin === binName)) {
    throw new Error(
      `synthetic shim ${binName} was shadowed and wrote no invocation marker`
    );
  }
}
