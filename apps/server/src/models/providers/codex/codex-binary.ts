// Native Codex CLI discovery and executable header validation (macOS Mach-O and Windows PE).
// Pure filesystem inspection only: never spawns a shell, Node, or Codex itself.
import {
  access,
  lstat,
  open,
  readdir,
  readFile,
  realpath,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { cliEnv } from "../../../core/cli-env";
import { LIFE_CODE_DIR } from "../../../core/paths";
import { HOME, isMac, WINDOWS } from "../../../core/platform";

interface BinaryIdentity {
  ctimeMs: number;
  dev: number;
  ino: number;
  mtimeMs: number;
  path: string;
  sha256: string;
  size: number;
}

interface StagedCodexBinary {
  identity: BinaryIdentity;
  sourcePath: string;
  stagedPath: string;
}

type CodexRejectionCode =
  | "missing"
  | "project_bin"
  | "wrapper_unresolved"
  | "world_writable"
  | "wrong_format"
  | "wrong_arch"
  | "untrusted_signature"
  | "stage_failed";

interface CodexDiscoveryRejection {
  candidate: string;
  code: CodexRejectionCode;
  detail: string;
}

type CodexResolveResult =
  | {
      binary: StagedCodexBinary;
      ok: true;
      rejections: CodexDiscoveryRejection[];
    }
  | {
      kind: "missing_cli" | "untrusted_cli" | "cli_error";
      message: string;
      ok: false;
      rejections: CodexDiscoveryRejection[];
    };

interface SignatureVerifyResult {
  detail?: string;
  ok: boolean;
}

interface CodexBinaryOps {
  /** Override macOS OpenAI desktop app CLI paths (defaults to Codex.app / ChatGPT.app). */
  appBinaries?: string[];
  arch?: string;
  env?: Record<string, string | undefined>;
  home?: string;
  platform?: NodeJS.Platform;
  /** Optional isolated publisher-trust cache (defaults to process-local cache). */
  publisherCache?: Map<string, StagedCodexBinary>;
  /** Override private staging root (defaults to `<MACHINE_DIR>/codex-verified`). */
  stagingRoot?: string;
  /** Override fixed system bin paths (defaults to /opt/homebrew/bin, /usr/local/bin on macOS). */
  systemDirs?: string[];
  /** Custom OS publisher verifier for deterministic unit tests. */
  verifySignature?: (
    stagedPath: string,
    platform: NodeJS.Platform
  ) => Promise<SignatureVerifyResult>;
}

interface FormatCheck {
  code?: "wrong_format" | "wrong_arch";
  detail?: string;
  ok: boolean;
}

const MACHO = {
  cpuArm64: 0x01_00_00_0c,
  cpuOffset: 4,
  cpuX64: 0x01_00_00_07,
  fatEntryBytes: 20,
  fatHeaderBytes: 8,
  fatMagic: 0xca_fe_ba_be,
  magicBe: 0xfe_ed_fa_cf,
  magicLe: 0xcf_fa_ed_fe,
};
const PE = {
  headerMinExtra: 6,
  machineArm64: 0xaa_64,
  machineOffset: 4,
  machineX64: 0x86_64,
  mz0: 0x4d,
  mz1: 0x5a,
  offsetAddr: 0x3c,
  sigE: 0x45,
  sigP: 0x50,
  sigZero2: 2,
  sigZero3: 3,
};
const BINARY_LIMITS = {
  decimalRadix: 10,
  headerReadBytes: 4096,
  hexRadix: 16,
  minHeaderBytes: 64,
};
const SCRIPT_EXTS = [".js", ".mjs", ".cjs", ".cmd", ".ps1"];

const hostPlatform = (): NodeJS.Platform => {
  if (WINDOWS) {
    return "win32";
  }
  return isMac ? "darwin" : "linux";
};

const isExistingPath = async (p: string): Promise<boolean> => {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
};

const isExistingOrSymlink = async (p: string): Promise<boolean> => {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
};

const errorMessageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const codexHostName = (
  platform: NodeJS.Platform
): "codex-code-mode-host.exe" | "codex-code-mode-host" =>
  platform === "win32" ? "codex-code-mode-host.exe" : "codex-code-mode-host";

const targetTripleOf = (
  platform: NodeJS.Platform,
  arch: string
): { exe: string; pkg: string; triple: string } | undefined => {
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) {
    return {
      exe: "codex",
      pkg: `@openai/codex-darwin-${arch}`,
      triple: arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin",
    };
  }
  if (platform === "win32" && (arch === "x64" || arch === "arm64")) {
    return {
      exe: "codex.exe",
      pkg: `@openai/codex-win32-${arch}`,
      triple:
        arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc",
    };
  }
  return undefined;
};

