import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { quietRanges, transcriptionJobs } from "@voice/db/schema";
import { z } from "zod";

import { joinOggOpus, pendantOggOpus } from "../cut/audio";
import { memoryAudioStore } from "../store/index";
import { pendantOgg, testDb } from "../test-support/testing";
import { extractWakeClips, mapContinuousAudioOffset } from "./clips";
import type { WakeDriftAssessment } from "./drift";
import { createWakeFlywheel, defaultPythonBin } from "./flywheel";
import { saveWakeSeed, readWakeSeedStatus } from "./seeds";
import { decodeWakeWav } from "./wake-audio";

/** Prerequisites a computer without the training kit reports missing. */
const UNPROVISIONED_MISSING = [
  "encoder:standard",
  "pool:noise",
  "pool:rirs",
  "dataset:hey_life",
  "speech:background",
];

const root = mkdtempSync(join(tmpdir(), "wake-flywheel-test-"));
const modelPath = join(root, "wake-eval", "models", "lk_priv_all51.onnx");
mkdirSync(join(root, "wake-eval", "models"), { recursive: true });
writeFileSync(modelPath, new Uint8Array([1, 2, 3, 4]));

afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

function driftedAssessment(
  overrides?: Partial<WakeDriftAssessment>
): WakeDriftAssessment {
  return {
    examples: {
      fn: [
        {
          captureEndMs: 1_700_000_005_000,
          captureStartMs: 1_700_000_003_000,
          jobId: "job-1",
          kind: "fn",
          objectKey: "audio/job-1.ogg",
          sourceId: "src-1",
        },
      ],
      fp: [],
      tp: [],
    },
    status: {
      activeModelSha: "a".repeat(64),
      baseline: { deployedAt: null, faPerHour: 0.35, recall: 0.92 },
      phoneModelSha: "a".repeat(64),
      reason: "Recall drifted",
      status: "drifted",
      threshold: 0.94,
      updatedAt: new Date().toISOString(),
      window: {
        ambiguous: 0,
        coveredHours: 10,
        faLowerBound: 0,
        faPerHour: 0,
        fn: 6,
        fp: 0,
        recall: 0.57,
        recallUpperBound: 0.76,
        tp: 8,
        uncovered: 0,
      },
    },
    ...overrides,
  };
}

