import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import {
  people,
  quietRanges,
  speakerAssignments,
  transcriptionJobs,
  transcripts,
  turns,
} from "@voice/db/schema";

import { testDb } from "../../test-support/testing";
import { storeAppEvent } from "../store/index";
import { assessWakeDrift } from "./drift";
import { poissonLower90, wilsonUpper90 } from "./drift-stats";

const dir = mkdtempSync(join(tmpdir(), "wake-drift-test-"));
const modelBytes = new Uint8Array([0x08, 0x09, 0x0a, 0x0b, 0xde, 0xad]);
const modelPath = join(dir, "lk_priv_all51.onnx");
writeFileSync(modelPath, modelBytes);
const modelSha = sha256Hex(modelBytes);

afterAll(() => {
  rmSync(dir, { force: true, recursive: true });
});

const config = {
  WAKE_MODEL_PATH: modelPath,
  WAKE_MODEL_THRESHOLD: undefined,
};

function seedOwnerAndOther(db: Db) {
  const ownerId = crypto.randomUUID();
  const otherId = crypto.randomUUID();
  db.insert(people)
    .values([
      { id: ownerId, isOwner: true, name: "Owner" },
      { id: otherId, isOwner: false, name: "Guest" },
    ])
    .run();
  return { otherId, ownerId };
}

function addCoverage(
  db: Db,
  startMs: number,
  endMs: number,
  dropped = 0,
  sha = modelSha
) {
  storeAppEvent(db, {
    at: new Date(endMs).toISOString(),
    fields: {
      dropped: String(dropped),
      end_ms: String(endMs),
      sha,
      start_ms: String(startMs),
      threshold: "0.940",
    },
    id: crypto.randomUUID(),
    name: "hey_life.shadow.health",
  });
}

function addCandidate(db: Db, startMs: number, endMs: number, sha = modelSha) {
  storeAppEvent(db, {
    at: new Date(endMs).toISOString(),
    fields: {
      end_ms: String(endMs),
      score: "0.9600",
      sha,
      start_ms: String(startMs),
      threshold: "0.940",
    },
    id: crypto.randomUUID(),
    name: "hey_life.shadow.candidate",
  });
}

function addSettledJobWithTurn(
  db: Db,
  opts: {
    captureEndMs: number;
    captureStartMs: number;
    personId: string | null;
    text: string;
    turnEndMs: number;
    turnStartMs: number;
  }
) {
  const jobId = crypto.randomUUID();
  const completedAt = new Date(opts.captureEndMs + 5000);
  db.insert(transcriptionJobs)
    .values({
      audioSha256: crypto.randomUUID().replaceAll("-", "").padEnd(64, "0"),
      billableSeconds: 10,
      captureEnd: new Date(opts.captureEndMs),
      captureStart: new Date(opts.captureStartMs),
      completedAt,
      id: jobId,
      objectKey: `audio/${jobId}.ogg`,
      preparedDurationSeconds: 10,
      settings: { keyterms: [], languageCode: null, numSpeakers: null },
      settingsHash: "h1",
      sourceId: "src-1",
      state: "completed",
    })
    .run();

  const words = opts.text.split(" ").map((word, idx) => ({
    end: opts.turnStartMs + (idx + 1) * 500,
    logprob: null,
    speakerId: "S1",
    spacing: idx === 0 ? "" : " ",
    start: opts.turnStartMs + idx * 500,
    text: word,
  }));
  db.insert(transcripts)
    .values({
      jobId,
      languageCode: "en",
      parsed: { languageCode: "en", languageProbability: 1, turns: [], words },
      parserVersion: 1,
      raw: {},
    })
    .run();

  db.insert(turns)
    .values({
      endAt: new Date(opts.turnEndMs),
      jobId,
      language: "en",
      speakerLabel: "S1",
      startAt: new Date(opts.turnStartMs),
      text: opts.text,
      turnIndex: 0,
      words,
    })
    .run();

  if (opts.personId !== "") {
    db.insert(speakerAssignments)
      .values({
        jobId,
        personId: opts.personId,
        source: "recognized",
        speakerLabel: "S1",
        status: "person",
      })
      .run();
  }
  return jobId;
}