const parseVersionPart = (raw: string | undefined): number => {
  const num = Number.parseInt(raw ?? "", BINARY_LIMITS.decimalRadix);
  return Number.isNaN(num) ? 0 : num;
};

const nodeVersionTuple = (name: string): [number, number, number] => {
  const stripped = name.startsWith("v") ? name.slice(1) : name;
  const [rawMajor, rawMinor, rawPatch] = stripped.split(".");
  return [
    parseVersionPart(rawMajor),
    parseVersionPart(rawMinor),
    parseVersionPart(rawPatch),
  ];
};

const compareNodeVersionDesc = (a: string, b: string): number => {
  const [aMaj, aMin, aPat] = nodeVersionTuple(a);
  const [bMaj, bMin, bPat] = nodeVersionTuple(b);
  if (bMaj !== aMaj) {
    return bMaj - aMaj;
  }
  if (bMin !== aMin) {
    return bMin - aMin;
  }
  if (bPat !== aPat) {
    return bPat - aPat;
  }
  return a.localeCompare(b);
};

/** Whether `p` sits inside a project-local `node_modules/.bin` directory. */
const isProjectNodeBin = (p: string): boolean =>
  p.replaceAll("\\", "/").toLowerCase().includes("/node_modules/.bin/");

/** Resolves `@openai/codex` package root to its native vendor binary (nested or hoisted sibling). */
const nativeVendorBinaryFromPackageRoot = async (
  pkgRoot: string,
  platform: NodeJS.Platform,
  arch: string,
  isPresent: (p: string) => Promise<boolean> = isExistingPath
): Promise<string | undefined> => {
  const target = targetTripleOf(platform, arch);
  if (target === undefined) {
    return undefined;
  }
  const [scope = "", pkgName = ""] = target.pkg.split("/");
  const rel = ["vendor", target.triple, "bin", target.exe];
  const nested = join(pkgRoot, "node_modules", scope, pkgName, ...rel);
  if (await isPresent(nested)) {
    return nested;
  }
  const hoisted = join(pkgRoot, "..", pkgName, ...rel);
  return (await isPresent(hoisted)) ? hoisted : undefined;
};

const isWindowsLauncherName = (
  lower: string,
  platform: NodeJS.Platform
): boolean =>
  platform === "win32" &&
  (lower.endsWith("/codex.cmd") ||
    lower.endsWith("/codex.ps1") ||
    lower.endsWith("/codex"));

const unwrapNpmLauncher = async (
  candidate: string,
  platform: NodeJS.Platform,
  arch: string
): Promise<string | undefined> => {
  const norm = candidate.replaceAll("\\", "/");
  const jsIdx = norm.lastIndexOf("/@openai/codex/bin/codex.js");
  if (jsIdx !== -1) {
    const pkgRoot = candidate.slice(0, jsIdx + "/@openai/codex".length);
    return await nativeVendorBinaryFromPackageRoot(pkgRoot, platform, arch);
  }
  if (!isWindowsLauncherName(norm.toLowerCase(), platform)) {
    return undefined;
  }
  const pkgRoot = join(dirname(candidate), "node_modules", "@openai", "codex");
  return await nativeVendorBinaryFromPackageRoot(pkgRoot, platform, arch);
};

const checkFatMacho = (
  buf: Buffer,
  bytesRead: number,
  wantCpu: number,
  arch: string
): FormatCheck => {
  const nfat = buf.readUInt32BE(MACHO.cpuOffset);
  const limit = Math.min(
    nfat,
    Math.floor((bytesRead - MACHO.fatHeaderBytes) / MACHO.fatEntryBytes)
  );
  for (let i = 0; i < limit; i += 1) {
    const off = MACHO.fatHeaderBytes + i * MACHO.fatEntryBytes;
    if (buf.readUInt32BE(off) === wantCpu) {
      return { ok: true };
    }
  }
  return {
    code: "wrong_arch",
    detail: `universal Mach-O lacks ${arch} slice`,
    ok: false,
  };
};

