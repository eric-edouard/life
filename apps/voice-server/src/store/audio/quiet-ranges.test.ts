import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import type { Turn, Word } from "@voice/db/schema";
import { conversations, quietRanges, sources } from "@voice/db/schema";
import { z } from "zod";

import {
  mapJob,
  OWNER_TOKEN,
  seedTranscript,
  testConfig,
  testDb,
} from "../../../test-support/testing";
import { createApp } from "../../app";
import { services } from "../../services";
import { textOf } from "../../transcribe/provider-transcript";
import { loadTurns } from "../../transcribe/transcript";
import { addQuietRange, quietForTurns } from "./quiet-ranges";

let env: Awaited<ReturnType<typeof testDb>>;
let app: ReturnType<typeof createApp>;

beforeAll(() => {
  env = testDb();
  app = createApp(
    services(testConfig("http://localhost:1"), env.db, {
      intelligence: null,
      search: null,
    })
  );
});
afterAll(() => {
  env.drop();
});
beforeEach(() => {
  env.reset();
});

const headers = (token: string) => ({
  Authorization: `Bearer ${token}`,
  "Content-Type": "application/json",
});
const start = Date.parse("2026-10-01T02:00:00Z");
const at = (ms: number) => new Date(start + ms).toISOString();

const post = (body: object, token = OWNER_TOKEN) =>
  app.request("/quiet-ranges", {
    body: JSON.stringify(body),
    headers: headers(token),
    method: "POST",
  });

const range = (from: number, to: number) => ({
  endedAt: at(to),
  id: randomUUID(),
  source: "playback",
  startedAt: at(from),
});

test("the phone posts its playback ranges with its device token and dictation source is refused", async () => {
  expect((await post(range(0, 1000), "nope")).status).toBe(401);
  expect((await post(range(0, 1000))).status).toBe(200);
  expect((await post({ ...range(0, 1000), source: "dictation" })).status).toBe(
    400
  );
  expect(
    (await post({ ...range(0, 1000), source: "com.FluidApp.app" })).status
  ).toBe(400);
});

test("a retried post is stored once and answers the same", async () => {
  const body = range(1000, 5000);
  const first = await post(body);
  const again = await post({ ...body, endedAt: at(9000) });
  expect(await again.json()).toEqual(await first.json());
  const rows = env.db.$client.query("select id from quiet_ranges").all();
  expect(rows.length).toBe(1);
});

test("a skipped stretch marks the Pendant's grouping dirty; playback doesn't", () => {
  env.db.insert(sources).values({ id: "dev1" }).run();
  const dirty = () => env.db.select().from(sources).all()[0]?.dirtyFrom ?? null;
  addQuietRange(env.db, range(1000, 5000));
  expect(dirty()).toBeNull();
  addQuietRange(env.db, {
    ...range(6000, 9000),
    source: "com.apple.dictation",
  });
  expect(dirty()).not.toBeNull();
});

test("a range that ends first or lasts over 11 minutes is refused", async () => {
  expect((await post(range(5000, 1000))).status).toBe(400);
  expect((await post(range(0, 12 * 60_000))).status).toBe(400);
});

test("the feed carries playback quiet ranges without isPhoneDictation and omits retired dictation rows", async () => {
  const body = range(2000, 9000);
  const legacyId = randomUUID();
  await post(body);
  env.db
    .insert(quietRanges)
    .values({
      endedAt: new Date(at(12_000)),
      id: legacyId,
      source: "dictation",
      startedAt: new Date(at(10_000)),
    })
    .run();
  const res = await app.request("/changes", { headers: headers(OWNER_TOKEN) });
  const feed = z
    .object({ quietRanges: z.array(z.record(z.string(), z.unknown())) })
    .parse(await res.json());
  expect(feed.quietRanges).toEqual([
    {
      endedAt: body.endedAt,
      id: body.id,
      startedAt: body.startedAt,
    },
  ]);
});

const word = (
  text: string,
  from: number,
  to: number,
  speaker: string,
  spacing = " "
) =>
  ({
    end: to,
    logprob: null,
    spacing,
    speakerId: speaker,
    start: from,
    text,
  }) satisfies Word;
