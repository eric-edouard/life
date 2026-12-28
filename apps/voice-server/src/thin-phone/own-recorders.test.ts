// Several Omis under one Life (`isOwnRecorder`): each Android phone's Omi is a source of its own, and nothing one heard
// costs the other a word.
import { expect, test } from "bun:test";

import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import {
  conversationJobs,
  conversations,
  transcriptionJobs,
} from "@voice/db/schema";
import { eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { archiveHealth } from "../backup/archive-health";
import { cut } from "../cut/cutter";
import { anchorOf, groupSource } from "../cut/grouping";
import { feed } from "../reads/feed";
import type { AudioStore } from "../store/audio-store";
import { pageProcessingBench } from "../test-support/page-processing-bench";
import { turn } from "../test-support/recognize-fixture";
import { storeTranscript } from "../test-support/testing";
import { priceAdmission } from "../transcribe/mai-pricing";
import { rebuildTurns } from "../transcribe/turns";
import { storePages } from "./pages";

const bench = await pageProcessingBench();
const { db } = bench;
const Expected = z.object({
  pieces: z.tuple([z.object({ start: z.number() })]).rest(z.unknown()),
});
const START = Expected.parse(bench.expected).pieces[0].start;
const SHARED = "android-omi";
const ONE = "android-omi-c0ffee000001";
const TWO = "android-omi-c0ffee000002";
const RECORD = 444;

/** The bench's recording, `seconds` later. Another Omi hears the room its own way: its packets are the first's, one record on. */
function recording(seconds: number, isOther = false) {
  const bytes = bench.restamped(START, 0, seconds * 1000);
  if (!isOther) {
    return bytes;
  }
  const other = new Uint8Array(bytes);
  const stamp = 4;
  for (let at = 0; at + RECORD < bytes.length; at += RECORD) {
    other.set(bytes.subarray(at + RECORD + stamp, at + 2 * RECORD), at + stamp);
  }
  return other;
}
const RECORDS = recording(0).length / RECORD;

function world() {
  const { at, audio, pages } = bench.setup();
  async function upload(
    source: string,
    bytes: Uint8Array,
    first = 0,
    last = RECORDS
  ) {
    const part = bytes.subarray(first * RECORD, last * RECORD);
    const metadata = {
      codec: "omi" as const,
      pages: Array.from({ length: last - first }, (_, i) => ({
        index: first + i,
        length: RECORD,
      })),
      sha256: sha256Hex(part),
    };
    expect(
      await storePages(db, audio as AudioStore, source, first, metadata, part)
    ).toHaveProperty("highestPage");
  }
  async function copy(
    source: string,
    bytes: Uint8Array,
    first = 0,
    last = RECORDS
  ) {
    await upload(source, bytes, first, last);
    // Ten quiet minutes: all of it is cut, sent and heard.
    for (let i = 0; i < 3; i += 1) {
      at.clock += 11 * 60_000;
      await pages.run();
      await cut(db, audio, at.clock, priceAdmission);
    }
    for (const job of jobsOf(source).filter((j) => j.state !== "completed")) {
      db.update(transcriptionJobs)
        .set({ completedAt: new Date(at.clock), state: "completed" })
        .where(eq(transcriptionJobs.id, job.id))
        .run();
      storeTranscript(db, job.id, [
        { ...turn("speaker_0", 1, 3), text: "Nora has the plan." },
      ]);
      rebuildTurns(db, job.id);
    }
    groupSource(db, source);
  }
  return { at, copy, pages, upload };
}
const jobsOf = (source: string) =>
  db
    .select()
    .from(transcriptionJobs)
    .where(eq(transcriptionJobs.sourceId, source))
    .all();
const heardSeconds = (source: string) =>
  jobsOf(source)
    .flatMap((j) => j.map?.segments ?? [])
    .reduce((sum, [from, to]) => sum + to - from, 0) / 1000;
const live = () =>
  db.select().from(conversations).where(isNull(conversations.retiredAt)).all();

async function alone(bytes: Uint8Array, first = 0) {
  await world().copy(ONE, bytes, first);
  const seconds = heardSeconds(ONE);
  bench.reset();
  expect(seconds).toBeGreaterThan(5);
  return seconds;
}

test.each([7, 0, -7])(
  "two Omis in one room, the second %d s from the first and heard after it: each is transcribed whole, in its own conversation",
  async (shift) => {
    const second = recording(shift, true);
    const [first, whole] = [await alone(recording(0)), await alone(second)];
    const { copy } = world();
    await copy(ONE, recording(0));
    await copy(TWO, second);
    expect([heardSeconds(ONE), heardSeconds(TWO)]).toEqual([first, whole]);

    const { turns } = feed(db, 0);
    const sourceOf = new Map(live().map((c) => [c.id, c.sourceId]));
    const jobs = [ONE, TWO].flatMap((s) => jobsOf(s));
    expect(turns).toHaveLength(jobs.length);
    for (const t of turns) {
      expect(sourceOf.get(t.conversationId ?? "")).toBe(
        jobs.find((j) => j.id === t.jobId)?.sourceId
      );
    }
    const held = db.select().from(conversationJobs).all();
    expect(held).toHaveLength(jobs.length);
    for (const h of held) {
      expect(jobs.find((j) => j.id === h.jobId)?.sourceId).toBe(
        sourceOf.get(h.conversationId) ?? ""
      );
    }
    expect(archiveHealth(db)).toMatchObject({ overlaps: 0, strayTurns: 0 });
  }
);

test("two Omis that begin on the same millisecond keep two conversations", async () => {
  const { copy } = world();
  await copy(ONE, recording(0));
  await copy(TWO, recording(0, true));
  const [one, two] = [ONE, TWO].map((s) =>
    live().filter((c) => c.sourceId === s)
  );
  expect(one).toHaveLength(1);
  expect(two).toHaveLength(1);
  expect(one?.[0]?.id).not.toBe(two?.[0]?.id);
  expect(anchorOf(one?.[0]?.id ?? "")).toBe(anchorOf(two?.[0]?.id ?? "") ?? 0);
  // Ids are read by models: never the Omi's address.
  expect(one?.[0]?.id).not.toContain("c0ffee");
});

test.each([
  ["what follows goes to the new source", 60],
  ["the ring is read again from its start", 0],
])(
  "an app updated in the middle of a copy, from one source for every Omi to its own: %s, and none is lost",
  async (_, from) => {
    const rest = await alone(recording(0), from);
    const { copy } = world();
    await copy(SHARED, recording(0), 0, 60);
    await copy(ONE, recording(0), from);
    expect(heardSeconds(ONE)).toBe(rest);
    // The source the app no longer sends to closes too.
    const closedAt = new Map(live().map((c) => [c.sourceId, c.closedAt]));
    expect(closedAt.get(SHARED)).toBeInstanceOf(Date);
    expect(closedAt.get(ONE)).toBeInstanceOf(Date);
  }
);

test.each([ONE, SHARED, "android-limitless"])(
  "%s goes silent for good: ten minutes later its last conversation closes by itself",
  async (source) => {
    const { at, pages, upload } = world();
    await upload(source, recording(0));
    at.clock += 60_000;
    await pages.run();
    expect(live().map((c) => c.closedAt)).toEqual([null]);
    at.clock += 10 * 60_000;
    await pages.run();
    expect(live().map((c) => c.closedAt !== null)).toEqual([true]);
  }
);

test("an Omi out of range past the ten minutes, then back: the conversation it left opens again, grows and closes, each second heard and paid for once", async () => {
  const { at, copy, pages, upload } = world();
  await copy(ONE, recording(0), 0, 60);
  const [left] = live();
  expect(left?.closedAt).not.toBeNull();
  const before = jobsOf(ONE);

  // A page is received by the real clock: it is back now, not half an hour ago.
  at.clock = clock().getTime();
  await upload(ONE, recording(0), 60);
  await pages.run();
  expect(live().map((c) => [c.id, c.closedAt])).toEqual([
    [left?.id ?? "", null],
  ]);
  expect(live()[0]?.captureEndedAt.getTime()).toBeGreaterThan(
    left?.captureEndedAt.getTime() ?? Number.POSITIVE_INFINITY
  );

  // The same pages sent again, as after an answer that was lost.
  await copy(ONE, recording(0), 60);
  expect(live().map((c) => [c.id, c.closedAt !== null])).toEqual([
    [left?.id ?? "", true],
  ]);
  const jobs = jobsOf(ONE);
  // What was transcribed before it left is not bought again.
  expect(jobs.slice(0, before.length)).toEqual(before);
  const heard = jobs
    .flatMap((j) => j.map?.segments ?? [])
    .sort(([a], [b]) => a - b);
  for (const [i, [start]] of heard.slice(1).entries()) {
    expect(start).toBeGreaterThanOrEqual(heard[i]?.[1] ?? 0);
  }
  const seconds = heardSeconds(ONE);
  bench.reset();
  expect(seconds).toBe(await alone(recording(0)));
});

test("an iPhone's Omi and an Android phone's never cover each other, whichever is heard first", async () => {
  const whole = await alone(recording(0));
  for (const order of [
    ["omi-pendant", ONE],
    [ONE, "omi-pendant"],
  ]) {
    bench.reset();
    const { copy } = world();
    for (const source of order) {
      await copy(source, recording(source === ONE ? 0 : 7, source !== ONE));
    }
    expect(heardSeconds(ONE)).toBe(whole);
    expect(heardSeconds("omi-pendant")).toBeGreaterThan(5);
  }
});

test("SourceId grammar accepts Pendant, android-omi-*, server, and import:* while rejecting retired computer:* and arbitrary colon prefixes", async () => {
  const { SourceId } = await import("../routes/common");
  for (const valid of [
    "limitless-pendant",
    "android-omi",
    "android-omi-c0ffee000001",
    "server",
    "import:old-1",
    "550e8400-e29b-41d4-a716-446655440000",
  ]) {
    expect(SourceId.safeParse(valid).success).toBe(true);
  }
  for (const invalid of [
    "computer:mac-1",
    "computer:550e8400-e29b-41d4-a716-446655440000",
    "other:prefix",
    "import:",
    ".",
    "..",
  ]) {
    expect(SourceId.safeParse(invalid).success).toBe(false);
  }
});
