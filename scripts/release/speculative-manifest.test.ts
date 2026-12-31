import { describe, expect, test as it } from "bun:test";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import type {
  ResolveExpected,
  ResolveIo,
  SpeculativeManifest,
  SpeculativeRunInfo,
} from "./speculative-manifest";
import {
  androidArtifactName,
  buildSpeculativeManifest,
  RELEASE_WORKFLOW_PATH,
  resolveSpeculativeReuse,
  sha256File,
  verifyDownloadedReuse,
} from "./speculative-manifest";

const COMMIT = `a1b2c3d4${"e".repeat(32)}`;
const VERSION = "0.25.0";
const PREVIOUS = "v0.24.0";
const RC_TAG = `v${VERSION}-rc.${COMMIT.slice(0, 8)}`;
const SOURCE_REF = `refs/tags/${RC_TAG}`;
const NOTES_SHA = "1".repeat(64);
const REPO = "owner/life";
const RUN_ID = 4201;

const expectedBase: ResolveExpected = {
  android: true,
  commit: COMMIT,
  mac: true,
  notesSha256: NOTES_SHA,
  previousTag: PREVIOUS,
  repo: REPO,
  version: VERSION,
  windows: true,
};

const makeRun = (
  overrides: Partial<SpeculativeRunInfo> = {}
): SpeculativeRunInfo => ({
  conclusion: "success",
  event: "push",
  headBranch: RC_TAG,
  headSha: COMMIT,
  id: RUN_ID,
  path: RELEASE_WORKFLOW_PATH,
  runAttempt: 1,
  status: "completed",
  ...overrides,
});

const populateArtifacts = (
  root: string
): {
  androidDir: string;
  macDir: string;
  manifest: SpeculativeManifest;
  manifestDir: string;
  windowsDir: string;
} => {
  const macDir = join(root, "src-mac");
  const windowsDir = join(root, "src-win");
  const androidDir = join(root, "src-android");
  const manifestDir = join(root, "src-manifest");
  mkdirSync(join(macDir, "updates"), { recursive: true });
  mkdirSync(windowsDir, { recursive: true });
  mkdirSync(androidDir, { recursive: true });
  mkdirSync(manifestDir, { recursive: true });

  writeFileSync(join(macDir, `Life-${VERSION}.zip`), "mac-zip-bytes");
  writeFileSync(join(macDir, `Life-${VERSION}.dmg`), "mac-dmg-bytes");
  writeFileSync(join(macDir, "updates/appcast.xml"), "<rss/>");
  writeFileSync(join(macDir, `updates/Life${VERSION}-0.24.0.delta`), "changes");
  writeFileSync(join(windowsDir, "releases.win.json"), '{"Releases":[]}');
  writeFileSync(join(windowsDir, "assets.win.json"), "[]");
  writeFileSync(
    join(windowsDir, "RELEASES"),
    "SHA1 LifeApp-0.25.0-full.nupkg 8"
  );
  writeFileSync(join(windowsDir, "LifeApp-win-Setup.exe"), "setup-exe");
  writeFileSync(join(windowsDir, `LifeApp-${VERSION}-full.nupkg`), "full-pkg");
  writeFileSync(join(windowsDir, "LifeApp-win-Portable.zip"), "portable-zip");
  writeFileSync(join(androidDir, "Life.apk"), "android-apk");

  const manifest = buildSpeculativeManifest({
    android: true,
    androidDir,
    commit: COMMIT,
    intendedVersion: VERSION,
    mac: true,
    macDir,
    notesSha256: NOTES_SHA,
    previousTag: PREVIOUS,
    ref: SOURCE_REF,
    runAttempt: 1,
    runId: RUN_ID,
    windows: true,
    windowsDir,
  });
  writeFileSync(
    join(manifestDir, "speculative-manifest.json"),
    JSON.stringify(manifest, undefined, 2)
  );
  return { androidDir, macDir, manifest, manifestDir, windowsDir };
};

const makeIo = (args: {
  androidDir: string;
  macDir: string;
  manifestDir: string;
  runs?: SpeculativeRunInfo[];
  readRun?: (id: number) => SpeculativeRunInfo | undefined;
  verifyAttestation?: ResolveIo["verifyAttestation"];
  windowsDir: string;
}): ResolveIo => {
  let clock = 0;
  return {
    downloadArtifact: (_runId, artifact, dir) => {
      mkdirSync(dir, { recursive: true });
      if (artifact === "speculative-manifest") {
        cpSync(args.manifestDir, dir, { recursive: true });
        return true;
      }
      if (artifact === "mac-release") {
        cpSync(args.macDir, dir, { recursive: true });
        return true;
      }
      if (artifact === "windows-release") {
        cpSync(args.windowsDir, dir, { recursive: true });
        return true;
      }
      if (artifact === androidArtifactName(VERSION)) {
        cpSync(args.androidDir, dir, { recursive: true });
        return true;
      }
      return false;
    },
    listSpeculativeRuns: () => args.runs ?? [makeRun()],
    log: () => undefined,
    now: () => clock,
    readRun: args.readRun ?? (() => makeRun()),
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    verifyAttestation: args.verifyAttestation ?? (() => true),
  };
};