const turnOf = (words: Word[]): Turn => ({
  end: words.at(-1)?.end ?? 0,
  speakerId: words[0]?.speakerId ?? null,
  start: words[0]?.start ?? 0,
  text: textOf(words),
});
// Thai with split tokens: a token per letter cluster, unspaced, "สี่วัน อ๋อ".
const thai = ["สี่", "วั", "น", " อ๋", "อ"].map((text, i) =>
  word(
    text.trim(),
    16 + i,
    16.5 + i,
    "speaker_1",
    text.startsWith(" ") ? " " : ""
  )
);

// A conversation's words as every reader gets them: speaker and kept text, one turn a line.
const transcript = (id: string) =>
  `${loadTurns(env.db, id)
    ?.turns.map((t) => `${t.speaker}: ${t.text}`)
    .join("\n")}\n`;

test("words inside a quiet range are hidden from fetch; a turn left empty goes", async () => {
  const lines = [
    [
      word("Call", 0, 0.5, "speaker_0"),
      word("the", 0.6, 1, "speaker_0"),
      word("plumber", 1.1, 1.8, "speaker_0"),
      word("about", 2.5, 3, "speaker_0"),
      word("Monday", 3.2, 4, "speaker_0"),
    ],
    [
      word("Write", 5, 5.5, "speaker_1"),
      word("to", 5.6, 6, "speaker_1"),
      word("Anna", 6.2, 9, "speaker_1"),
    ],
    [
      word("Sounds", 12, 12.5, "speaker_0"),
      word("good", 12.6, 14, "speaker_0"),
    ],
    thai,
  ];
  const id = randomUUID();
  const jobId = seedTranscript(env.db, lines.map(turnOf), lines.flat());
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(start + 600_000),
      captureStartedAt: new Date(start),
      id,
    })
    .run();
  mapJob(env.db, jobId, [[start, start + 600_000]]);
  expect(transcript(id)).toContain("Anna");

  await post(range(2200, 10_000));
  const text = transcript(id);
  expect(text).toContain("Speaker 1: Call the plumber\n");
  expect(text).not.toContain("Monday");
  expect(text).not.toContain("Anna");
  expect(text).toContain("Speaker 1: Sounds good");
  expect(text).toContain("Speaker 2: สี่วัน อ๋อ");

  // A cut through a Thai turn keeps the provider's spacing: no space between letters.
  await post(range(16_900, 18_100));
  expect(transcript(id)).toContain("Speaker 2: สี่ อ๋อ\n");
});

// One long page of the feed read every range for every word, took over a minute, and its reader gave up each time.
test("feed-page-many-quiet-ranges: a turn reads only the ranges over it, overlapping ones as one", () => {
  const minute = (n: number) => n * 60_000;
  const add = (from: number, to: number) =>
    addQuietRange(env.db, {
      endedAt: at(to),
      id: randomUUID(),
      source: "playback",
      startedAt: at(from),
    });
  for (const n of [9, 2, 7, 0, 5]) {
    add(minute(n), minute(n) + 10_000);
  }
  // Around minute 5's: one overlaps its end, one sits inside, one starts where the last ends.
  add(minute(5) + 5000, minute(5) + 20_000);
  add(minute(5) + 1000, minute(5) + 2000);
  add(minute(5) + 20_000, minute(5) + 25_000);
  const jobId = randomUUID();
  const turn = ([from, to]: readonly [number, number]) => ({
    endAt: new Date(start + to),
    jobId,
    startAt: new Date(start + from),
  });
  const spans = [
    [minute(5) + 22_000, minute(5) + 30_000],
    [minute(3), minute(4)],
    // Ends on the instant a range starts: a word without length can sit there.
    [minute(1), minute(2)],
    // Starts on the instant a range ends: nothing of it is hidden.
    [minute(7) + 10_000, minute(8)],
    [0, minute(9)],
  ] as const;
  const quiet = quietForTurns(env.db, spans.map(turn));
  expect(
    spans.map((span) =>
      quiet(turn(span)).map(([a, b]) => [a - start, b - start])
    )
  ).toEqual([
    [[minute(5), minute(5) + 25_000]],
    [],
    [[minute(2), minute(2) + 10_000]],
    [],
    [
      [0, 10_000],
      [minute(2), minute(2) + 10_000],
      [minute(5), minute(5) + 25_000],
      [minute(7), minute(7) + 10_000],
      [minute(9), minute(9) + 10_000],
    ],
  ]);
});
