// Byte-bound private staging (`0700`/`0500`) and OS publisher signature verification for Codex binaries.
// Verifies signatures strictly on the private staged copy before execution, closing pathname TOCTOU.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  lstat,
  mkdir,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { dirname, join } from "node:path";

import { sha256Of } from "../../core/hash";
import { MACHINE_DIR } from "../../core/platform";
import { exec } from "../../core/proc";
import type {
  BinaryIdentity,
  CodexBinaryOps,
  CodexDiscoveryRejection,
  CodexResolveResult,
  SignatureVerifyResult,
  StagedCodexBinary,
} from "./codex-binary";
import {
  checkNativeBinaryFormat,
  codexHostName,
  discoverCodexCandidates,
  hostPlatform,
} from "./codex-binary";
import {
  verifyDarwinSignature,
  verifyOsPublisherSignature,
} from "./codex-signature";
import {
  checkWindowsStage,
  publishWindowsStage,
  requirePrivateStage,
} from "./codex-windows-stage";

const PRIVATE_DIR_MODE = 0o700;
const READONLY_EXEC_MODE = 0o500;
const WORLD_WRITE_BIT_DIVISOR = 2;
const PARITY_MOD = 2;

const errorMessageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Process-local publisher-trust cache keyed strictly by staged binary sha256 + inode identity. */
const defaultPublisherCache = new Map<string, StagedCodexBinary>();

const isWorldWritable = async (p: string): Promise<boolean> => {
  try {
    const { mode } = await lstat(p);
    return Math.floor(mode / WORLD_WRITE_BIT_DIVISOR) % PARITY_MOD === 1;
  } catch {
    return true;
  }
};

const isPathAccessible = async (p: string): Promise<boolean> => {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
};

const identityOf = async (
  stagedPath: string
): Promise<BinaryIdentity | undefined> => {
  try {
    const st = await lstat(stagedPath);
    if (!st.isFile()) {
      return undefined;
    }
    const sha256 = await sha256Of(stagedPath);
    return {
      ctimeMs: st.ctimeMs,
      dev: st.dev,
      ino: st.ino,
      mtimeMs: st.mtimeMs,
      path: stagedPath,
      sha256,
      size: st.size,
    };
  } catch {
    return undefined;
  }
};

const isIdentityEqual = (a: BinaryIdentity, b: BinaryIdentity): boolean =>
  a.path === b.path &&
  a.sha256 === b.sha256 &&
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs;

const cloneIntoStaging = async (
  sourcePath: string,
  destPath: string,
  platform: NodeJS.Platform
): Promise<void> => {
  if (platform === "darwin") {
    try {
      await copyFile(sourcePath, destPath, constants.COPYFILE_FICLONE);
      return;
    } catch {
      // Cross-device or non-APFS fallback: standard copy.
    }
  }
  await copyFile(sourcePath, destPath);
};

const resolveRegularFile = async (
  sourcePath: string
): Promise<{ realSource?: string; rejection?: CodexDiscoveryRejection }> => {
  try {
    const realSource = await realpath(sourcePath);
    return (await stat(realSource)).isFile()
      ? { realSource }
      : {
          rejection: {
            candidate: sourcePath,
            code: "wrong_format",
            detail: "candidate is not a regular file",
          },
        };
  } catch (error) {
    return {
      rejection: {
        candidate: sourcePath,
        code: "missing",
        detail: errorMessageOf(error),
      },
    };
  }
};

const validateSourceCandidate = async (
  sourcePath: string,
  platform: NodeJS.Platform,
  arch: string
): Promise<{ realSource?: string; rejection?: CodexDiscoveryRejection }> => {
  const file = await resolveRegularFile(sourcePath);
  if (file.realSource === undefined) {
    return file;
  }
  const hasWorldWrite =
    platform !== "win32" &&
    ((await isWorldWritable(file.realSource)) ||
      (await isWorldWritable(dirname(file.realSource))));
  if (hasWorldWrite) {
    return {
      rejection: {
        candidate: file.realSource,
        code: "world_writable",
        detail: "candidate or parent directory is world-writable",
      },
    };
  }
  const format = await checkNativeBinaryFormat(file.realSource, platform, arch);
  return format.ok
    ? { realSource: file.realSource }
    : {
        rejection: {
          candidate: file.realSource,
          code: format.code ?? "wrong_format",
          detail: format.detail ?? "invalid native binary format",
        },
      };
};

