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

import { clock } from "../../apps/server/src/core/clock";
import { WINDOWS } from "../../apps/server/src/core/platform";

// Clean-machine isolation harness for packaged onboarding tests on macOS and Windows.
// Isolates every platform directory (HOME, USERPROFILE, LOCALAPPDATA, APPDATA, XDG_*, TMPDIR, LIFE_*),
// strips developer tools from PATH, disables outbound developer reporting via real settings + NODE_ENV=test,
// blocks accidental non-loopback HTTP(S) traffic via fail-closed discard proxy env vars while leaving loopback open,
// optionally plants hostile inherited git config/hooks/env (reproducing the 0.14.0 SSH-signing pilot failure), and
// provides cross-platform invocation-marker shims to prove synthetic provider binaries are actually executed.

export interface CleanEnvOptions {
  /** Additional directories to place on PATH (e.g. a shim dir for synthetic provider tests). */
  extraPath?: string[];
  /** Plant hostile ~/.gitconfig (mandatory SSH signing + failing hooks) + hostile GIT_* env vars. */
  hostileGit?: boolean;
  /** Optional LIFE_CODE_DIR to preserve (required by the compiled life helper for checkout/runtime lookup). */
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
  machineDir: string;
  root: string;
  stateDir: string;
  tmpDir: string;
  cleanup: () => void;
}

