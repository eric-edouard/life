import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { setSettings, settings } from "../../core/settings";
import { Unit } from "../../records/unit";
import { apply } from "../../sources/voice-server/voice-server-feed";
import { buildIndex } from "../../test-data/build-index";
import { unit as voiceUnit } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
} from "../../test-data/store-fixtures";
import { findRef, readsOnce } from "../lookups/find-refs";
import { readFetch } from "../lookups/words";
import { parseRef } from "../refs/refs";
import { INDEX, UNITS } from "../store/memory-paths";
import { day as readDay } from "./read-day";

// On-demand lookback for live Hey Life asks: fetch by conversation ID with at/until before daily units exist
// (including across midnight, pending transcripts, dictation/retired/hidden exclusions), plus read_day for processed history.

const server = voiceServer({
  "/transcription-jobs/job-midnight/transcript": () => ({
    turns: [
      {
        captureTiming: {
          at: "2026-12-21T23:58:00.000Z",
          text: "Sam proposed Tuesday delivery",
          words: [
            [0, 500, 4],
            [600, 1200, 9],
            [1300, 2000, 8],
            [2100, 2800, 8],
          ],
        },
        speakerId: "speaker_1",
        text: "Sam proposed Tuesday delivery",
      },
      {
        captureTiming: {
          at: "2026-12-22T00:00:20.000Z",
          text: "Sounds good before the wake",
          words: [
            [0, 500, 7],
            [600, 1100, 5],
            [1200, 1800, 7],
            [1900, 2200, 4],
            [2300, 2800, 4],
          ],
        },
        speakerId: "speaker_0",
        text: "Sounds good before the wake",
      },
      {
        captureTiming: {
          at: "2026-12-22T00:02:00.000Z",
          text: "After the wake window",
          words: [
            [0, 500, 6],
            [600, 900, 4],
            [1000, 1500, 5],
            [1600, 2200, 6],
          ],
        },
        speakerId: "speaker_0",
        text: "After the wake window",
      },
    ],
  }),
  "/transcription-jobs/job-dictation/transcript": () => ({
    turns: [
      {
        captureTiming: {
          at: "2026-12-22T00:00:10.000Z",
          text: "Private dictated draft",
          words: [[0, 2000, 22]],
        },
        speakerId: "speaker_0",
        text: "Private dictated draft",
      },
    ],
  }),
});

const prevSources = settings().sources;
beforeAll(() => setSettings({ sources: [...prevSources, "voice"] }));
afterAll(() => {
  setSettings({ memory: null, sources: prevSources });
  server.close();
});

const openLookbackStore = () => {
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [
        conversation("conv-midnight", {
          endAt: "2026-12-22T00:02:30.000Z",
          startAt: "2026-12-21T23:58:00.000Z",
        }),
        conversation("conv-pending", {
          endAt: "2026-12-22T00:00:55.000Z",
          startAt: "2026-12-22T00:00:10.000Z",
          state: "transcribing",
        }),
        conversation("conv-dictation", {
          endAt: "2026-12-22T00:00:40.000Z",
          kind: "dictation",
          startAt: "2026-12-22T00:00:10.000Z",
        }),
        conversation("conv-retired", {
          endAt: "2026-12-22T00:00:40.000Z",
          retired: { successorId: "conv-midnight" },
          startAt: "2026-12-22T00:00:10.000Z",
        }),
      ],
      turns: [
        {
          ...turnFixture(
            0,
            "2026-12-21T23:58:00.000Z",
            null,
            "Sam",
            "conv-midnight"
          ),
          endAt: "2026-12-21T23:58:05.000Z",
          jobId: "job-midnight",
        },
        {
          ...turnFixture(
            1,
            "2026-12-22T00:00:20.000Z",
            null,
            null,
            "conv-midnight",
            true
          ),
          endAt: "2026-12-22T00:00:25.000Z",
          jobId: "job-midnight",
        },
        {
          ...turnFixture(
            2,
            "2026-12-22T00:02:00.000Z",
            null,
            null,
            "conv-midnight",
            true
          ),
          endAt: "2026-12-22T00:02:05.000Z",
          jobId: "job-midnight",
        },
        {
          ...turnFixture(
            0,
            "2026-12-22T00:00:10.000Z",
            null,
            null,
            "conv-dictation",
            true
          ),
          endAt: "2026-12-22T00:00:15.000Z",
          jobId: "job-dictation",
        },
        {
          ...turnFixture(
            0,
            "2026-12-22T00:00:10.000Z",
            null,
            null,
            "conv-retired",
            true
          ),
          endAt: "2026-12-22T00:00:15.000Z",
          jobId: "job-dictation",
        },
      ],
    })
  );
  return store;
};