const checkMachoHeader = (
  buf: Buffer,
  bytesRead: number,
  arch: string
): FormatCheck => {
  const wantCpu = arch === "arm64" ? MACHO.cpuArm64 : MACHO.cpuX64;
  const magic = buf.readUInt32BE(0);
  if (magic === MACHO.magicLe || magic === MACHO.magicBe) {
    const cpu =
      magic === MACHO.magicLe
        ? buf.readUInt32LE(MACHO.cpuOffset)
        : buf.readUInt32BE(MACHO.cpuOffset);
    return cpu === wantCpu
      ? { ok: true }
      : {
          code: "wrong_arch",
          detail: `Mach-O cpu 0x${cpu.toString(BINARY_LIMITS.hexRadix)} != expected ${arch}`,
          ok: false,
        };
  }
  if (magic === MACHO.fatMagic) {
    return checkFatMacho(buf, bytesRead, wantCpu, arch);
  }
  return {
    code: "wrong_format",
    detail: `not a Mach-O executable (magic 0x${magic.toString(BINARY_LIMITS.hexRadix)})`,
    ok: false,
  };
};

const isPeSignatureAt = (
  buf: Buffer,
  peOff: number,
  bytesRead: number
): boolean =>
  peOff + PE.headerMinExtra <= bytesRead &&
  buf[peOff] === PE.sigP &&
  buf[peOff + 1] === PE.sigE &&
  buf[peOff + PE.sigZero2] === 0 &&
  buf[peOff + PE.sigZero3] === 0;

const checkPeHeader = (
  buf: Buffer,
  bytesRead: number,
  arch: string
): FormatCheck => {
  if (buf[0] !== PE.mz0 || buf[1] !== PE.mz1) {
    return {
      code: "wrong_format",
      detail: "not a PE executable (missing MZ header)",
      ok: false,
    };
  }
  const peOff = buf.readUInt32LE(PE.offsetAddr);
  if (!isPeSignatureAt(buf, peOff, bytesRead)) {
    return {
      code: "wrong_format",
      detail: "missing or out-of-range PE signature",
      ok: false,
    };
  }
  const machine = buf.readUInt16LE(peOff + PE.machineOffset);
  const wantMachine = arch === "arm64" ? PE.machineArm64 : PE.machineX64;
  return machine === wantMachine
    ? { ok: true }
    : {
        code: "wrong_arch",
        detail: `PE machine 0x${machine.toString(BINARY_LIMITS.hexRadix)} != expected ${arch}`,
        ok: false,
      };
};

const readHeaderBytes = async (
  filePath: string
): Promise<{ buf: Buffer; bytesRead: number } | { detail: string }> => {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(filePath, "r");
    const buf = Buffer.alloc(BINARY_LIMITS.headerReadBytes);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return { buf, bytesRead };
  } catch (error) {
    return { detail: errorMessageOf(error) };
  } finally {
    if (handle !== undefined) {
      await handle.close();
    }
  }
};

/** Checks Mach-O (macOS) or PE (Windows) header magic and target architecture without executing the file. */
const checkNativeBinaryFormat = async (
  filePath: string,
  platform: NodeJS.Platform,
  arch: string
): Promise<FormatCheck> => {
  const header = await readHeaderBytes(filePath);
  if ("detail" in header) {
    return { code: "wrong_format", detail: header.detail, ok: false };
  }
  if (header.bytesRead < BINARY_LIMITS.minHeaderBytes) {
    return {
      code: "wrong_format",
      detail: "file smaller than native executable header",
      ok: false,
    };
  }
  if (platform === "darwin") {
    return checkMachoHeader(header.buf, header.bytesRead, arch);
  }
  if (platform === "win32") {
    return checkPeHeader(header.buf, header.bytesRead, arch);
  }
  return {
    code: "wrong_format",
    detail: `unsupported platform ${platform}`,
    ok: false,
  };
};

const applyNvmDefaultAlias = async (
  home: string,
  entries: string[]
): Promise<string[]> => {
  const aliasFile = join(home, ".nvm", "alias", "default");
  try {
    const alias = (await readFile(aliasFile, "utf8")).trim();
    if (alias === "") {
      return entries;
    }
    const prefix = alias.startsWith("v") ? alias : `v${alias}`;
    const matched = entries.find(
      (e: string): boolean =>
        e === alias || e === prefix || e.startsWith(`${prefix}.`)
    );
    return matched === undefined
      ? entries
      : [matched, ...entries.filter((e: string): boolean => e !== matched)];
  } catch {
    return entries;
  }
};