describe("wake clips", () => {
  test("mapContinuousAudioOffset requires the full 2 s extraction interval to fit in one kept segment", () => {
    const map = {
      segments: [
        [1000, 2600],
        [9000, 12_000],
      ] as [number, number][],
      separatorMs: 0,
    };
    // Only 1.6 s available in segment 0; extracting 2.0 s would spill 400 ms into segment 1 -> rejected.
    expect(mapContinuousAudioOffset(map, 1000, 2000)).toBeNull();
    // Full 2.0 s fits inside segment 1 [9000, 12000] -> prepared offset is 1600ms (seg 0) + 200ms = 1.8s.
    expect(mapContinuousAudioOffset(map, 9200, 2000)).toBeCloseTo(1.8, 3);
  });

  test("extractWakeClips uses the joined audio offset and skips quiet ranges without FFmpeg", async () => {
    const { db } = testDb();
    const audio = memoryAudioStore();
    const jobId = crypto.randomUUID();
    const base = 1_700_000_000_000;
    // The prepared audio keeps 22 seconds (including two of padding) before
    // the second recording. The target starts one second into that recording.
    const joined = joinOggOpus([
      {
        audio: pendantOggOpus(
          Array.from(
            { length: 1100 },
            () => new Uint8Array([0xf8, 0xff, 0xfe])
          ),
          22_000
        ),
        map: { segments: [[base, base + 20_000]], separatorMs: 0 },
      },
      {
        audio: pendantOgg(4),
        map: { segments: [[base + 30_000, base + 34_000]], separatorMs: 0 },
      },
    ]);
    if (!joined) {
      throw new Error("missing joined audio");
    }
    expect(joined.map.starts).toEqual([0, 22_000]);
    await audio.put(`audio/${jobId}.ogg`, joined.audio);

    db.insert(transcriptionJobs)
      .values({
        audioSha256: "b".repeat(64),
        billableSeconds: 26,
        captureEnd: new Date(base + 34_000),
        captureStart: new Date(base),
        completedAt: new Date(base + 35_000),
        id: jobId,
        map: joined.map,
        objectKey: `audio/${jobId}.ogg`,
        preparedDurationSeconds: 26,
        settings: { keyterms: [], languageCode: null, numSpeakers: null },
        settingsHash: "h1",
        sourceId: "src-1",
        state: "completed",
      })
      .run();

    // Quiet range covers [base + 10_000, base + 14_000]
    db.insert(quietRanges)
      .values({
        endedAt: new Date(base + 14_000),
        id: crypto.randomUUID(),
        source: "playback",
        startedAt: new Date(base + 10_000),
      })
      .run();

    const workDir = join(root, "clip-extract-test");
    const result = await extractWakeClips(
      db,
      audio,
      [
        {
          captureEndMs: base + 33_000,
          captureStartMs: base + 31_000,
          jobId,
          kind: "fn",
          objectKey: `audio/${jobId}.ogg`,
          sourceId: "src-1",
        },
        {
          captureEndMs: base + 13_000,
          captureStartMs: base + 11_000,
          jobId,
          kind: "fp",
          objectKey: `audio/${jobId}.ogg`,
          sourceId: "src-1",
        },
      ],
      workDir
    );

    expect(result.extracted).toHaveLength(1);
    expect(result.skipped).toBe(1);
    expect(result.extracted[0]?.kind).toBe("fn");
    const extracted = result.extracted[0];
    if (!extracted) {
      throw new Error("missing extracted clip");
    }
    const clip = readFileSync(extracted.wavPath);
    expect(clip.length).toBe(44 + 2 * 16_000 * 2);
    expect(clip.subarray(44).some((b) => b !== 0)).toBe(true);
    expect(existsSync(join(workDir, `src-${jobId}-${base + 31_000}.ogg`))).toBe(
      false
    );
  });

  test("clip PCM matches a non-packet-aligned interval and rejects invalid coverage", async () => {
    const source = pendantOgg(5);
    const full = await decodeWakeWav(source);
    const clip = await decodeWakeWav(source, 1.137);
    const start = 44 + 1137 * 32;
    expect(
      clip !== null &&
        full !== null &&
        clip.subarray(44).equals(full.subarray(start, start + 64_000))
    ).toBe(true);
    expect(await decodeWakeWav(source, 3.001)).toBeNull();
    expect(await decodeWakeWav(source, -1)).toBeNull();
    expect(await decodeWakeWav(source.subarray(0, -1), 0)).toBeNull();
    expect(await decodeWakeWav(Buffer.concat([source, source]), 0)).toBeNull();
  });
});