const publishStagedFile = async (
  tmpPath: string,
  finalDir: string,
  finalPath: string,
  platform: NodeJS.Platform
): Promise<void> => {
  if (platform === "win32") {
    await publishWindowsStage(tmpPath, finalDir, finalPath);
    return;
  }
  await mkdir(finalDir, { mode: PRIVATE_DIR_MODE, recursive: true });
  if (await isPathAccessible(finalPath)) {
    await chmod(finalPath, PRIVATE_DIR_MODE);
    await rm(finalPath, { force: true });
  }
  await rename(tmpPath, finalPath);
  await chmod(finalPath, READONLY_EXEC_MODE);
};

const reuseCachedStage = async (
  cache: Map<string, StagedCodexBinary>,
  cacheKey: string,
  finalPath: string,
  { realSource, platform }: { realSource: string; platform: NodeJS.Platform }
): Promise<StagedCodexBinary | undefined> => {
  const cached = cache.get(cacheKey);
  if (
    cached === undefined ||
    cached.stagedPath !== finalPath ||
    !(await isPathAccessible(finalPath))
  ) {
    return undefined;
  }
  if (platform === "win32") {
    await checkWindowsStage(dirname(finalPath), finalPath);
  }
  const live = await identityOf(finalPath);
  if (live !== undefined && isIdentityEqual(live, cached.identity)) {
    return { identity: live, sourcePath: realSource, stagedPath: finalPath };
  }
  cache.delete(cacheKey);
  return undefined;
};

type StageOutcome =
  | { binary: StagedCodexBinary; ok: true }
  | { ok: false; rejection: CodexDiscoveryRejection };

const copyPrivateStage = async (ctx: {
  stagingRoot: string;
  tmpDir: string;
  tmpPath: string;
  platform: NodeJS.Platform;
  realSource: string;
}): Promise<void> => {
  await mkdir(ctx.stagingRoot, { mode: PRIVATE_DIR_MODE, recursive: true });
  if (ctx.platform === "win32") {
    await requirePrivateStage(ctx.stagingRoot);
  }
  await mkdir(ctx.tmpDir, { mode: PRIVATE_DIR_MODE });
  await cloneIntoStaging(ctx.realSource, ctx.tmpPath, ctx.platform);
  if (ctx.platform !== "win32") {
    await chmod(ctx.tmpPath, READONLY_EXEC_MODE);
  }
};

const prepareTempStagedCopy = async (ctx: {
  arch: string;
  platform: NodeJS.Platform;
  realSource: string;
  stagingRoot: string;
  tmpDir: string;
  tmpPath: string;
}): Promise<
  | { id: BinaryIdentity; ok: true }
  | { ok: false; rejection: CodexDiscoveryRejection }
> => {
  await copyPrivateStage(ctx);
  const stagedFormat = await checkNativeBinaryFormat(
    ctx.tmpPath,
    ctx.platform,
    ctx.arch
  );
  if (!stagedFormat.ok) {
    return {
      ok: false,
      rejection: {
        candidate: ctx.realSource,
        code: stagedFormat.code ?? "wrong_format",
        detail: stagedFormat.detail ?? "staged binary format mismatch",
      },
    };
  }
  const stagedId = await identityOf(ctx.tmpPath);
  return stagedId === undefined
    ? {
        ok: false,
        rejection: {
          candidate: ctx.realSource,
          code: "stage_failed",
          detail: "could not read staged binary identity",
        },
      }
    : { id: stagedId, ok: true };
};

const finalizePublishedStage = async (params: {
  cache: Map<string, StagedCodexBinary>;
  cacheKey: string;
  finalDir: string;
  finalPath: string;
  platform: NodeJS.Platform;
  realSource: string;
  stagedSha: string;
  tmpPath: string;
}): Promise<StageOutcome> => {
  await publishStagedFile(
    params.tmpPath,
    params.finalDir,
    params.finalPath,
    params.platform
  );
  const finalId = await identityOf(params.finalPath);
  if (finalId === undefined || finalId.sha256 !== params.stagedSha) {
    return {
      ok: false,
      rejection: {
        candidate: params.realSource,
        code: "stage_failed",
        detail: "staged binary digest changed after publish",
      },
    };
  }
  const verified: StagedCodexBinary = {
    identity: finalId,
    sourcePath: params.realSource,
    stagedPath: params.finalPath,
  };
  params.cache.set(params.cacheKey, verified);
  return { binary: verified, ok: true };
};