const nvmCandidates = async (
  home: string,
  platform: NodeJS.Platform,
  arch: string
): Promise<string[]> => {
  const versionsDir = join(home, ".nvm", "versions", "node");
  let entries: string[];
  try {
    entries = (await readdir(versionsDir)).sort(compareNodeVersionDesc);
  } catch {
    return [];
  }
  const ordered = await applyNvmDefaultAlias(home, entries);
  const resolved = await Promise.all(
    ordered.map(async (ver: string): Promise<string | undefined> => {
      const pkgRoot = join(
        versionsDir,
        ver,
        "lib",
        "node_modules",
        "@openai",
        "codex"
      );
      return await nativeVendorBinaryFromPackageRoot(pkgRoot, platform, arch);
    })
  );
  return resolved.filter(
    (p: string | undefined): p is string => p !== undefined
  );
};

const filterExistingOrSymlink = async (paths: string[]): Promise<string[]> => {
  const matched = await Promise.all(
    paths.map(async (p: string): Promise<string | undefined> =>
      p !== "" && (await isExistingOrSymlink(p)) ? p : undefined
    )
  );
  return matched.filter(
    (p: string | undefined): p is string => p !== undefined
  );
};

const partitionPathEntries = (
  existing: string[],
  rejections: CodexDiscoveryRejection[]
): string[] => {
  const found: string[] = [];
  for (const full of existing) {
    if (isProjectNodeBin(full)) {
      rejections.push({
        candidate: full,
        code: "project_bin",
        detail: "rejected project-local node_modules/.bin entry",
      });
    } else {
      found.push(full);
    }
  }
  return found;
};

const collectPathCandidates = async (
  pathEnv: string,
  platform: NodeJS.Platform,
  rejections: CodexDiscoveryRejection[]
): Promise<string[]> => {
  const sep = platform === "win32" ? ";" : ":";
  const names =
    platform === "win32" ? ["codex.exe", "codex.cmd", "codex"] : ["codex"];
  const dirs = pathEnv.split(sep).filter((d: string): boolean => d !== "");
  const allFull = dirs.flatMap((dir: string): string[] =>
    names.map((name: string): string => join(dir, name))
  );
  const existing = await filterExistingOrSymlink(allFull);
  return partitionPathEntries(existing, rejections);
};

const collectDarwinCandidates = async (
  home: string,
  arch: string,
  opts: CodexBinaryOps
): Promise<string[]> => {
  const systemBins = (
    opts.systemDirs ?? ["/opt/homebrew/bin", "/usr/local/bin"]
  ).map((d: string): string => join(d, "codex"));
  const fixed = await filterExistingOrSymlink([
    join(home, ".local", "bin", "codex"),
    ...systemBins,
  ]);
  const nvm = await nvmCandidates(home, "darwin", arch);
  const bunPkg = join(
    home,
    ".bun",
    "install",
    "global",
    "node_modules",
    "@openai",
    "codex"
  );
  const bunNative = await nativeVendorBinaryFromPackageRoot(
    bunPkg,
    "darwin",
    arch
  );
  const appBins = await filterExistingOrSymlink(
    opts.appBinaries ?? [
      "/Applications/Codex.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
    ]
  );
  return [
    ...fixed,
    ...nvm,
    ...(bunNative === undefined ? [] : [bunNative]),
    ...appBins,
  ];
};

const collectWin32Candidates = async (
  home: string,
  arch: string,
  env: Record<string, string | undefined>
): Promise<string[]> => {
  const appData = env.APPDATA ?? join(home, "AppData", "Roaming");
  const localAppData = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
  const pkgRoots = [
    join(appData, "npm", "node_modules", "@openai", "codex"),
    join(home, ".bun", "install", "global", "node_modules", "@openai", "codex"),
  ];
  const natives = (
    await Promise.all(
      pkgRoots.map((pkgRoot: string): Promise<string | undefined> =>
        nativeVendorBinaryFromPackageRoot(pkgRoot, "win32", arch)
      )
    )
  ).filter((p: string | undefined): p is string => p !== undefined);
  const nvmLink =
    env.NVM_SYMLINK !== undefined && env.NVM_SYMLINK !== ""
      ? join(env.NVM_SYMLINK, "codex.cmd")
      : "";
  const fixed = await filterExistingOrSymlink([
    join(localAppData, "Programs", "codex", "codex.exe"),
    nvmLink,
  ]);
  return [...natives, ...fixed];
};

