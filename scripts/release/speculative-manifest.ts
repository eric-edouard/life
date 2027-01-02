// Speculative release manifest builder, bounded join resolver, and cryptographic attestation + digest verifier.
// Zero external dependencies so `publish` and `android-publish` can run it without `bun install`.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { realTime } from "../../apps/server/src/core/clock";
import {
  execSyncResult,
  parseScriptArgs,
  withScratchDir,
} from "../shared/script-cli";
import type {
  SpeculativeRunInfo,
  ResolveResult,
  ResolveExpected,
  ResolveIo,
  ResolveLimits,
} from "./speculative-manifest-verify";
import {
  RELEASE_WORKFLOW_PATH,
  SHA256_RE,
  GH_TIMEOUT_MS,
  DOWNLOAD_TIMEOUT_MS,
  DEFAULT_TOTAL_BUDGET_MS,
  DEFAULT_JOIN_WAIT_MS,
  DEFAULT_JOIN_POLL_MS,
  isRecord,
  sha256File,
  parseSpeculativeManifest,
  androidArtifactName,
  checkRequiredPlatformAssets,
  buildSpeculativeManifest,
  selectMatchingRun,
  verifyManifestIdentity,
  verifyDownloadedArtifactFiles,
  freshFallback,
  waitForRunCompletion,
  verifyPlatformArtifacts,
} from "./speculative-manifest-verify";