const verifyAndPublishTempCopy = async (params: {
  cache: Map<string, StagedCodexBinary>;
  exeName: string;
  platform: NodeJS.Platform;
  realSource: string;
  stagedId: BinaryIdentity;
  stagingRoot: string;
  tmpPath: string;
  verify: (
    stagedPath: string,
    platform: NodeJS.Platform
  ) => Promise<SignatureVerifyResult>;
}): Promise<StageOutcome> => {
  const finalDir = join(params.stagingRoot, params.stagedId.sha256);
  const finalPath = join(finalDir, params.exeName);
  const cacheKey = `${params.stagingRoot}:${params.stagedId.sha256}`;
  const reused = await reuseCachedStage(
    params.cache,
    cacheKey,
    finalPath,
    params
  );
  if (reused !== undefined) {
    return { binary: reused, ok: true };
  }
  const sig = await params.verify(params.tmpPath, params.platform);
  if (!sig.ok) {
    return {
      ok: false,
      rejection: {
        candidate: params.realSource,
        code: "untrusted_signature",
        detail: sig.detail ?? "publisher signature check failed",
      },
    };
  }
  return await finalizePublishedStage({
    cache: params.cache,
    cacheKey,
    finalDir,
    finalPath,
    platform: params.platform,
    realSource: params.realSource,
    stagedSha: params.stagedId.sha256,
    tmpPath: params.tmpPath,
  });
};

const runTempStage = async (ctx: {
  arch: string;
  cache: Map<string, StagedCodexBinary>;
  platform: NodeJS.Platform;
  realSource: string;
  stagingRoot: string;
  verify: (
    stagedPath: string,
    platform: NodeJS.Platform
  ) => Promise<SignatureVerifyResult>;
}): Promise<StageOutcome> => {
  const exeName = ctx.platform === "win32" ? "codex.exe" : "codex";
  const tmpDir = join(ctx.stagingRoot, `.tmp-${process.pid}-${randomUUID()}`);
  const tmpPath = join(tmpDir, exeName);
  try {
    const prepared = await prepareTempStagedCopy({
      arch: ctx.arch,
      platform: ctx.platform,
      realSource: ctx.realSource,
      stagingRoot: ctx.stagingRoot,
      tmpDir,
      tmpPath,
    });
    return prepared.ok
      ? await verifyAndPublishTempCopy({
          cache: ctx.cache,
          exeName,
          platform: ctx.platform,
          realSource: ctx.realSource,
          stagedId: prepared.id,
          stagingRoot: ctx.stagingRoot,
          tmpPath,
          verify: ctx.verify,
        })
      : prepared;
  } catch (error) {
    return {
      ok: false,
      rejection: {
        candidate: ctx.realSource,
        code: "stage_failed",
        detail: errorMessageOf(error),
      },
    };
  } finally {
    await rm(tmpDir, { force: true, recursive: true }).catch((): void => {
      // Best-effort temp dir cleanup (e.g. ENOTDIR if stagingRoot itself is unwritable).
    });
  }
};

/**
 * Stages `sourcePath` into a private `0700` owner-only directory (`0500` executable), verifies format/arch
 * and OS publisher signature ON THE STAGED FILE, and returns a byte-bound `StagedCodexBinary`.
 * Replacing `sourcePath` after this returns cannot alter the staged executable bytes.
 */
const stageAndVerifyCodexBinary = async (
  sourcePath: string,
  opts: CodexBinaryOps = {}
): Promise<StageOutcome> => {
  const platform = opts.platform ?? hostPlatform();
  const arch = opts.arch ?? process.arch;
  const stagingRoot = opts.stagingRoot ?? join(MACHINE_DIR, "codex-verified");
  const verify = opts.verifySignature ?? verifyOsPublisherSignature;
  const validated = await validateSourceCandidate(sourcePath, platform, arch);
  if (validated.realSource === undefined) {
    return {
      ok: false,
      rejection: validated.rejection ?? {
        candidate: sourcePath,
        code: "missing",
        detail: "unreadable candidate",
      },
    };
  }
  return await runTempStage({
    arch,
    cache: opts.publisherCache ?? defaultPublisherCache,
    platform,
    realSource: validated.realSource,
    stagingRoot,
    verify,
  });
};

const findFirstTrusted = async (
  candidates: string[],
  index: number,
  opts: CodexBinaryOps,
  rejections: CodexDiscoveryRejection[]
): Promise<StagedCodexBinary | undefined> => {
  const candidate = candidates[index];
  if (candidate === undefined) {
    return undefined;
  }
  const res = await stageAndVerifyCodexBinary(candidate, opts);
  if (res.ok) {
    return res.binary;
  }
  rejections.push(res.rejection);
  return await findFirstTrusted(candidates, index + 1, opts, rejections);
};