describe("assessWakeDrift", () => {
  test("coverage gating: uncovered greetings and dropped windows never count as FN", () => {
    const { db } = testDb();
    const { ownerId } = seedOwnerAndOther(db);
    const base = Date.now() - 3 * 3_600_000;

    // Zero-drop coverage covers [base, base + 60_000] and [base + 63_000, base + 90_000] (a 3 s outage gap).
    addCoverage(db, base, base + 60_000, 0);
    addCoverage(db, base + 63_000, base + 90_000, 0);
    // Dropped-page window [base + 120_000, base + 180_000] must NOT count as coverage.
    addCoverage(db, base + 120_000, base + 180_000, 2);

    // Owner greeting inside the 3 s outage gap -> uncovered, NOT fn.
    addSettledJobWithTurn(db, {
      captureEndMs: base + 65_000,
      captureStartMs: base + 58_000,
      personId: ownerId,
      text: "Hey Life are you there",
      turnEndMs: base + 62_500,
      turnStartMs: base + 61_000,
    });

    // Owner greeting inside dropped window -> uncovered, NOT fn.
    addSettledJobWithTurn(db, {
      captureEndMs: base + 160_000,
      captureStartMs: base + 140_000,
      personId: ownerId,
      text: "Hey Life what time is it",
      turnEndMs: base + 150_000,
      turnStartMs: base + 145_000,
    });

    const result = assessWakeDrift(db, config);
    expect(result.status.status).toBe("collecting");
    expect(result.status.window.fn).toBe(0);
    expect(result.status.window.uncovered).toBe(2);
    expect(result.status.phoneModelSha).toBe(modelSha);
  });

  test("uncertainty gating: unnamed speaker, quiet range, and unsettled spans become ambiguous, never FP", () => {
    const { db } = testDb();
    const { otherId } = seedOwnerAndOther(db);
    const base = Date.now() - 3 * 3_600_000;

    addCoverage(db, base, base + 600_000, 0);

    // 1) Candidate near unnamed speaker -> ambiguous
    addSettledJobWithTurn(db, {
      captureEndMs: base + 30_000,
      captureStartMs: base + 10_000,
      personId: null,
      text: "something unclear",
      turnEndMs: base + 22_000,
      turnStartMs: base + 18_000,
    });
    addCandidate(db, base + 19_000, base + 20_500);

    // 2) Candidate inside quiet range -> ambiguous
    addSettledJobWithTurn(db, {
      captureEndMs: base + 130_000,
      captureStartMs: base + 110_000,
      personId: otherId,
      text: "random chat",
      turnEndMs: base + 122_000,
      turnStartMs: base + 118_000,
    });
    db.insert(quietRanges)
      .values({
        endedAt: new Date(base + 125_000),
        id: crypto.randomUUID(),
        source: "playback",
        startedAt: new Date(base + 115_000),
      })
      .run();
    addCandidate(db, base + 119_000, base + 120_500);

    // 3) Candidate with no settled job covering it -> ambiguous
    addCandidate(db, base + 250_000, base + 251_500);

    // 4) Settled, attributed, non-quiet, non-wake speech -> clean FP
    addSettledJobWithTurn(db, {
      captureEndMs: base + 330_000,
      captureStartMs: base + 310_000,
      personId: otherId,
      text: "walking down the street",
      turnEndMs: base + 322_000,
      turnStartMs: base + 318_000,
    });
    addCandidate(db, base + 319_000, base + 320_500);

    const result = assessWakeDrift(db, config);
    expect(result.status.window.fp).toBe(1);
    expect(result.status.window.ambiguous).toBe(3);
    expect(result.examples.fp).toHaveLength(1);
  });

  test("triggers recall drift only with sufficient covered positives and statistical margin", () => {
    const { db } = testDb();
    const { ownerId } = seedOwnerAndOther(db);
    const base = Date.now() - 12 * 3_600_000;

    // 10 hours of zero-drop coverage.
    addCoverage(db, base, base + 10 * 3_600_000, 0);

    // 14 covered owner greetings: 8 caught (TP) + 6 missed (FN) -> 57% recall (90% UB ~0.76 < 0.87).
    for (let i = 0; i < 14; i++) {
      const t = base + (i + 1) * 60_000;
      addSettledJobWithTurn(db, {
        captureEndMs: t + 10_000,
        captureStartMs: t - 5000,
        personId: ownerId,
        text: "Hey Life check my calendar",
        turnEndMs: t + 4000,
        turnStartMs: t,
      });
      if (i < 8) {
        addCandidate(db, t - 200, t + 1300);
      }
    }

    const result = assessWakeDrift(db, config);
    expect(result.status.status).toBe("drifted");
    expect(result.status.window.tp).toBe(8);
    expect(result.status.window.fn).toBe(6);
    expect(result.status.window.recallUpperBound).toBeLessThan(0.87);
    expect(result.examples.fn).toHaveLength(6);
  });

  test("triggers FA/h drift when false alarms exceed baseline over sufficient covered hours", () => {
    const { db } = testDb();
    const { otherId } = seedOwnerAndOther(db);
    const base = Date.now() - 12 * 3_600_000;

    addCoverage(db, base, base + 10 * 3_600_000, 0);

    // 12 clean FPs in 10 covered hours -> 1.20/h (90% LB ~0.63 > 0.35 * 1.5 = 0.525).
    for (let i = 0; i < 12; i++) {
      const t = base + (i + 1) * 600_000;
      addSettledJobWithTurn(db, {
        captureEndMs: t + 10_000,
        captureStartMs: t - 5000,
        personId: otherId,
        text: "nice weather today",
        turnEndMs: t + 4000,
        turnStartMs: t,
      });
      addCandidate(db, t, t + 1500);
    }

    const result = assessWakeDrift(db, config);
    expect(result.status.status).toBe("drifted");
    expect(result.status.window.fp).toBe(12);
    expect(result.status.window.faPerHour).toBe(1.2);
    expect(result.status.window.faLowerBound).toBeGreaterThan(0.525);
  });

  test("quiet candidate on turnless job is ambiguous, and other-threshold telemetry is ignored", () => {
    const { db } = testDb();
    seedOwnerAndOther(db);
    const base = Date.now() - 3 * 3_600_000;

    // Active threshold is 0.94; old 0.90 coverage + candidate must be ignored.
    storeAppEvent(db, {
      at: new Date(base + 30_000).toISOString(),
      fields: {
        dropped: "0",
        end_ms: String(base + 30_000),
        sha: modelSha,
        start_ms: String(base),
        threshold: "0.900",
      },
      id: crypto.randomUUID(),
      name: "hey_life.shadow.health",
    });
    storeAppEvent(db, {
      at: new Date(base + 15_000).toISOString(),
      fields: {
        end_ms: String(base + 15_000),
        score: "0.9100",
        sha: modelSha,
        start_ms: String(base + 13_500),
        threshold: "0.900",
      },
      id: crypto.randomUUID(),
      name: "hey_life.shadow.candidate",
    });

    // Current threshold 0.94 coverage covering a turnless completed job inside a quiet range.
    addCoverage(db, base + 100_000, base + 200_000, 0);
    const jobId = crypto.randomUUID();
    db.insert(transcriptionJobs)
      .values({
        audioSha256: crypto.randomUUID().replaceAll("-", "").padEnd(64, "0"),
        billableSeconds: 10,
        captureEnd: new Date(base + 160_000),
        captureStart: new Date(base + 140_000),
        completedAt: new Date(base + 165_000),
        id: jobId,
        objectKey: `audio/${jobId}.ogg`,
        preparedDurationSeconds: 10,
        settings: { keyterms: [], languageCode: null, numSpeakers: null },
        settingsHash: "h1",
        sourceId: "src-1",
        state: "completed",
      })
      .run();
    db.insert(quietRanges)
      .values({
        endedAt: new Date(base + 155_000),
        id: crypto.randomUUID(),
        source: "playback",
        startedAt: new Date(base + 145_000),
      })
      .run();
    addCandidate(db, base + 148_000, base + 149_500);

    const result = assessWakeDrift(db, config);
    expect(result.status.window.fp).toBe(0);
    expect(result.status.window.ambiguous).toBe(1);
    expect(result.status.window.coveredHours).toBeCloseTo(100 / 3600, 2);
  });

  test("statistical helper bounds sanity", () => {
    expect(wilsonUpper90(0, 0)).toBeNull();
    expect(wilsonUpper90(12, 12)).toBe(1);
    expect(poissonLower90(0, 10)).toBe(0);
    expect(poissonLower90(10, 0)).toBeNull();
  });
});
