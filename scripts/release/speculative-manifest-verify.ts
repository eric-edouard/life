// Speculative release manifest types, parsing, hashing, identity, and artifact verification.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";

import { sha256Hex } from "../../apps/server/src/core/hash";
import { expectedPlatformArtifactFiles, isMacDelta } from "./release-assets";

export const RELEASE_WORKFLOW_PATH = ".github/workflows/release.yml";
export const SHA256_RE = /^[0-9a-f]{64}$/u;
export const COMMIT_RE = /^[0-9a-f]{40}$/u;
export const NUMERIC_VERSION_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0$/u;
export const GH_TIMEOUT_MS = 60_000;
export const DOWNLOAD_TIMEOUT_MS = 300_000;
export const DEFAULT_TOTAL_BUDGET_MS = 20 * 60_000;
export const DEFAULT_JOIN_WAIT_MS = 15 * 60_000;
export const DEFAULT_JOIN_POLL_MS = 30_000;

export interface SpeculativeAsset {
  artifact: string;
  bytes: number;
  name: string;
  sha256: string;
}

export interface SpeculativeManifest {
  assets: SpeculativeAsset[];
  commit: string;
  intendedVersion: string;
  notesSha256: string;
  platforms: {
    android: boolean;
    mac: boolean;
    windows: boolean;
  };
  previousTag: string;
  ref: string;
  runAttempt: number;
  runId: number;
  workflowPath: string;
}

export interface SpeculativeRunInfo {
  conclusion: string | null;
  event: string;
  headBranch: string;
  headSha: string;
  id: number;
  path: string;
  runAttempt: number;
  status: string;
}

export type PlatformSource = "fresh" | "reused" | "skipped";

export interface ResolveResult {
  androidReuseRunId: string;
  androidSource: PlatformSource;
  macSource: PlatformSource;
  reasons: string[];
  reuseManifestSha256: string;
  reuseRcTag: string;
  reuseRunAttempt: string;
  reuseRunId: string;
  windowsSource: PlatformSource;
}

export interface ResolveExpected {
  android: boolean;
  commit: string;
  mac: boolean;
  notesSha256: string;
  previousTag: string;
  repo: string;
  version: string;
  windows: boolean;
}

export interface ResolveIo {
  downloadArtifact: (
    runId: number,
    artifact: string,
    dir: string,
    timeoutMs?: number
  ) => boolean;
  listSpeculativeRuns: (timeoutMs?: number) => SpeculativeRunInfo[];
  log: (line: string) => void;
  now: () => number;
  readRun: (
    runId: number,
    timeoutMs?: number
  ) => SpeculativeRunInfo | undefined;
  sleep: (ms: number) => Promise<void>;
  verifyAttestation: (args: {
    file: string;
    repo: string;
    sourceDigest: string;
    sourceRef: string;
    timeoutMs?: number;
  }) => boolean;
}