const resolveFailureOf = (
  rejections: CodexDiscoveryRejection[]
): Extract<CodexResolveResult, { ok: false }> => {
  const stageFailure = rejections.find(
    (r: CodexDiscoveryRejection): boolean => r.code === "stage_failed"
  );
  if (stageFailure !== undefined) {
    return {
      kind: "cli_error",
      message: `Found a Codex binary, but staging it into Life's private directory failed: ${stageFailure.detail}. Check folder permissions or disk space and retry.`,
      ok: false,
      rejections,
    };
  }
  const hasUntrusted = rejections.some(
    (r: CodexDiscoveryRejection): boolean =>
      r.code === "untrusted_signature" ||
      r.code === "world_writable" ||
      r.code === "wrong_arch" ||
      r.code === "wrong_format" ||
      r.code === "wrapper_unresolved"
  );
  return {
    kind: hasUntrusted ? "untrusted_cli" : "missing_cli",
    message: hasUntrusted
      ? "Found a Codex binary, but it failed OpenAI signature or native executable verification. Reinstall or update @openai/codex from OpenAI."
      : "Codex CLI is not installed. Install @openai/codex (`npm install -g @openai/codex`) and retry.",
    ok: false,
    rejections,
  };
};

/**
 * Discovers local native Codex installations in priority order and returns the first
 * publisher-verified, privately staged executable. Never runs an unverified binary.
 */
const resolveTrustedCodexBinary = async (
  opts: CodexBinaryOps = {}
): Promise<CodexResolveResult> => {
  const { candidates, rejections } = await discoverCodexCandidates(opts);
  const binary = await findFirstTrusted(candidates, 0, opts, rejections);
  if (binary !== undefined) {
    return { binary, ok: true, rejections };
  }
  return resolveFailureOf(rejections);
};

// Active copies already live in the private staging tree. Never replace one to verify it.
const readPublishedCodex = async (
  root: string,
  digest: string,
  hostDigest: string | undefined
): Promise<StagedCodexBinary> => {
  if (hostDigest === undefined) {
    throw new Error("Missing Codex host digest.");
  }
  const dir = join(root, digest);
  const host = join(dir, codexHostName(hostPlatform()));
  await Promise.all([
    checkPublishedFile(root, dir, host, hostDigest, true),
    checkHostFormat(host),
  ]);

  const path = join(dir, hostPlatform() === "win32" ? "codex.exe" : "codex");
  return await checkPublishedFile(root, dir, path, digest, false);
};

const checkHostFormat = async (path: string): Promise<void> => {
  if (!(await checkNativeBinaryFormat(path, hostPlatform(), process.arch)).ok) {
    throw new Error("Unexpected Codex host format.");
  }
};

const checkPublishedFile = async (
  root: string,
  dir: string,
  path: string,
  digest: string,
  isHost: boolean
): Promise<StagedCodexBinary> => {
  await checkPublishedPath(root, dir, path);
  const identity = await identityOf(path);
  if (
    identity?.sha256 !== digest ||
    !(
      await (isHost && hostPlatform() === "darwin"
        ? verifyDarwinSignature(path, exec, true)
        : verifyOsPublisherSignature(path))
    ).ok
  ) {
    throw new Error("Codex verification failed.");
  }
  const after = await lstat(path);
  if (
    after.ino !== identity.ino ||
    after.dev !== identity.dev ||
    after.ctimeMs !== identity.ctimeMs
  ) {
    throw new Error("Codex changed while verifying.");
  }
  return { identity, sourcePath: path, stagedPath: path };
};

const MODE_RANGE = 0o1000;
const checkPrivateFolder = async (path: string): Promise<void> => {
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    info.mode % MODE_RANGE !== PRIVATE_DIR_MODE
  ) {
    throw new Error("Codex folder is not private.");
  }
};
const checkPrivateExecutable = async (path: string): Promise<void> => {
  const info = await lstat(path);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.uid !== process.getuid?.() ||
    info.mode % MODE_RANGE !== READONLY_EXEC_MODE
  ) {
    throw new Error("Unsafe Codex executable.");
  }
};
const checkPublishedPath = async (
  root: string,
  dir: string,
  path: string
): Promise<void> => {
  if (hostPlatform() === "win32") {
    await checkWindowsStage(dir, path);
  } else {
    await Promise.all([
      checkPrivateFolder(root),
      checkPrivateFolder(dir),
      checkPrivateExecutable(path),
    ]);
  }
};

export {
  readPublishedCodex,
  resolveTrustedCodexBinary,
  stageAndVerifyCodexBinary,
};
