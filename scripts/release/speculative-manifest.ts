// Speculative release manifest builder, bounded join resolver, and cryptographic attestation + digest verifier.
// Zero external dependencies so `publish` and `android-publish` can run it without `bun install`.
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, posix } from "node:path";

import {
  execSyncResult,
  parseScriptArgs,
  withScratchDir,
} from "../shared/script-cli";

const RELEASE_WORKFLOW_PATH = ".github/workflows/release.yml";
const SHA256_RE = /^[0-9a-f]{64}$/u;
const COMMIT_RE = /^[0-9a-f]{40}$/u;
const NUMERIC_VERSION_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0$/u;
const GH_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 300_000;
const DEFAULT_JOIN_WAIT_MS = 15 * 60_000;
const DEFAULT_JOIN_POLL_MS = 30_000;

interface SpeculativeAsset {
  artifact: string;
  bytes: number;
  name: string;
  sha256: string;
}

interface SpeculativeManifest {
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

interface SpeculativeRunInfo {
  conclusion: string | null;
  event: string;
  headBranch: string;
  headSha: string;
  id: number;
  path: string;
  runAttempt: number;
  status: string;
}

type PlatformSource = "fresh" | "reused" | "skipped";

interface ResolveResult {
  androidReuseRunId: string;
  androidSource: PlatformSource;
  macSource: PlatformSource;
  reasons: string[];
  reuseRcTag: string;
  reuseRunId: string;
  windowsSource: PlatformSource;
}

interface ResolveExpected {
  android: boolean;
  commit: string;
  mac: boolean;
  notesSha256: string;
  previousTag: string;
  repo: string;
  version: string;
  windows: boolean;
}

interface ResolveIo {
  downloadArtifact: (runId: number, artifact: string, dir: string) => boolean;
  listSpeculativeRuns: () => SpeculativeRunInfo[];
  log: (line: string) => void;
  now: () => number;
  readRun: (runId: number) => SpeculativeRunInfo | undefined;
  sleep: (ms: number) => Promise<void>;
  verifyAttestation: (args: {
    file: string;
    repo: string;
    sourceDigest: string;
    sourceRef: string;
  }) => boolean;
}

interface ResolveLimits {
  pollMs: number;
  waitMs: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sha256File = (path: string): { bytes: number; sha256: string } => {
  const buf = readFileSync(path);
  return {
    bytes: buf.byteLength,
    sha256: new Bun.CryptoHasher("sha256").update(buf).digest("hex"),
  };
};

const walkFiles = (rootDir: string, prefix = ""): string[] => {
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

const collectArtifactAssets = (
  artifact: string,
  dir: string
): SpeculativeAsset[] =>
  walkFiles(dir).map((rel) => {
    const abs = join(dir, ...rel.split("/"));
    const { bytes, sha256 } = sha256File(abs);
    return { artifact, bytes, name: rel, sha256 };
  });

const isValidAssetEntry = (value: unknown): value is SpeculativeAsset => {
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

const parseSpeculativeManifest = (raw: string): SpeculativeManifest | null => {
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

const androidArtifactName = (version: string): string =>
  `Life-android-${version}`;

const checkRequiredPlatformAssets = (
  manifest: SpeculativeManifest,
  platform: "android" | "mac" | "windows"
): string | null => {
  if (platform === "mac") {
    const names = new Set(
      manifest.assets
        .filter((a) => a.artifact === "mac-release")
        .map((a) => a.name)
    );
    const needed = [
      `Life-${manifest.intendedVersion}.zip`,
      `Life-${manifest.intendedVersion}.dmg`,
      "updates/appcast.xml",
    ];
    const missing = needed.filter((name) => !names.has(name));
    return missing.length === 0
      ? null
      : `mac-release missing expected assets: ${missing.join(", ")}`;
  }
  if (platform === "windows") {
    const names = manifest.assets
      .filter((a) => a.artifact === "windows-release")
      .map((a) => a.name);
    const hasFeed = names.includes("releases.win.json");
    const hasSetup = names.some((n) => n.endsWith("Setup.exe"));
    const hasFull = names.some((n) => n.endsWith("-full.nupkg"));
    if (!(hasFeed && hasSetup && hasFull)) {
      return "windows-release missing required installer, full package, or feed";
    }
    return null;
  }
  const artifact = androidArtifactName(manifest.intendedVersion);
  const hasApk = manifest.assets.some(
    (a) => a.artifact === artifact && a.name === "Life.apk"
  );
  return hasApk ? null : `${artifact} missing Life.apk`;
};

const buildSpeculativeManifest = (args: {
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

const isMatchingRcBranch = (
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

const selectMatchingRun = (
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

const isActiveRunStatus = (status: string): boolean =>
  status === "queued" ||
  status === "in_progress" ||
  status === "waiting" ||
  status === "pending" ||
  status === "requested";

const verifyManifestIdentity = (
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

const verifyDownloadedArtifactFiles = (args: {
  artifact: string;
  dir: string;
  manifest: SpeculativeManifest;
  repo: string;
  verifyAttestation: ResolveIo["verifyAttestation"];
}): string | null => {
  const expectedAssets = args.manifest.assets.filter(
    (a) => a.artifact === args.artifact
  );
  if (expectedAssets.length === 0) {
    return `manifest lists no assets for ${args.artifact}`;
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
    const attested = args.verifyAttestation({
      file,
      repo: args.repo,
      sourceDigest: args.manifest.commit,
      sourceRef: args.manifest.ref,
    });
    if (!attested) {
      return `producer attestation failed for ${args.artifact}/${asset.name}`;
    }
  }
  return null;
};

const freshFallback = (
  expected: Pick<ResolveExpected, "android" | "mac" | "windows">,
  reasons: string[]
): ResolveResult => ({
  androidReuseRunId: "",
  androidSource: expected.android ? "fresh" : "skipped",
  macSource: expected.mac ? "fresh" : "skipped",
  reasons,
  reuseRcTag: "",
  reuseRunId: "",
  windowsSource: expected.windows ? "fresh" : "skipped",
});

const waitForRunCompletion = async (
  io: ResolveIo,
  initial: SpeculativeRunInfo,
  limits: ResolveLimits
): Promise<{ reason?: string; run: SpeculativeRunInfo }> => {
  let current = initial;
  const deadline = io.now() + limits.waitMs;
  while (isActiveRunStatus(current.status)) {
    if (io.now() >= deadline) {
      return {
        reason: `speculative run ${current.id} still ${current.status} after bounded wait`,
        run: current,
      };
    }
    io.log(
      `Waiting for speculative run ${current.id} (${current.headBranch}, ${current.status})...`
    );
    await io.sleep(limits.pollMs);
    const refreshed = io.readRun(current.id);
    if (refreshed !== undefined) {
      current = refreshed;
    }
  }
  return { run: current };
};

const verifyPlatformArtifacts = (args: {
  artifact: string;
  dir: string;
  io: ResolveIo;
  manifest: SpeculativeManifest;
  platform: "android" | "mac" | "windows";
  repo: string;
  runId: number;
}): string | null => {
  const shapeErr = checkRequiredPlatformAssets(args.manifest, args.platform);
  if (shapeErr !== null) {
    return shapeErr;
  }
  if (!args.io.downloadArtifact(args.runId, args.artifact, args.dir)) {
    return `failed to download ${args.artifact} from run ${args.runId}`;
  }
  return verifyDownloadedArtifactFiles({
    artifact: args.artifact,
    dir: args.dir,
    manifest: args.manifest,
    repo: args.repo,
    verifyAttestation: args.io.verifyAttestation,
  });
};

const resolveSpeculativeReuse = async (
  io: ResolveIo,
  expected: ResolveExpected,
  limits: ResolveLimits = {
    pollMs: DEFAULT_JOIN_POLL_MS,
    waitMs: DEFAULT_JOIN_WAIT_MS,
  }
): Promise<ResolveResult> => {
  const candidate = selectMatchingRun(
    io.listSpeculativeRuns(),
    expected.version,
    expected.commit
  );
  if (candidate === undefined) {
    return freshFallback(expected, ["no matching speculative run"]);
  }
  const waited = await waitForRunCompletion(io, candidate, limits);
  if (waited.reason !== undefined) {
    return freshFallback(expected, [waited.reason]);
  }
  const run = waited.run;
  if (run.status !== "completed" || run.conclusion !== "success") {
    return freshFallback(expected, [
      `speculative run ${run.id} concluded ${run.conclusion ?? run.status}`,
    ]);
  }

  return await withScratchDir("life-speculative-verify-", (dir) => {
    const manifestDir = join(dir, "manifest");
    if (!io.downloadArtifact(run.id, "speculative-manifest", manifestDir)) {
      return Promise.resolve(
        freshFallback(expected, [
          `could not download speculative-manifest from run ${run.id}`,
        ])
      );
    }
    const manifestFile = join(manifestDir, "speculative-manifest.json");
    if (!existsSync(manifestFile)) {
      return Promise.resolve(
        freshFallback(expected, ["speculative-manifest.json missing"])
      );
    }
    const sourceRef = `refs/tags/${run.headBranch}`;
    if (
      !io.verifyAttestation({
        file: manifestFile,
        repo: expected.repo,
        sourceDigest: expected.commit,
        sourceRef,
      })
    ) {
      return Promise.resolve(
        freshFallback(expected, [
          "producer attestation failed for speculative-manifest.json",
        ])
      );
    }
    const manifest = parseSpeculativeManifest(
      readFileSync(manifestFile, "utf8")
    );
    if (manifest === null) {
      return Promise.resolve(
        freshFallback(expected, ["speculative-manifest.json is invalid"])
      );
    }
    const idErr = verifyManifestIdentity(manifest, {
      commit: expected.commit,
      notesSha256: expected.notesSha256,
      previousTag: expected.previousTag,
      ref: sourceRef,
      runAttempt: run.runAttempt,
      runId: run.id,
      version: expected.version,
    });
    if (idErr !== null) {
      return Promise.resolve(freshFallback(expected, [idErr]));
    }

    const reasons: string[] = [];
    let desktopOk = true;
    if (manifest.platforms.mac !== expected.mac) {
      desktopOk = false;
      reasons.push("manifest platforms.mac mismatch");
    }
    if (manifest.platforms.windows !== expected.windows) {
      desktopOk = false;
      reasons.push("manifest platforms.windows mismatch");
    }
    if (desktopOk && expected.mac) {
      const macErr = verifyPlatformArtifacts({
        artifact: "mac-release",
        dir: join(dir, "mac"),
        io,
        manifest,
        platform: "mac",
        repo: expected.repo,
        runId: run.id,
      });
      if (macErr !== null) {
        desktopOk = false;
        reasons.push(macErr);
      }
    }
    if (desktopOk && expected.windows) {
      const winErr = verifyPlatformArtifacts({
        artifact: "windows-release",
        dir: join(dir, "windows"),
        io,
        manifest,
        platform: "windows",
        repo: expected.repo,
        runId: run.id,
      });
      if (winErr !== null) {
        desktopOk = false;
        reasons.push(winErr);
      }
    }

    let androidOk = false;
    if (expected.android) {
      if (!manifest.platforms.android) {
        reasons.push("manifest platforms.android is false");
      } else {
        const androidErr = verifyPlatformArtifacts({
          artifact: androidArtifactName(expected.version),
          dir: join(dir, "android"),
          io,
          manifest,
          platform: "android",
          repo: expected.repo,
          runId: run.id,
        });
        if (androidErr === null) {
          androidOk = true;
        } else {
          reasons.push(androidErr);
        }
      }
    }

    return Promise.resolve({
      androidReuseRunId: androidOk ? String(run.id) : "",
      androidSource: expected.android
        ? androidOk
          ? "reused"
          : "fresh"
        : "skipped",
      macSource: expected.mac ? (desktopOk ? "reused" : "fresh") : "skipped",
      reasons,
      reuseRcTag: desktopOk || androidOk ? run.headBranch : "",
      reuseRunId: desktopOk ? String(run.id) : "",
      windowsSource: expected.windows
        ? desktopOk
          ? "reused"
          : "fresh"
        : "skipped",
    });
  });
};

const verifyDownloadedReuse = (args: {
  androidDir?: string;
  commit: string;
  macDir?: string;
  manifestFile: string;
  notesSha256: string;
  previousTag: string;
  repo: string;
  runId: number;
  sourceRef: string;
  verifyAttestation: ResolveIo["verifyAttestation"];
  version: string;
  windowsDir?: string;
}): void => {
  if (!existsSync(args.manifestFile)) {
    throw new Error(`Missing speculative manifest: ${args.manifestFile}`);
  }
  if (
    !args.verifyAttestation({
      file: args.manifestFile,
      repo: args.repo,
      sourceDigest: args.commit,
      sourceRef: args.sourceRef,
    })
  ) {
    throw new Error(
      "Producer attestation failed for speculative-manifest.json"
    );
  }
  const manifest = parseSpeculativeManifest(
    readFileSync(args.manifestFile, "utf8")
  );
  if (manifest === null) {
    throw new Error("Invalid speculative-manifest.json");
  }
  const idErr = verifyManifestIdentity(manifest, {
    commit: args.commit,
    notesSha256: args.notesSha256,
    previousTag: args.previousTag,
    ref: args.sourceRef,
    runId: args.runId,
    version: args.version,
  });
  if (idErr !== null) {
    throw new Error(idErr);
  }
  if (args.macDir !== undefined) {
    const err =
      checkRequiredPlatformAssets(manifest, "mac") ??
      verifyDownloadedArtifactFiles({
        artifact: "mac-release",
        dir: args.macDir,
        manifest,
        repo: args.repo,
        verifyAttestation: args.verifyAttestation,
      });
    if (err !== null) throw new Error(err);
  }
  if (args.windowsDir !== undefined) {
    const err =
      checkRequiredPlatformAssets(manifest, "windows") ??
      verifyDownloadedArtifactFiles({
        artifact: "windows-release",
        dir: args.windowsDir,
        manifest,
        repo: args.repo,
        verifyAttestation: args.verifyAttestation,
      });
    if (err !== null) throw new Error(err);
  }
  if (args.androidDir !== undefined) {
    const err =
      checkRequiredPlatformAssets(manifest, "android") ??
      verifyDownloadedArtifactFiles({
        artifact: androidArtifactName(args.version),
        dir: args.androidDir,
        manifest,
        repo: args.repo,
        verifyAttestation: args.verifyAttestation,
      });
    if (err !== null) throw new Error(err);
  }
};

const realVerifyAttestation = (args: {
  file: string;
  repo: string;
  sourceDigest: string;
  sourceRef: string;
}): boolean =>
  execSyncResult(
    [
      "gh",
      "attestation",
      "verify",
      args.file,
      "--repo",
      args.repo,
      "--signer-workflow",
      `${args.repo}/${RELEASE_WORKFLOW_PATH}`,
      "--source-ref",
      args.sourceRef,
      "--source-digest",
      args.sourceDigest,
    ],
    { timeout: GH_TIMEOUT_MS }
  ).code === 0;

const parseRunJson = (raw: unknown): SpeculativeRunInfo | undefined => {
  if (!isRecord(raw)) return undefined;
  if (
    typeof raw.id !== "number" ||
    typeof raw.run_attempt !== "number" ||
    typeof raw.event !== "string" ||
    typeof raw.head_branch !== "string" ||
    typeof raw.head_sha !== "string" ||
    typeof raw.path !== "string" ||
    typeof raw.status !== "string"
  ) {
    return undefined;
  }
  return {
    conclusion: typeof raw.conclusion === "string" ? raw.conclusion : null,
    event: raw.event,
    headBranch: raw.head_branch,
    headSha: raw.head_sha,
    id: raw.id,
    path: raw.path,
    runAttempt: raw.run_attempt,
    status: raw.status,
  };
};

const realResolveIo = (repo: string): ResolveIo => ({
  downloadArtifact: (runId, artifact, dir): boolean =>
    execSyncResult(
      [
        "gh",
        "run",
        "download",
        String(runId),
        "--repo",
        repo,
        "-n",
        artifact,
        "-D",
        dir,
      ],
      { timeout: DOWNLOAD_TIMEOUT_MS }
    ).code === 0,
  listSpeculativeRuns: (): SpeculativeRunInfo[] => {
    const res = execSyncResult(
      [
        "gh",
        "api",
        `repos/${repo}/actions/workflows/release.yml/runs?event=push&per_page=30`,
      ],
      { timeout: GH_TIMEOUT_MS }
    );
    if (res.code !== 0) return [];
    try {
      const parsed: unknown = JSON.parse(res.stdout);
      const runs =
        isRecord(parsed) && Array.isArray(parsed.workflow_runs)
          ? parsed.workflow_runs
          : [];
      return runs
        .map(parseRunJson)
        .filter((r): r is SpeculativeRunInfo => r !== undefined);
    } catch {
      return [];
    }
  },
  log: (line) => {
    process.stdout.write(`${line}\n`);
  },
  now: () => Date.now(),
  readRun: (runId) => {
    const res = execSyncResult(
      ["gh", "api", `repos/${repo}/actions/runs/${runId}`],
      { timeout: GH_TIMEOUT_MS }
    );
    if (res.code !== 0) return undefined;
    try {
      return parseRunJson(JSON.parse(res.stdout));
    } catch {
      return undefined;
    }
  },
  sleep: (ms) => Bun.sleep(ms),
  verifyAttestation: realVerifyAttestation,
});

const writeGithubOutputs = (result: ResolveResult): void => {
  const lines = [
    `mac_source=${result.macSource}`,
    `windows_source=${result.windowsSource}`,
    `android_source=${result.androidSource}`,
    `reuse_run_id=${result.reuseRunId}`,
    `android_reuse_run_id=${result.androidReuseRunId}`,
    `reuse_rc_tag=${result.reuseRcTag}`,
  ].join("\n");
  const outPath = process.env.GITHUB_OUTPUT;
  if (outPath !== undefined && outPath !== "") {
    appendFileSync(outPath, `${lines}\n`);
  }
  process.stdout.write(`${lines}\n`);
  if (result.reasons.length > 0) {
    process.stdout.write(
      `Speculative reuse notes: ${result.reasons.join("; ")}\n`
    );
  }
};

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      android: { type: "string" },
      "android-dir": { type: "string" },
      commit: { type: "string" },
      mac: { type: "string" },
      "mac-dir": { type: "string" },
      manifest: { type: "string" },
      "notes-sha256": { type: "string" },
      out: { type: "string" },
      previous: { type: "string" },
      ref: { type: "string" },
      repo: { type: "string" },
      "run-attempt": { type: "string" },
      "run-id": { type: "string" },
      version: { type: "string" },
      windows: { type: "string" },
      "windows-dir": { type: "string" },
    },
  });
  const [action] = positionals;
  if (action === "build") {
    const manifest = buildSpeculativeManifest({
      android: values.android === "true",
      androidDir: values["android-dir"],
      commit: values.commit ?? "",
      intendedVersion: values.version ?? "",
      mac: values.mac === "true",
      macDir: values["mac-dir"],
      notesSha256: values["notes-sha256"] ?? "",
      previousTag: values.previous ?? "",
      ref: values.ref ?? "",
      runAttempt: Number(values["run-attempt"] ?? "0"),
      runId: Number(values["run-id"] ?? "0"),
      windows: values.windows === "true",
      windowsDir: values["windows-dir"],
    });
    const out = values.out ?? "speculative-manifest.json";
    await writeFile(out, `${JSON.stringify(manifest, undefined, 2)}\n`);
  } else if (action === "resolve") {
    const repo = values.repo ?? process.env.GITHUB_REPOSITORY ?? "";
    const result = await resolveSpeculativeReuse(realResolveIo(repo), {
      android: values.android === "true",
      commit: values.commit ?? process.env.GITHUB_SHA ?? "",
      mac: values.mac === "true",
      notesSha256: values["notes-sha256"] ?? "",
      previousTag: values.previous ?? "",
      repo,
      version: values.version ?? "",
      windows: values.windows === "true",
    });
    writeGithubOutputs(result);
  } else if (action === "verify-downloaded") {
    verifyDownloadedReuse({
      androidDir: values["android-dir"],
      commit: values.commit ?? process.env.GITHUB_SHA ?? "",
      macDir: values["mac-dir"],
      manifestFile: values.manifest ?? "speculative-manifest.json",
      notesSha256: values["notes-sha256"] ?? "",
      previousTag: values.previous ?? "",
      repo: values.repo ?? process.env.GITHUB_REPOSITORY ?? "",
      runId: Number(values["run-id"] ?? "0"),
      sourceRef: values.ref ?? "",
      verifyAttestation: realVerifyAttestation,
      version: values.version ?? "",
      windowsDir: values["windows-dir"],
    });
  } else {
    throw new Error("Expected build, resolve, or verify-downloaded");
  }
}

export type {
  PlatformSource,
  ResolveExpected,
  ResolveIo,
  ResolveLimits,
  ResolveResult,
  SpeculativeAsset,
  SpeculativeManifest,
  SpeculativeRunInfo,
};
export {
  androidArtifactName,
  buildSpeculativeManifest,
  parseSpeculativeManifest,
  RELEASE_WORKFLOW_PATH,
  resolveSpeculativeReuse,
  sha256File,
  verifyDownloadedReuse,
};