test("fetch by conversation ID with at/until works before any daily unit exists, including across midnight", async () => {
  const cut = await readFetch(
    "conv-midnight",
    undefined,
    200,
    openLookbackStore,
    {
      at: "2026-12-21T23:55:00.000Z",
      until: "2026-12-22T00:01:00.000Z",
    }
  );
  expect(cut).toContain("Sam proposed Tuesday delivery");
  expect(cut).toContain("Sounds good before the wake");
  expect(cut).not.toContain("After the wake window");
});

test("fetch reports pending transcripts truthfully and excludes dictation, retired and hidden voice recordings", async () => {
  const pending = await readFetch(
    "conv-pending",
    undefined,
    200,
    openLookbackStore,
    { until: "2026-12-22T00:01:00.000Z" }
  );
  expect(pending).toContain("transcript pending");

  const dictation = await readFetch(
    "conv-dictation",
    undefined,
    200,
    openLookbackStore
  );
  expect(dictation).toContain("(nothing found)");
  expect(dictation).not.toContain("Private dictated draft");

  const retired = await readFetch(
    "conv-retired",
    undefined,
    200,
    openLookbackStore
  );
  expect(retired).toContain("(nothing found)");
  expect(retired).not.toContain("Private dictated draft");

  const ref = parseRef("conv-dictation");
  if ("error" in ref) {
    throw new Error(ref.error);
  }
  expect(await findRef(ref, readsOnce(), openLookbackStore)).toMatchObject({
    found: false,
  });

  setSettings({ memory: { hiddenSources: ["voice"] } });
  try {
    const hidden = await readFetch(
      "conv-midnight",
      undefined,
      200,
      openLookbackStore,
      { until: "2026-12-22T00:01:00.000Z" }
    );
    expect(hidden).toContain("hidden");
    expect(hidden).not.toContain("Tuesday delivery");
  } finally {
    setSettings({ memory: null });
  }
});

test("read_day exposes already-processed voice units on both sides of a midnight split and respects hiddenSources", async () => {
  const day1 = "2031-03-14";
  const day2 = "2031-03-15";
  const path1 = join(UNITS, `${day1}.jsonl`);
  const path2 = join(UNITS, `${day2}.jsonl`);
  rmSync(path1, { force: true });
  rmSync(path2, { force: true });
  const u1 = voiceUnit({
    date: day1,
    end: `${day1}T23:59:59.000Z`,
    id: "unit_1111111111aa",
    key: "conv-midnight",
    source: "voice",
    start: `${day1}T23:58:00.000Z`,
    title: "Conversation at 23:58 with Sam",
  });
  const u2 = voiceUnit({
    date: day2,
    end: `${day2}T00:02:30.000Z`,
    id: "unit_2222222222bb",
    key: "conv-midnight",
    source: "voice",
    start: `${day2}T00:00:20.000Z`,
    title: "Conversation at 00:00 with Sam",
  });
  appendJsonl(path1, Unit, [u1]);
  appendJsonl(path2, Unit, [u2]);
  buildIndex(
    [],
    INDEX,
    {
      corrections: [],
      live: new Set(),
      retired: new Map(),
      standing: new Map(),
    },
    [{ unit: u1 }, { unit: u2 }]
  );
  try {
    expect(await readDay(day1)).toContain("unit_1111111111aa");
    expect(await readDay(day2)).toContain("unit_2222222222bb");
    setSettings({ memory: { hiddenSources: ["voice"] } });
    expect(await readDay(day1)).not.toContain("unit_1111111111aa");
    expect(await readDay(day2)).not.toContain("unit_2222222222bb");
  } finally {
    setSettings({ memory: null });
    rmSync(path1, { force: true });
    rmSync(path2, { force: true });
    rmSync(INDEX, { force: true });
  }
});