const unwrapResolvedPath = async (
  entry: string,
  resolvedPath: string,
  platform: NodeJS.Platform,
  arch: string
): Promise<{ path?: string; rejection?: CodexDiscoveryRejection }> => {
  const unwrapped = await unwrapNpmLauncher(resolvedPath, platform, arch);
  if (unwrapped !== undefined) {
    try {
      return { path: await realpath(unwrapped) };
    } catch {
      return {
        rejection: {
          candidate: entry,
          code: "wrapper_unresolved",
          detail: `npm launcher target missing: ${unwrapped}`,
        },
      };
    }
  }
  const isScript = SCRIPT_EXTS.some((ext: string): boolean =>
    resolvedPath.endsWith(ext)
  );
  if (isScript) {
    return {
      rejection: {
        candidate: entry,
        code: "wrapper_unresolved",
        detail: `script wrapper without native @openai/codex vendor binary: ${resolvedPath}`,
      },
    };
  }
  return { path: resolvedPath };
};

const isInsideRoot = (filePath: string, root: string): boolean =>
  filePath === root ||
  filePath.startsWith(`${root}/`) ||
  filePath.startsWith(`${root}\\`);

const resolveCandidateEntry = async (
  entry: string,
  platform: NodeJS.Platform,
  arch: string,
  lifeRoot: string
): Promise<{ path?: string; rejection?: CodexDiscoveryRejection }> => {
  let resolvedPath: string;
  try {
    resolvedPath = await realpath(entry);
  } catch {
    return {
      rejection: {
        candidate: entry,
        code: "missing",
        detail: "broken symlink or unreadable path",
      },
    };
  }
  if (isProjectNodeBin(resolvedPath)) {
    return {
      rejection: {
        candidate: resolvedPath,
        code: "project_bin",
        detail: "symlink resolves inside project node_modules/.bin",
      },
    };
  }
  const final = await unwrapResolvedPath(entry, resolvedPath, platform, arch);
  if (final.path === undefined || isInsideRoot(final.path, lifeRoot)) {
    return final.rejection === undefined ? {} : final;
  }
  return final;
};

const collectPlatformCandidates = async (ctx: {
  arch: string;
  env: Record<string, string | undefined>;
  home: string;
  opts: CodexBinaryOps;
  platform: NodeJS.Platform;
}): Promise<string[]> => {
  if (ctx.platform === "darwin") {
    return await collectDarwinCandidates(ctx.home, ctx.arch, ctx.opts);
  }
  if (ctx.platform === "win32") {
    return await collectWin32Candidates(ctx.home, ctx.arch, ctx.env);
  }
  return [];
};

const realLifeRoot = async (): Promise<string> => {
  try {
    return await realpath(LIFE_CODE_DIR);
  } catch {
    return resolve(LIFE_CODE_DIR);
  }
};

const dedupeResolvedEntries = (
  entries: { path?: string; rejection?: CodexDiscoveryRejection }[],
  rejections: CodexDiscoveryRejection[]
): string[] => {
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const out of entries) {
    if (out.rejection !== undefined) {
      rejections.push(out.rejection);
    } else if (out.path !== undefined && !seen.has(out.path)) {
      seen.add(out.path);
      candidates.push(out.path);
    }
  }
  return candidates;
};

/** Discovers candidate Codex executable paths in deterministic priority order without executing anything. */
const discoverCodexCandidates = async (
  opts: CodexBinaryOps = {}
): Promise<{
  candidates: string[];
  rejections: CodexDiscoveryRejection[];
}> => {
  const platform = opts.platform ?? hostPlatform();
  const arch = opts.arch ?? process.arch;
  const env = opts.env ?? cliEnv();
  const home = opts.home ?? HOME;
  const rejections: CodexDiscoveryRejection[] = [];
  const raw = [
    ...(await collectPathCandidates(env.PATH ?? "", platform, rejections)),
    ...(await collectPlatformCandidates({ arch, env, home, opts, platform })),
  ];
  const lifeRoot = await realLifeRoot();
  const entries = await Promise.all(
    raw.map(
      (
        entry: string
      ): Promise<{ path?: string; rejection?: CodexDiscoveryRejection }> =>
        resolveCandidateEntry(entry, platform, arch, lifeRoot)
    )
  );
  return { candidates: dedupeResolvedEntries(entries, rejections), rejections };
};

export type {
  BinaryIdentity,
  CodexBinaryOps,
  CodexDiscoveryRejection,
  CodexRejectionCode,
  CodexResolveResult,
  SignatureVerifyResult,
  StagedCodexBinary,
};
export {
  checkNativeBinaryFormat,
  codexHostName,
  discoverCodexCandidates,
  hostPlatform,
  isProjectNodeBin,
  nativeVendorBinaryFromPackageRoot,
  targetTripleOf,
};