describe("createWakeFlywheel", () => {
  test("reports unsupported_platform on Linux without running", async () => {
    const { db } = testDb();
    const fw = createWakeFlywheel({
      audio: memoryAudioStore(),
      config: { WAKE_MODEL_PATH: modelPath, WAKE_MODEL_THRESHOLD: undefined },
      db,
      platform: "linux",
      stateDir: join(root, "unsupported"),
    });
    expect(fw.state().outcome).toBe("unsupported_platform");
    const next = await fw.tick(driftedAssessment());
    expect(next.outcome).toBe("unsupported_platform");
  });

  test("Windows keeps a confirmed sample for the next eligible training run, never as holdout", async () => {
    const { db } = testDb();
    const opts = {
      platform: "win32",
      stateDir: join(root, "Windows PC"),
    } as const;
    const inputs = {
      ...opts,
      db,
      audio: memoryAudioStore(),
      config: { WAKE_MODEL_PATH: modelPath },
      getLoadAvg1m: () => 0,
    };
    const unavailable =
      await createWakeFlywheel(inputs).tick(driftedAssessment());
    expect(unavailable.outcome).toBe("unavailable");
    expect(unavailable.missingPrerequisites).toContain("python3");
    expect(unavailable.lastWatermark).toBeNull();
    const counts: number[] = [];
    const fw = createWakeFlywheel({
      ...inputs,
      runTrainer: ({ stateDir }) => {
        counts.push(readWakeSeedStatus({ ...opts, stateDir }).count);
        return Promise.resolve({
          ok: true,
          status: "holdout_collecting",
          holdoutPositives: 0,
        });
      },
    });
    const assessment = driftedAssessment();
    await fw.tick(assessment);
    expect((await saveWakeSeed(pendantOgg(5), opts)).state).toBe("ready");
    const result = await fw.tick(assessment);
    await fw.tick(assessment);
    expect(counts).toEqual([0, 1]);
    expect(result.holdoutPositives).toBe(0);
    expect(result.promotedSha).toBeNull();
  });

  test("cleans stale scratch on boot, defers on high load, deduplicates watermark, and cleans up after trainer", async () => {
    const { db } = testDb();
    const stateDir = join(root, "mac-state");
    const staleDir = join(stateDir, "wake-eval", "flywheel-work", "stale");
    mkdirSync(staleDir, { recursive: true });
    writeFileSync(join(staleDir, "leftover.wav"), "x");

    let trainerCalls = 0;
    let load = 15;
    const fw = createWakeFlywheel({
      audio: memoryAudioStore(),
      config: {
        WAKE_MODEL_PATH: modelPath,
        WAKE_MODEL_THRESHOLD: undefined,
      },
      db,
      getLoadAvg1m: () => load,
      platform: "darwin",
      runTrainer: () => {
        trainerCalls += 1;
        return Promise.resolve({
          holdoutPositives: 16,
          ok: true,
          promotedSha: "c".repeat(64),
          requiredHoldoutPositives: 15,
          status: "promoted",
        });
      },
      stateDir,
    });

    // Boot cleaned stale scratch.
    expect(existsSync(staleDir)).toBe(false);

    const drifted = driftedAssessment();
    // High load defers.
    await fw.tick(drifted);
    expect(trainerCalls).toBe(0);

    // Normal load runs once and promotes.
    load = 2;
    const promoted = await fw.tick(drifted);
    expect(trainerCalls).toBe(1);
    expect(promoted.outcome).toBe("promoted");
    expect(promoted.promotedSha).toBe("c".repeat(64));

    // Same watermark does not re-run.
    await fw.tick(drifted);
    expect(trainerCalls).toBe(1);

    // Scratch run dir was cleaned up.
    expect(existsSync(join(stateDir, "wake-eval", "flywheel-work"))).toBe(
      false
    );
  });

  test("recoverable unavailable failure does not consume watermark so repair retries cleanly", async () => {
    const { db } = testDb();
    const stateDir = join(root, "retry-state");
    let available = false;
    let calls = 0;
    const fw = createWakeFlywheel({
      audio: memoryAudioStore(),
      config: {
        WAKE_MODEL_PATH: modelPath,
        WAKE_MODEL_THRESHOLD: undefined,
      },
      db,
      getLoadAvg1m: () => 1,
      platform: "darwin",
      runTrainer: () => {
        calls += 1;
        if (!available) {
          return Promise.resolve({
            missing: ["python:livekit.wakeword_train"],
            ok: false,
            status: "unavailable",
          });
        }
        return Promise.resolve({
          holdoutPositives: 16,
          ok: true,
          promotedSha: "d".repeat(64),
          requiredHoldoutPositives: 15,
          status: "promoted",
        });
      },
      stateDir,
    });

    const drifted = driftedAssessment();
    const first = await fw.tick(drifted);
    expect(first.outcome).toBe("unavailable");
    expect(first.lastWatermark).toBeNull();

    // Once repaired, the exact same drifted watermark retries and promotes.
    available = true;
    const second = await fw.tick(drifted);
    expect(calls).toBe(2);
    expect(second.outcome).toBe("promoted");
    expect(second.lastWatermark).not.toBeNull();
  });

  test("defaultPythonBin prefers wake-eval/.venv/bin/python over system python3", () => {
    const prevEnv = process.env.WAKE_RETRAIN_PYTHON;
    delete process.env.WAKE_RETRAIN_PYTHON;
    const venvDir = join(root, "venv-state", "wake-eval", ".venv", "bin");
    mkdirSync(venvDir, { recursive: true });
    const venvPy = join(venvDir, "python");
    writeFileSync(venvPy, "#!/bin/sh\n");
    try {
      expect(defaultPythonBin(join(root, "venv-state"), "darwin")).toBe(venvPy);
      const exe = join(
        root,
        "venv-state",
        "wake-eval",
        ".venv",
        "Scripts",
        "python.exe"
      );
      mkdirSync(join(exe, ".."), { recursive: true });
      writeFileSync(exe, "");
      expect(defaultPythonBin(join(root, "venv-state"), "win32")).toBe(exe);
    } finally {
      if (prevEnv !== undefined) {
        process.env.WAKE_RETRAIN_PYTHON = prevEnv;
      }
    }
  });

  test("python trainer counts distinct independent recordings, not raw WAV count", () => {
    const script = resolve(
      import.meta.dir,
      "../../../../scripts/voice/retrain-wake-model.py"
    );
    const pyState = join(root, "py-state");
    const wavDir = join(pyState, "in");
    mkdirSync(wavDir, { recursive: true });
    // 16 clips from ONE holdout recording jobId ("job-7") must count as exactly 1 distinct holdout recording, never 16.
    const manifest = [];
    for (let i = 0; i < 16; i++) {
      const wavPath = join(wavDir, `job-7_${2_000_000_000_000 + i * 3000}.wav`);
      writeFileSync(wavPath, new Uint8Array([0x52, 0x49, 0x46, 0x46]));
      manifest.push({
        captureStartMs: 2_000_000_000_000 + i * 3000,
        jobId: "job-7",
        kind: "fn",
        wavPath,
      });
    }
    const manifestPath = join(wavDir, "clips.json");
    writeFileSync(manifestPath, JSON.stringify(manifest));

    const res = spawnSync(
      "python3",
      [
        script,
        "--state-dir",
        pyState,
        "--active-model",
        modelPath,
        "--clips-manifest",
        manifestPath,
        "--threshold",
        "0.94",
        "--min-holdout",
        "15",
      ],
      { encoding: "utf-8" }
    );
    expect(res.status).toBe(0);
    const out = z
      .object({
        holdoutPositives: z.number(),
        ok: z.boolean(),
        requiredHoldoutPositives: z.number(),
        status: z.string(),
      })
      .parse(JSON.parse(res.stdout.trim()) as unknown);
    expect(out.ok).toBe(true);
    expect(out.status).toBe("holdout_collecting");
    expect(out.holdoutPositives).toBe(1);
    expect(out.requiredHoldoutPositives).toBe(15);
    expect(existsSync(join(pyState, "wake-eval", "flywheel-split.json"))).toBe(
      true
    );

    // After a newer --deployed-at cutoff, previously archived holdout clips no longer count.
    const postDeploy = spawnSync(
      "python3",
      [
        script,
        "--state-dir",
        pyState,
        "--active-model",
        modelPath,
        "--clips-manifest",
        manifestPath,
        "--threshold",
        "0.94",
        "--deployed-at",
        "2099-01-01T00:00:00Z",
        "--min-holdout",
        "15",
      ],
      { encoding: "utf-8" }
    );
    expect(postDeploy.status).toBe(0);
    const postOut = z
      .object({ holdoutPositives: z.number(), status: z.string() })
      .parse(JSON.parse(postDeploy.stdout.trim()) as unknown);
    expect(postOut.status).toBe("holdout_collecting");
    expect(postOut.holdoutPositives).toBe(0);
  });

  test("python trainer self-bootstraps train-config.yaml and requires offline public inputs instead of pendant_neg.npy", () => {
    const script = resolve(
      import.meta.dir,
      "../../../../scripts/voice/retrain-wake-model.py"
    );
    const freshState = join(root, "fresh-py-state");
    mkdirSync(freshState, { recursive: true });
    const pyCheck = spawnSync(
      "python3",
      [
        "-c",
        [
          "import importlib.util, json, pathlib, sys",
          "spec = importlib.util.spec_from_file_location('retrain', sys.argv[1])",
          "mod = importlib.util.module_from_spec(spec)",
          "spec.loader.exec_module(mod)",
          "state = pathlib.Path(sys.argv[2])",
          "model = pathlib.Path(sys.argv[3])",
          "cfg = mod.ensure_train_config(state / 'wake-eval')",
          "missing = mod.check_prerequisites(state, model, cache_dir=state / 'empty-cache')",
          "print(json.dumps({'cfgExists': cfg.exists(), 'cfgText': cfg.read_text('utf-8'), 'missing': missing}))",
        ].join("\n"),
        script,
        freshState,
        modelPath,
      ],
      {
        encoding: "utf-8",
        env: {
          ...process.env,
          HOME: freshState,
          LIVEKIT_WAKEWORD_ENCODERS: "",
          USERPROFILE: freshState,
        },
      }
    );
    expect(pyCheck.status).toBe(0);
    const result = z
      .object({
        cfgExists: z.boolean(),
        cfgText: z.string(),
        missing: z.array(z.string()),
      })
      .parse(JSON.parse(pyCheck.stdout.trim()) as unknown);
    expect(result.cfgExists).toBe(true);
    expect(result.cfgText).toContain('wakeword: "hey life"');
    expect(result.missing).not.toContain("dataset:pendant_neg.npy");
    expect(result.missing).not.toContain("config:train-config.yaml");
    expect(result.missing).not.toContain(`model:${modelPath.split("/").pop()}`);
    expect(
      UNPROVISIONED_MISSING.filter((p) => !result.missing.includes(p))
    ).toEqual([]);
  });

  test("unprovisioned computer keeps enrollment working and trainer handoff returns unavailable without training", async () => {
    const { db } = testDb();
    const stateDir = join(root, "unprovisioned-handoff");
    const holdoutPos = join(
      stateDir,
      "wake-eval",
      "flywheel-clips",
      "holdout",
      "pos"
    );
    mkdirSync(holdoutPos, { recursive: true });
    for (let i = 0; i < 15; i += 1) {
      writeFileSync(
        join(holdoutPos, `job-${i}_${2_000_000_000_000 + i * 3000}.wav`),
        new Uint8Array([0x52, 0x49, 0x46, 0x46])
      );
    }

    // Voice seed enrollment succeeds independently without offline training inputs.
    const saved = await saveWakeSeed(pendantOgg(5), {
      platform: "darwin",
      stateDir,
    });
    expect(saved).toEqual({ count: 1, state: "ready", target: 1 });

    const script = resolve(
      import.meta.dir,
      "../../../../scripts/voice/retrain-wake-model.py"
    );
    const prevHome = process.env.HOME;
    const prevEnc = process.env.LIVEKIT_WAKEWORD_ENCODERS;
    process.env.HOME = stateDir;
    delete process.env.LIVEKIT_WAKEWORD_ENCODERS;
    try {
      const fw = createWakeFlywheel({
        audio: memoryAudioStore(),
        config: { WAKE_MODEL_PATH: modelPath, WAKE_MODEL_THRESHOLD: undefined },
        db,
        getLoadAvg1m: () => 1,
        platform: "darwin",
        pythonBin: "python3",
        scriptPath: script,
        stateDir,
      });
      const res = await fw.tick(driftedAssessment());
      expect(res.outcome).toBe("unavailable");
      expect(res.lastWatermark).toBeNull();
      expect(
        UNPROVISIONED_MISSING.filter(
          (p) => !res.missingPrerequisites.includes(p)
        )
      ).toEqual([]);
    } finally {
      if (prevHome !== undefined) {
        process.env.HOME = prevHome;
      }
      if (prevEnc !== undefined) {
        process.env.LIVEKIT_WAKEWORD_ENCODERS = prevEnc;
      }
    }
  });
});