export interface ResolveLimits {
  pollMs: number;
  totalBudgetMs?: number;
  waitMs: number;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const sha256File = (path: string): { bytes: number; sha256: string } => {
  const buf = readFileSync(path);
  return {
    bytes: buf.byteLength,
    sha256: sha256Hex(buf),
  };
};

export const walkFiles = (rootDir: string, prefix = ""): string[] => {
  if (!existsSync(rootDir)) {
    return [];
  }
  const entries = readdirSync(rootDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  const out: string[] = [];
  for (const entry of entries) {
    const rel = prefix === "" ? entry.name : posix.join(prefix, entry.name);
    const abs = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(abs, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
};

export const collectArtifactAssets = (
  artifact: string,
  dir: string
): SpeculativeAsset[] =>
  walkFiles(dir).map((rel) => {
    const abs = join(dir, ...rel.split("/"));
    const { bytes, sha256 } = sha256File(abs);
    return { artifact, bytes, name: rel, sha256 };
  });

export const isValidAssetEntry = (
  value: unknown
): value is SpeculativeAsset => {
  if (!isRecord(value)) return false;
  return (
    typeof value.artifact === "string" &&
    value.artifact.length > 0 &&
    typeof value.name === "string" &&
    value.name.length > 0 &&
    !value.name.includes("..") &&
    !value.name.startsWith("/") &&
    typeof value.sha256 === "string" &&
    SHA256_RE.test(value.sha256) &&
    typeof value.bytes === "number" &&
    Number.isInteger(value.bytes) &&
    value.bytes > 0
  );
};

export const parseSpeculativeManifest = (
  raw: string
): SpeculativeManifest | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const platforms = parsed.platforms;
  if (
    typeof parsed.workflowPath !== "string" ||
    typeof parsed.runId !== "number" ||
    !Number.isInteger(parsed.runId) ||
    parsed.runId <= 0 ||
    typeof parsed.runAttempt !== "number" ||
    !Number.isInteger(parsed.runAttempt) ||
    parsed.runAttempt <= 0 ||
    typeof parsed.ref !== "string" ||
    typeof parsed.commit !== "string" ||
    !COMMIT_RE.test(parsed.commit) ||
    typeof parsed.intendedVersion !== "string" ||
    !NUMERIC_VERSION_RE.test(parsed.intendedVersion) ||
    typeof parsed.previousTag !== "string" ||
    typeof parsed.notesSha256 !== "string" ||
    !SHA256_RE.test(parsed.notesSha256) ||
    !isRecord(platforms) ||
    typeof platforms.mac !== "boolean" ||
    typeof platforms.windows !== "boolean" ||
    typeof platforms.android !== "boolean" ||
    !Array.isArray(parsed.assets) ||
    !parsed.assets.every(isValidAssetEntry)
  ) {
    return null;
  }
  const seenAssets = new Set<string>();
  for (const asset of parsed.assets) {
    const key = `${asset.artifact}\0${asset.name}`;
    if (seenAssets.has(key)) {
      return null;
    }
    seenAssets.add(key);
  }
  return {
    assets: parsed.assets,
    commit: parsed.commit,
    intendedVersion: parsed.intendedVersion,
    notesSha256: parsed.notesSha256,
    platforms: {
      android: platforms.android,
      mac: platforms.mac,
      windows: platforms.windows,
    },
    previousTag: parsed.previousTag,
    ref: parsed.ref,
    runAttempt: parsed.runAttempt,
    runId: parsed.runId,
    workflowPath: parsed.workflowPath,
  };
};

export const androidArtifactName = (version: string): string =>
  `Life-android-${version}`;

export const artifactNameForPlatform = (
  platform: "android" | "mac" | "windows",
  version: string
): string => {
  if (platform === "mac") return "mac-release";
  if (platform === "windows") return "windows-release";
  return androidArtifactName(version);
};

export const checkRequiredPlatformAssets = (
  manifest: SpeculativeManifest,
  platform: "android" | "mac" | "windows"
): string | null => {
  const artifact = artifactNameForPlatform(platform, manifest.intendedVersion);
  const expected = expectedPlatformArtifactFiles(
    platform,
    manifest.intendedVersion
  );
  const actual = manifest.assets
    .filter((a) => a.artifact === artifact)
    .map((a) => a.name);
  const actualSet = new Set(actual);
  if (actualSet.size !== actual.length) {
    return `${artifact} contains duplicate asset entries`;
  }
  const missing = expected.filter((name) => !actualSet.has(name));
  if (missing.length > 0) {
    return `${artifact} missing expected assets: ${missing.join(", ")}`;
  }
  const expectedSet = new Set(expected);
  const unexpected = actual.filter(
    (name) =>
      !(
        expectedSet.has(name) ||
        (platform === "mac" && isMacDelta(name, manifest.intendedVersion))
      )
  );
  if (unexpected.length > 0) {
    return `${artifact} contains unexpected unlisted assets: ${unexpected.join(", ")}`;
  }
  return null;
};

export const buildSpeculativeManifest = (args: {
  android: boolean;
  androidDir?: string;
  commit: string;
  intendedVersion: string;
  mac: boolean;
  macDir?: string;
  notesSha256: string;
  previousTag: string;
  ref: string;
  runAttempt: number;
  runId: number;
  windows: boolean;
  windowsDir?: string;
}): SpeculativeManifest => {
  const assets: SpeculativeAsset[] = [];
  if (args.mac && args.macDir !== undefined) {
    assets.push(...collectArtifactAssets("mac-release", args.macDir));
  }
  if (args.windows && args.windowsDir !== undefined) {
    assets.push(...collectArtifactAssets("windows-release", args.windowsDir));
  }
  if (args.android && args.androidDir !== undefined) {
    assets.push(
      ...collectArtifactAssets(
        androidArtifactName(args.intendedVersion),
        args.androidDir
      )
    );
  }
  const manifest: SpeculativeManifest = {
    assets,
    commit: args.commit,
    intendedVersion: args.intendedVersion,
    notesSha256: args.notesSha256,
    platforms: {
      android: args.android,
      mac: args.mac,
      windows: args.windows,
    },
    previousTag: args.previousTag,
    ref: args.ref,
    runAttempt: args.runAttempt,
    runId: args.runId,
    workflowPath: RELEASE_WORKFLOW_PATH,
  };
  for (const platform of ["mac", "windows", "android"] as const) {
    if (manifest.platforms[platform]) {
      const err = checkRequiredPlatformAssets(manifest, platform);
      if (err !== null) {
        throw new Error(err);
      }
    }
  }
  return manifest;
};

export const isMatchingRcBranch = (
  branch: string,
  version: string,
  commit: string
): boolean => {
  const escapedVersion = version.replaceAll(".", "\\.");
  const short8 = commit.slice(0, 8);
  return new RegExp(
    `^v${escapedVersion}-rc\\.${short8}(?:-[1-9]\\d*)?$`,
    "u"
  ).test(branch);
};

export const selectMatchingRun = (
  runs: SpeculativeRunInfo[],
  version: string,
  commit: string
): SpeculativeRunInfo | undefined =>
  runs
    .filter(
      (run) =>
        run.event === "push" &&
        run.path === RELEASE_WORKFLOW_PATH &&
        run.headSha === commit &&
        isMatchingRcBranch(run.headBranch, version, commit)
    )
    .toSorted((a, b) => b.id - a.id)[0];

export const isActiveRunStatus = (status: string): boolean =>
  status === "queued" ||
  status === "in_progress" ||
  status === "waiting" ||
  status === "pending" ||
  status === "requested";

export const verifyManifestIdentity = (
  manifest: SpeculativeManifest,
  expected: {
    commit: string;
    notesSha256: string;
    previousTag: string;
    ref: string;
    runAttempt?: number;
    runId: number;
    version: string;
  }
): string | null => {
  if (manifest.workflowPath !== RELEASE_WORKFLOW_PATH) {
    return `manifest workflowPath mismatch: ${manifest.workflowPath}`;
  }
  if (manifest.runId !== expected.runId) {
    return `manifest runId mismatch: ${manifest.runId} !== ${expected.runId}`;
  }
  if (
    expected.runAttempt !== undefined &&
    manifest.runAttempt !== expected.runAttempt
  ) {
    return `manifest runAttempt mismatch: ${manifest.runAttempt} !== ${expected.runAttempt}`;
  }
  if (manifest.ref !== expected.ref) {
    return `manifest ref mismatch: ${manifest.ref} !== ${expected.ref}`;
  }
  if (manifest.commit !== expected.commit) {
    return `manifest commit mismatch: ${manifest.commit} !== ${expected.commit}`;
  }
  if (manifest.intendedVersion !== expected.version) {
    return `manifest intendedVersion mismatch: ${manifest.intendedVersion} !== ${expected.version}`;
  }
  if (manifest.previousTag !== expected.previousTag) {
    return `manifest previousTag mismatch: ${manifest.previousTag} !== ${expected.previousTag}`;
  }
  if (manifest.notesSha256 !== expected.notesSha256) {
    return "manifest notesSha256 mismatch";
  }
  return null;
};

export const verifyDownloadedArtifactFiles = (args: {
  artifact: string;
  dir: string;
  manifest: SpeculativeManifest;
  remainingMs?: () => number;
  repo: string;
  verifyAttestation: ResolveIo["verifyAttestation"];
}): string | null => {
  const expectedAssets = args.manifest.assets.filter(
    (a) => a.artifact === args.artifact
  );
  if (expectedAssets.length === 0) {
    return `manifest lists no assets for ${args.artifact}`;
  }
  const expectedNames = new Set(expectedAssets.map((a) => a.name));
  if (expectedNames.size !== expectedAssets.length) {
    return `manifest lists duplicate assets for ${args.artifact}`;
  }
  const actualFiles = walkFiles(args.dir);
  const extraFiles = actualFiles.filter((rel) => !expectedNames.has(rel));
  if (extraFiles.length > 0) {
    return `unexpected unlisted files in ${args.artifact}: ${extraFiles.join(", ")}`;
  }
  for (const asset of expectedAssets) {
    const file = join(args.dir, ...asset.name.split("/"));
    if (!existsSync(file) || !statSync(file).isFile()) {
      return `missing downloaded asset ${args.artifact}/${asset.name}`;
    }
    const { bytes, sha256 } = sha256File(file);
    if (bytes !== asset.bytes || sha256 !== asset.sha256) {
      return `digest mismatch for ${args.artifact}/${asset.name}`;
    }
    const timeoutMs =
      args.remainingMs !== undefined
        ? Math.min(GH_TIMEOUT_MS, args.remainingMs())
        : undefined;
    if (timeoutMs !== undefined && timeoutMs <= 0) {
      return "speculative reuse budget exhausted";
    }
    const attested = args.verifyAttestation({
      file,
      repo: args.repo,
      sourceDigest: args.manifest.commit,
      sourceRef: args.manifest.ref,
      timeoutMs,
    });
    if (!attested) {
      return `producer attestation failed for ${args.artifact}/${asset.name}`;
    }
  }
  return null;
};

export const freshFallback = (
  expected: Pick<ResolveExpected, "android" | "mac" | "windows">,
  reasons: string[]
): ResolveResult => ({
  androidReuseRunId: "",
  androidSource: expected.android ? "fresh" : "skipped",
  macSource: expected.mac ? "fresh" : "skipped",
  reasons,
  reuseManifestSha256: "",
  reuseRcTag: "",
  reuseRunAttempt: "",
  reuseRunId: "",
  windowsSource: expected.windows ? "fresh" : "skipped",
});

export const waitForRunCompletion = async (
  io: ResolveIo,
  initial: SpeculativeRunInfo,
  limits: ResolveLimits,
  overallDeadline: number
): Promise<{ reason?: string; run: SpeculativeRunInfo }> => {
  let current = initial;
  const deadline = Math.min(io.now() + limits.waitMs, overallDeadline);
  while (isActiveRunStatus(current.status)) {
    const left = deadline - io.now();
    if (left <= 0) {
      return {
        reason: `speculative run ${current.id} still ${current.status} after bounded wait`,
        run: current,
      };
    }
    io.log(
      `Waiting for speculative run ${current.id} (${current.headBranch}, ${current.status})...`
    );
    await io.sleep(Math.min(limits.pollMs, left));
    const readBudget = overallDeadline - io.now();
    if (readBudget <= 0) {
      return {
        reason: "speculative reuse budget exhausted",
        run: current,
      };
    }
    const refreshed = io.readRun(
      current.id,
      Math.min(GH_TIMEOUT_MS, readBudget)
    );
    if (refreshed !== undefined) {
      current = refreshed;
    }
  }
  return { run: current };
};

export const verifyPlatformArtifacts = (args: {
  artifact: string;
  dir: string;
  io: ResolveIo;
  manifest: SpeculativeManifest;
  platform: "android" | "mac" | "windows";
  remainingMs: () => number;
  repo: string;
  runId: number;
}): string | null => {
  const shapeErr = checkRequiredPlatformAssets(args.manifest, args.platform);
  if (shapeErr !== null) {
    return shapeErr;
  }
  const dlBudget = Math.min(DOWNLOAD_TIMEOUT_MS, args.remainingMs());
  if (dlBudget <= 0) {
    return "speculative reuse budget exhausted";
  }
  if (
    !args.io.downloadArtifact(args.runId, args.artifact, args.dir, dlBudget)
  ) {
    return `failed to download ${args.artifact} from run ${args.runId}`;
  }
  if (args.remainingMs() <= 0) {
    return "speculative reuse budget exhausted";
  }
  return verifyDownloadedArtifactFiles({
    artifact: args.artifact,
    dir: args.dir,
    manifest: args.manifest,
    remainingMs: args.remainingMs,
    repo: args.repo,
    verifyAttestation: args.io.verifyAttestation,
  });
};