export interface ShimRule {
  contains?: boolean;
  exitCode?: number;
  /** Matches when every token in `matchArgv` appears in order as a prefix of argv (or anywhere when `contains: true`). */
  matchArgv: string[];
  sleepMs?: number;
  stderr?: string;
  stdout?: string;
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
  const hook = join(hooksDir, "pre-commit");
  writeFileSync(
    hook,
    "#!/bin/sh\necho 'hostile pre-commit hook refused commit' >&2\nexit 1\n"
  );
  if (!WINDOWS) {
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
    return [
      join(root, "System32"),
      root,
      join(root, "System32", "Wbem"),
      join(root, "System32", "WindowsPowerShell", "v1.0"),
    ].join(delimiter);
  }
  return ["/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(delimiter);
}

/**
 * Creates a fully isolated clean-machine environment for running packaged Life binaries without touching
 * real user data, credentials, outbound services, or developer tools.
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
  const machineDir = join(root, "life-machine");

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
    machineDir,
  ]) {
    mkdirSync(dir, { recursive: true });
  }

  // Real opt-out in state settings.json (exact strict schema honored by shipping developer-reporting.ts
  // and setup-reporting.ts with zero test switches; NODE_ENV is intentionally NOT "test" so paths.ts uses LIFE_OWNER_DATA_DIR).
  writeFileSync(
    join(stateDir, "settings.json"),
    `${JSON.stringify(
      {
        phone: { siri: false },
        reporting: { analytics: false, diagnostics: false, setup: false },
      },
      null,
      2
    )}\n`,
    { mode: 0o600 }
  );

  const pathParts = [...(options.extraPath ?? []), minimalSystemPath()];
  // Fail-closed discard proxy for any non-loopback HTTP/HTTPS call; loopback stays open for local gateway/MCP.
  // LIFE_NOW activates Life's existing measured-copy boundary (clock.ts): disables PostHog (developer-reporting.ts),
  // disables the public iroh relay UDP/HTTPS socket (mac-link.ts), disables outward sends (replay.ts), and refuses
  // to ever run against the owner's own data directory (platform.ts).
  const discardProxy = "http://127.0.0.1:9";
  const noProxy = "127.0.0.1,localhost,::1";
  const env: Record<string, string> = {
    ALL_PROXY: discardProxy,
    APPDATA: appData,
    HOME: homeDir,
    HTTP_PROXY: discardProxy,
    HTTPS_PROXY: discardProxy,
    LANG: "en_US.UTF-8",
    LIFE_MACHINE_DIR: machineDir,
    LIFE_NOW: clock().toISOString(),
    LIFE_OWNER_DATA_DIR: dataDir,
    LIFE_STATE_DIR: stateDir,
    LOCALAPPDATA: localAppData,
    NO_PROXY: noProxy,
    PATH: pathParts.join(delimiter),
    TEMP: tmpDir,
    TMP: tmpDir,
    TMPDIR: tmpDir,
    USERPROFILE: homeDir,
    XDG_CACHE_HOME: xdgCache,
    XDG_CONFIG_HOME: xdgConfig,
    XDG_DATA_HOME: xdgData,
    XDG_STATE_HOME: xdgState,
    all_proxy: discardProxy,
    http_proxy: discardProxy,
    https_proxy: discardProxy,
    no_proxy: noProxy,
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
    machineDir,
    root,
    stateDir,
    tmpDir,
  };
}

/**
 * Installs an executable synthetic provider shim into `shimDir` that appends a valid JSONL marker record
 * (`{ bin, argv, cwd, pid, ts }`) to `markerFile` every time it runs. Proves the fake was actually
 * invoked and was never silently shadowed by a real bundled binary.
 * Uses Base64-encoded JSON config on both POSIX and Windows (UTF-8 without BOM) so embedded JSON quotes,
 * newlines, and Windows paths never break script quoting.
 */
export function installMarkerShim(
  shimDir: string,
  binName: string,
  markerFile: string,
  options: {
    exitCode?: number;
    rules?: ShimRule[];
    sleepMs?: number;
    stderr?: string;
    stdout?: string;
  } = {}
): string {
  mkdirSync(shimDir, { recursive: true });
  const cfg = {
    bin: binName,
    defaultRule: {
      exitCode: options.exitCode ?? 0,
      sleepMs: options.sleepMs ?? 0,
      stderr: options.stderr ?? "",
      stdout: options.stdout ?? "",
    },
    markerFile,
    rules: options.rules ?? [],
  };
  const cfgB64 = Buffer.from(JSON.stringify(cfg), "utf8").toString("base64");

  if (WINDOWS) {
    const ps1Path = join(shimDir, `${binName}.shim.ps1`);
    const cmdPath = join(shimDir, `${binName}.cmd`);
    const ps1 = [
      `$cfg = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${cfgB64}')) | ConvertFrom-Json`,
      `$argv = @($args | ForEach-Object { [string]$_ })`,
      `$rec = [ordered]@{ bin = $cfg.bin; argv = $argv; cwd = (Get-Location).Path; pid = $PID; ts = (Get-Date).ToUniversalTime().ToString("o") }`,
      `$utf8NoBom = New-Object System.Text.UTF8Encoding($false)`,
      `[System.IO.File]::AppendAllText($cfg.markerFile, ($rec | ConvertTo-Json -Compress) + "\`n", $utf8NoBom)`,
      `$chosen = $cfg.defaultRule`,
      `foreach ($r in $cfg.rules) {`,
      `  $m = @($r.matchArgv)`,
      `  $ok = $false`,
      `  if ($r.contains) {`,
      `    $ok = $true`,
      `    foreach ($tok in $m) { if ($argv -notcontains $tok) { $ok = $false; break } }`,
      `  } elseif ($argv.Count -ge $m.Count) {`,
      `    $ok = $true`,
      `    for ($i = 0; $i -lt $m.Count; $i++) { if ($argv[$i] -ne $m[$i]) { $ok = $false; break } }`,
      `  }`,
      `  if ($ok) { $chosen = $r; break }`,
      `}`,
      `if ($chosen.sleepMs -and [int]$chosen.sleepMs -gt 0) { Start-Sleep -Milliseconds ([int]$chosen.sleepMs) }`,
      `if ($chosen.stdout) { [Console]::Out.Write([string]$chosen.stdout) }`,
      `if ($chosen.stderr) { [Console]::Error.Write([string]$chosen.stderr) }`,
      `$code = if ($null -ne $chosen.exitCode) { [int]$chosen.exitCode } else { 0 }`,
      `exit $code`,
    ].join("\r\n");
    writeFileSync(ps1Path, `${ps1}\r\n`);
    writeFileSync(
      cmdPath,
      `@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "${ps1Path}" %*\r\nexit /b %ERRORLEVEL%\r\n`
    );
    return cmdPath;
  }

  const scriptPath = join(shimDir, binName);
  const script = `#!/bin/sh
exec /usr/bin/python3 -c '
import base64, json, os, sys, time
cfg = json.loads(base64.b64decode("${cfgB64}").decode("utf-8"))
argv = sys.argv[1:]
rec = {"bin": cfg["bin"], "argv": argv, "cwd": os.getcwd(), "pid": os.getpid(), "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
with open(cfg["markerFile"], "a", encoding="utf-8") as f:
    f.write(json.dumps(rec) + "\\n")
    f.flush()
chosen = cfg["defaultRule"]
for r in cfg.get("rules", []):
    m = r["matchArgv"]
    if r.get("contains"):
        ok = all(tok in argv for tok in m)
    else:
        ok = len(argv) >= len(m) and argv[:len(m)] == m
    if ok:
        chosen = r
        break
sleep_ms = chosen.get("sleepMs") or 0
if sleep_ms > 0:
    time.sleep(sleep_ms / 1000.0)
if chosen.get("stdout"):
    sys.stdout.write(chosen["stdout"])
    sys.stdout.flush()
if chosen.get("stderr"):
    sys.stderr.write(chosen["stderr"])
    sys.stderr.flush()
sys.exit(chosen.get("exitCode", 0))
' "$@"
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

/** Reads all recorded shim invocation markers from `markerFile` (strips any UTF-8 BOM from Windows PowerShell). */
export function readMarkerLog(markerFile: string): ShimMarker[] {
  if (!existsSync(markerFile)) {
    return [];
  }
  return readFileSync(markerFile, "utf8")
    .replace(/^\uFEFF/u, "")
    .split(/\r?\n/u)
    .map((line) => line.replace(/^\uFEFF/u, "").trim())
    .filter((line) => line !== "")
    .map((line) => ShimMarkerSchema.parse(JSON.parse(line)));
}
