import { describe, expect, test } from "bun:test";

import type { JobMap } from "@voice/db/schema";

import { conversationTurnAudio, preparedMillisOf } from "./transcript";

const JOB = "00000000-0000-0000-0000-000000000001";
const BASE = Date.parse("2026-10-14T10:00:00.000Z");

// Two kept speech segments separated by a 5 s silence gap in capture time, 500 ms separator in prepared audio:
// Seg 0: [BASE+0, BASE+2000] -> prepared [0, 2000]
// Seg 1: [BASE+7000, BASE+10000] -> prepared [2500, 5500]
const MULTI_SEG_MAP: JobMap = {
  segments: [
    [BASE, BASE + 2000],
    [BASE + 7000, BASE + 10_000],
  ],
  separatorMs: 500,
};

describe("preparedMillisOf", () => {
  test("maps inside segments, exact segment ends, and clamps silence gaps by edge", () => {
    expect(preparedMillisOf(MULTI_SEG_MAP, BASE, "start")).toBe(0);
    // Exact segment end (inclusive): keptAt would return null here.
    expect(preparedMillisOf(MULTI_SEG_MAP, BASE + 2000, "end")).toBe(2000);
    // Silence gap between seg 0 and seg 1: start clamps forward to seg 1, end clamps back to seg 0.
    expect(preparedMillisOf(MULTI_SEG_MAP, BASE + 4000, "start")).toBe(2500);
    expect(preparedMillisOf(MULTI_SEG_MAP, BASE + 4000, "end")).toBe(2000);
    // Second segment inclusive end.
    expect(preparedMillisOf(MULTI_SEG_MAP, BASE + 10_000, "end")).toBe(5500);
    // Empty segments returns null.
    expect(
      preparedMillisOf({ segments: [], separatorMs: 500 }, BASE, "start")
    ).toBeNull();
  });
});

describe("conversationTurnAudio", () => {
  test("maps multi-segment turns including exact segment-end boundaries while preserving UTF-16 length sum", () => {
    const words = [
      { end: BASE + 1000, spacing: "", start: BASE + 500, text: "Hello" },
      { end: BASE + 2000, spacing: " ", start: BASE + 1200, text: "world" },
      { end: BASE + 8000, spacing: " ", start: BASE + 7100, text: "again" },
    ];
    const text = "Hello world again";
    const result = conversationTurnAudio(
      {
        endSeconds: (BASE + 8000) / 1000,
        ref: {
          capturedAt: new Date(BASE + 500).toISOString(),
          jobId: JOB,
          turnIndex: 0,
        },
        startSeconds: (BASE + 500) / 1000,
        words,
      },
      MULTI_SEG_MAP
    );

    expect(result.audio).toEqual({ end: 3.5, jobId: JOB, start: 0.5 });
    expect(result.words).toEqual([
      [0, 500, 5],
      [700, 1500, 6],
      [2100, 3000, 6],
    ]);
    // Sum of UTF-16 lengths MUST equal text.length (required by iOS TimedWords and Android VoiceNoteLogic).
    expect(result.words.reduce((sum, w) => sum + w[2], 0)).toBe(text.length);
  });

  test("returns audio: null and words: [] when audio is not kept (map is null)", () => {
    const result = conversationTurnAudio(
      {
        endSeconds: (BASE + 2000) / 1000,
        ref: {
          capturedAt: new Date(BASE).toISOString(),
          jobId: JOB,
          turnIndex: 0,
        },
        startSeconds: BASE / 1000,
        words: [{ end: BASE + 1000, spacing: "", start: BASE, text: "Hello" }],
      },
      null
    );
    expect(result).toEqual({ audio: null, words: [] });
  });

  test("returns audio span with words: [] when turn has no word timings", () => {
    const result = conversationTurnAudio(
      {
        endSeconds: (BASE + 2000) / 1000,
        ref: {
          capturedAt: new Date(BASE).toISOString(),
          jobId: JOB,
          turnIndex: 0,
        },
        startSeconds: BASE / 1000,
        words: [],
      },
      MULTI_SEG_MAP
    );
    expect(result).toEqual({
      audio: { end: 2, jobId: JOB, start: 0 },
      words: [],
    });
  });
});