describe("speculative manifest verification and reuse", () => {
  it("selects reused for all platforms when manifest, producer attestations, and digests match", async () => {
    using dir = testWorkspace();
    const fx = populateArtifacts(dir.path);
    const manifestSha = sha256File(
      join(fx.manifestDir, "speculative-manifest.json")
    ).sha256;
    const result = await resolveSpeculativeReuse(makeIo(fx), expectedBase);
    expect(result).toMatchObject({
      androidReuseRunId: String(RUN_ID),
      androidSource: "reused",
      macSource: "reused",
      reuseManifestSha256: manifestSha,
      reuseRcTag: RC_TAG,
      reuseRunAttempt: "1",
      reuseRunId: String(RUN_ID),
      windowsSource: "reused",
    });
  });

  it("rejects reuse and falls back to fresh on failed producer attestation for manifest or desktop asset", async () => {
    using dir = testWorkspace();
    const fx = populateArtifacts(dir.path);
    const badManifestAttest = await resolveSpeculativeReuse(
      makeIo({
        ...fx,
        verifyAttestation: ({ file }) =>
          !file.endsWith("speculative-manifest.json"),
      }),
      expectedBase
    );
    expect(badManifestAttest.macSource).toBe("fresh");
    expect(badManifestAttest.windowsSource).toBe("fresh");
    expect(badManifestAttest.androidSource).toBe("fresh");
    expect(badManifestAttest.reuseRunId).toBe("");

    const badMacAttest = await resolveSpeculativeReuse(
      makeIo({
        ...fx,
        verifyAttestation: ({ file }) => !file.endsWith(".dmg"),
      }),
      expectedBase
    );
    expect(badMacAttest.macSource).toBe("fresh");
    expect(badMacAttest.windowsSource).toBe("fresh");
    expect(badMacAttest.reuseRunId).toBe("");
  });

  it.each([
    ["substituted manifest runAttempt", { runAttempt: 2 }],
    ["mismatched ref", { ref: "refs/tags/v0.25.0-rc.deadbeef" }],
    ["stale notesSha256", { notesSha256: "2".repeat(64) }],
    ["changed previousTag", { previousTag: "v0.23.0" }],
    ["wrong workflowPath", { workflowPath: ".github/workflows/other.yml" }],
  ] as const)("falls back to fresh on %s", async (_label, patch) => {
    using dir = testWorkspace();
    const fx = populateArtifacts(dir.path);
    writeFileSync(
      join(fx.manifestDir, "speculative-manifest.json"),
      JSON.stringify({ ...fx.manifest, ...patch })
    );
    const result = await resolveSpeculativeReuse(makeIo(fx), expectedBase);
    expect(result.macSource).toBe("fresh");
    expect(result.windowsSource).toBe("fresh");
    expect(result.androidSource).toBe("fresh");
    expect(result.reuseRunId).toBe("");
  });

  it("falls back to fresh on missing desktop asset or mismatched asset SHA-256", async () => {
    using dir = testWorkspace();
    const fx = populateArtifacts(dir.path);
    writeFileSync(join(fx.windowsDir, "LifeApp-win-Setup.exe"), "tampered");
    const tampered = await resolveSpeculativeReuse(makeIo(fx), expectedBase);
    expect(tampered.macSource).toBe("fresh");
    expect(tampered.windowsSource).toBe("fresh");
    expect(tampered.reuseRunId).toBe("");

    // Missing Mac asset in manifest
    const noDmg = {
      ...fx.manifest,
      assets: fx.manifest.assets.filter((a) => !a.name.endsWith(".dmg")),
    };
    writeFileSync(
      join(fx.manifestDir, "speculative-manifest.json"),
      JSON.stringify(noDmg)
    );
    const missing = await resolveSpeculativeReuse(makeIo(fx), expectedBase);
    expect(missing.macSource).toBe("fresh");
    expect(missing.windowsSource).toBe("fresh");
    expect(missing.reuseRunId).toBe("");
  });

  it("forces Android fresh while preserving desktop reused when Android asset fails digest or attestation", async () => {
    using dir = testWorkspace();
    const fx = populateArtifacts(dir.path);
    writeFileSync(join(fx.androidDir, "Life.apk"), "corrupted-apk");
    const badDigest = await resolveSpeculativeReuse(makeIo(fx), expectedBase);
    expect(badDigest.macSource).toBe("reused");
    expect(badDigest.windowsSource).toBe("reused");
    expect(badDigest.reuseRunId).toBe(String(RUN_ID));
    expect(badDigest.androidSource).toBe("fresh");
    expect(badDigest.androidReuseRunId).toBe("");

    const fx2 = populateArtifacts(join(dir.path, "sub"));
    const badAttest = await resolveSpeculativeReuse(
      makeIo({
        ...fx2,
        verifyAttestation: ({ file }) => !file.endsWith("Life.apk"),
      }),
      expectedBase
    );
    expect(badAttest.macSource).toBe("reused");
    expect(badAttest.windowsSource).toBe("reused");
    expect(badAttest.androidSource).toBe("fresh");
    expect(badAttest.androidReuseRunId).toBe("");
  });

  it("joins a producer still running past minute 10 within the 15m bounded wait and falls back on timeout", async () => {
    using dir = testWorkspace();
    const fx = populateArtifacts(dir.path);
    let polls = 0;
    const joined = await resolveSpeculativeReuse(
      makeIo({
        ...fx,
        readRun: () => {
          polls += 1;
          // 11 minutes in (22 * 30s) -> completes!
          return makeRun({
            conclusion: polls >= 22 ? "success" : null,
            status: polls >= 22 ? "completed" : "in_progress",
          });
        },
        runs: [makeRun({ conclusion: null, status: "in_progress" })],
      }),
      expectedBase,
      { pollMs: 30_000, waitMs: 15 * 60_000 }
    );
    expect(polls).toBe(22);
    expect(joined.macSource).toBe("reused");
    expect(joined.windowsSource).toBe("reused");

    const timedOut = await resolveSpeculativeReuse(
      makeIo({
        ...fx,
        readRun: () => makeRun({ conclusion: null, status: "in_progress" }),
        runs: [makeRun({ conclusion: null, status: "in_progress" })],
      }),
      expectedBase,
      { pollMs: 60_000, waitMs: 5 * 60_000 }
    );
    expect(timedOut.macSource).toBe("fresh");
    expect(timedOut.windowsSource).toBe("fresh");
    expect(timedOut.reuseRunId).toBe("");
  });

  it("verifyDownloadedReuse passes for intact artifacts and throws on tampered downloads, mismatched runAttempt/manifestSha256, or extra unlisted files", () => {
    using dir = testWorkspace();
    const fx = populateArtifacts(dir.path);
    const manifestFile = join(fx.manifestDir, "speculative-manifest.json");
    const manifestSha256 = sha256File(manifestFile).sha256;
    expect(() =>
      verifyDownloadedReuse({
        androidDir: fx.androidDir,
        commit: COMMIT,
        macDir: fx.macDir,
        manifestFile,
        manifestSha256,
        notesSha256: NOTES_SHA,
        previousTag: PREVIOUS,
        repo: REPO,
        runAttempt: 1,
        runId: RUN_ID,
        sourceRef: SOURCE_REF,
        verifyAttestation: () => true,
        version: VERSION,
        windowsDir: fx.windowsDir,
      })
    ).not.toThrow();

    // Mismatched runAttempt
    expect(() =>
      verifyDownloadedReuse({
        commit: COMMIT,
        macDir: fx.macDir,
        manifestFile,
        manifestSha256,
        notesSha256: NOTES_SHA,
        previousTag: PREVIOUS,
        repo: REPO,
        runAttempt: 2,
        runId: RUN_ID,
        sourceRef: SOURCE_REF,
        verifyAttestation: () => true,
        version: VERSION,
      })
    ).toThrow("runAttempt mismatch");

    // Mismatched manifestSha256
    expect(() =>
      verifyDownloadedReuse({
        commit: COMMIT,
        macDir: fx.macDir,
        manifestFile,
        manifestSha256: "f".repeat(64),
        notesSha256: NOTES_SHA,
        previousTag: PREVIOUS,
        repo: REPO,
        runAttempt: 1,
        runId: RUN_ID,
        sourceRef: SOURCE_REF,
        verifyAttestation: () => true,
        version: VERSION,
      })
    ).toThrow("speculative-manifest.json sha256 mismatch");

    // Extra unlisted file in isolated download directory
    writeFileSync(join(fx.androidDir, "sneaky.apk"), "extra");
    expect(() =>
      verifyDownloadedReuse({
        androidDir: fx.androidDir,
        commit: COMMIT,
        manifestFile,
        manifestSha256,
        notesSha256: NOTES_SHA,
        previousTag: PREVIOUS,
        repo: REPO,
        runAttempt: 1,
        runId: RUN_ID,
        sourceRef: SOURCE_REF,
        verifyAttestation: () => true,
        version: VERSION,
      })
    ).toThrow("unexpected unlisted files");

    writeFileSync(join(fx.macDir, `Life-${VERSION}.zip`), "tampered");
    expect(() =>
      verifyDownloadedReuse({
        commit: COMMIT,
        macDir: fx.macDir,
        manifestFile,
        manifestSha256,
        notesSha256: NOTES_SHA,
        previousTag: PREVIOUS,
        repo: REPO,
        runAttempt: 1,
        runId: RUN_ID,
        sourceRef: SOURCE_REF,
        verifyAttestation: () => true,
        version: VERSION,
      })
    ).toThrow("digest mismatch");
  });

  it.each(["LifeApp-win-Portable.zip", "assets.win.json", "RELEASES"] as const)(
    "rejects windows-release missing required file %s",
    async (missingName) => {
      using dir = testWorkspace();
      const fx = populateArtifacts(dir.path);
      const stripped = {
        ...fx.manifest,
        assets: fx.manifest.assets.filter((a) => a.name !== missingName),
      };
      writeFileSync(
        join(fx.manifestDir, "speculative-manifest.json"),
        JSON.stringify(stripped)
      );
      const res = await resolveSpeculativeReuse(makeIo(fx), expectedBase);
      expect(res.windowsSource).toBe("fresh");
      expect(res.macSource).toBe("fresh");
      expect(res.reuseRunId).toBe("");
    }
  );

  it("rejects duplicate manifest entries and extra unlisted files during prepare verification", async () => {
    using dir = testWorkspace();
    const fx = populateArtifacts(dir.path);
    const firstAsset = fx.manifest.assets[0];
    if (firstAsset === undefined) {
      throw new Error("expected at least one asset");
    }
    const duplicated = {
      ...fx.manifest,
      assets: [...fx.manifest.assets, firstAsset],
    };
    writeFileSync(
      join(fx.manifestDir, "speculative-manifest.json"),
      JSON.stringify(duplicated)
    );
    const dupRes = await resolveSpeculativeReuse(makeIo(fx), expectedBase);
    expect(dupRes.macSource).toBe("fresh");
    expect(dupRes.windowsSource).toBe("fresh");
    expect(dupRes.androidSource).toBe("fresh");

    const fx2 = populateArtifacts(join(dir.path, "extra"));
    writeFileSync(join(fx2.windowsDir, "unexpected.exe"), "rogue-binary");
    const extraRes = await resolveSpeculativeReuse(makeIo(fx2), expectedBase);
    expect(extraRes.macSource).toBe("fresh");
    expect(extraRes.windowsSource).toBe("fresh");
    expect(extraRes.reuseRunId).toBe("");
  });

  it("falls back to fresh when one shared total deadline expires across join, slow download, and slow attestation", async () => {
    using dir = testWorkspace();
    const fx = populateArtifacts(dir.path);
    let nowMs = 0;
    let polls = 0;
    const baseIo = makeIo(fx);
    const timedIo: ResolveIo = {
      downloadArtifact: (runId, artifact, targetDir, timeoutMs) => {
        expect(timeoutMs).toBeGreaterThan(0);
        // Each download consumes 4 minutes of wall time.
        nowMs += 4 * 60_000;
        return baseIo.downloadArtifact(runId, artifact, targetDir, timeoutMs);
      },
      listSpeculativeRuns: () => [
        makeRun({ conclusion: null, status: "in_progress" }),
      ],
      log: () => undefined,
      now: () => nowMs,
      readRun: () => {
        polls += 1;
        return makeRun({
          conclusion: polls >= 10 ? "success" : null,
          status: polls >= 10 ? "completed" : "in_progress",
        });
      },
      sleep: (ms) => {
        nowMs += ms;
        return Promise.resolve();
      },
      verifyAttestation: (args) => {
        expect(args.timeoutMs).toBeGreaterThan(0);
        // Each attestation consumes 1 minute of wall time.
        nowMs += 60_000;
        return true;
      },
    };

    // Total budget 20m: join takes 10 * 1m = 10m, then downloads + attestations exceed remaining 10m.
    const result = await resolveSpeculativeReuse(timedIo, expectedBase, {
      pollMs: 60_000,
      totalBudgetMs: 20 * 60_000,
      waitMs: 15 * 60_000,
    });
    expect(result.macSource).toBe("fresh");
    expect(result.windowsSource).toBe("fresh");
    expect(result.androidSource).toBe("fresh");
    expect(result.reuseRunId).toBe("");
    expect(result.reuseManifestSha256).toBe("");
    expect(result.reasons.some((r) => r.includes("budget exhausted"))).toBe(
      true
    );
  });
});