const resolveSpeculativeReuse = async (
  io: ResolveIo,
  expected: ResolveExpected,
  limits: ResolveLimits = {
    pollMs: DEFAULT_JOIN_POLL_MS,
    totalBudgetMs: DEFAULT_TOTAL_BUDGET_MS,
    waitMs: DEFAULT_JOIN_WAIT_MS,
  }
): Promise<ResolveResult> => {
  const overallDeadline =
    io.now() + (limits.totalBudgetMs ?? DEFAULT_TOTAL_BUDGET_MS);
  const remainingMs = (): number => overallDeadline - io.now();
  const listBudget = Math.min(GH_TIMEOUT_MS, remainingMs());
  if (listBudget <= 0) {
    return freshFallback(expected, ["speculative reuse budget exhausted"]);
  }
  const candidate = selectMatchingRun(
    io.listSpeculativeRuns(listBudget),
    expected.version,
    expected.commit
  );
  if (candidate === undefined) {
    return freshFallback(expected, ["no matching speculative run"]);
  }
  const waited = await waitForRunCompletion(
    io,
    candidate,
    limits,
    overallDeadline
  );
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
    const manifestDlBudget = Math.min(DOWNLOAD_TIMEOUT_MS, remainingMs());
    if (manifestDlBudget <= 0) {
      return Promise.resolve(
        freshFallback(expected, ["speculative reuse budget exhausted"])
      );
    }
    const manifestDir = join(dir, "manifest");
    if (
      !io.downloadArtifact(
        run.id,
        "speculative-manifest",
        manifestDir,
        manifestDlBudget
      )
    ) {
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
    const manifestAttestBudget = Math.min(GH_TIMEOUT_MS, remainingMs());
    if (manifestAttestBudget <= 0) {
      return Promise.resolve(
        freshFallback(expected, ["speculative reuse budget exhausted"])
      );
    }
    const sourceRef = `refs/tags/${run.headBranch}`;
    if (
      !io.verifyAttestation({
        file: manifestFile,
        repo: expected.repo,
        sourceDigest: expected.commit,
        sourceRef,
        timeoutMs: manifestAttestBudget,
      })
    ) {
      return Promise.resolve(
        freshFallback(expected, [
          "producer attestation failed for speculative-manifest.json",
        ])
      );
    }
    if (remainingMs() <= 0) {
      return Promise.resolve(
        freshFallback(expected, ["speculative reuse budget exhausted"])
      );
    }
    const manifestSha256 = sha256File(manifestFile).sha256;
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
        remainingMs,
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
        remainingMs,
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
          remainingMs,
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

    if (remainingMs() <= 0) {
      return Promise.resolve(
        freshFallback(expected, [
          ...reasons,
          "speculative reuse budget exhausted",
        ])
      );
    }

    const anyReused = desktopOk || androidOk;
    return Promise.resolve({
      androidReuseRunId: androidOk ? String(run.id) : "",
      androidSource: expected.android
        ? androidOk
          ? "reused"
          : "fresh"
        : "skipped",
      macSource: expected.mac ? (desktopOk ? "reused" : "fresh") : "skipped",
      reasons,
      reuseManifestSha256: anyReused ? manifestSha256 : "",
      reuseRcTag: anyReused ? run.headBranch : "",
      reuseRunAttempt: anyReused ? String(manifest.runAttempt) : "",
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
  manifestSha256: string;
  notesSha256: string;
  previousTag: string;
  repo: string;
  runAttempt: number;
  runId: number;
  sourceRef: string;
  verifyAttestation: ResolveIo["verifyAttestation"];
  version: string;
  windowsDir?: string;
}): void => {
  if (!existsSync(args.manifestFile)) {
    throw new Error(`Missing speculative manifest: ${args.manifestFile}`);
  }
  if (!SHA256_RE.test(args.manifestSha256)) {
    throw new Error("Invalid expected manifestSha256");
  }
  if (!Number.isInteger(args.runAttempt) || args.runAttempt <= 0) {
    throw new Error("Invalid expected runAttempt");
  }
  const actualManifestSha = sha256File(args.manifestFile).sha256;
  if (actualManifestSha !== args.manifestSha256) {
    throw new Error(
      `speculative-manifest.json sha256 mismatch: ${actualManifestSha} !== ${args.manifestSha256}`
    );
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
    runAttempt: args.runAttempt,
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
  timeoutMs?: number;
}): boolean => {
  const timeout =
    args.timeoutMs === undefined
      ? GH_TIMEOUT_MS
      : Math.min(GH_TIMEOUT_MS, args.timeoutMs);
  if (timeout <= 0) return false;
  return (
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
      { timeout }
    ).code === 0
  );
};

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
  downloadArtifact: (runId, artifact, dir, timeoutMs): boolean => {
    const timeout =
      timeoutMs === undefined
        ? DOWNLOAD_TIMEOUT_MS
        : Math.min(DOWNLOAD_TIMEOUT_MS, timeoutMs);
    if (timeout <= 0) return false;
    return (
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
        { timeout }
      ).code === 0
    );
  },
  listSpeculativeRuns: (timeoutMs): SpeculativeRunInfo[] => {
    const timeout =
      timeoutMs === undefined
        ? GH_TIMEOUT_MS
        : Math.min(GH_TIMEOUT_MS, timeoutMs);
    if (timeout <= 0) return [];
    const res = execSyncResult(
      [
        "gh",
        "api",
        `repos/${repo}/actions/workflows/release.yml/runs?event=push&per_page=30`,
      ],
      { timeout }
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
  now: realTime,
  readRun: (runId, timeoutMs) => {
    const timeout =
      timeoutMs === undefined
        ? GH_TIMEOUT_MS
        : Math.min(GH_TIMEOUT_MS, timeoutMs);
    if (timeout <= 0) return undefined;
    const res = execSyncResult(
      ["gh", "api", `repos/${repo}/actions/runs/${runId}`],
      { timeout }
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
    `reuse_run_attempt=${result.reuseRunAttempt}`,
    `reuse_manifest_sha256=${result.reuseManifestSha256}`,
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
      "manifest-sha256": { type: "string" },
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
      manifestSha256: values["manifest-sha256"] ?? "",
      notesSha256: values["notes-sha256"] ?? "",
      previousTag: values.previous ?? "",
      repo: values.repo ?? process.env.GITHUB_REPOSITORY ?? "",
      runAttempt: Number(values["run-attempt"] ?? "0"),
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
} from "./speculative-manifest-verify";
export {
  androidArtifactName,
  buildSpeculativeManifest,
  parseSpeculativeManifest,
  RELEASE_WORKFLOW_PATH,
  sha256File,
} from "./speculative-manifest-verify";
export { resolveSpeculativeReuse, verifyDownloadedReuse };
