// Native Codex executable header validation (macOS Mach-O and Windows PE) and platform target metadata.
// Pure filesystem inspection only: never spawns a shell, Node, or Codex itself.
import { open } from "node:fs/promises";

import { isMac, WINDOWS } from "../../../core/platform";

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
    }
  | {
      kind: "missing_cli" | "untrusted_cli" | "cli_error";
      message: string;
      ok: false;
    };

interface SignatureVerifyResult {
  detail?: string;
  ok: boolean;
}

interface CodexBinaryOps {
  arch?: string;
  platform?: NodeJS.Platform;
  /** Optional isolated publisher-trust cache (defaults to process-local cache). */
  publisherCache?: Map<string, StagedCodexBinary>;
  /** Override private staging root (defaults to `<MACHINE_DIR>/codex-verified`). */
  stagingRoot?: string;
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
  headerReadBytes: 4096,
  hexRadix: 16,
  minHeaderBytes: 64,
};

const hostPlatform = (): NodeJS.Platform => {
  if (WINDOWS) {
    return "win32";
  }
  return isMac ? "darwin" : "linux";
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

export type {
  BinaryIdentity,
  CodexBinaryOps,
  CodexDiscoveryRejection,
  CodexRejectionCode,
  CodexResolveResult,
  SignatureVerifyResult,
  StagedCodexBinary,
};
export { checkNativeBinaryFormat, codexHostName, hostPlatform, targetTripleOf };
