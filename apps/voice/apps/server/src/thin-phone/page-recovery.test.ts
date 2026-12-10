import { expect, test } from "bun:test";
import {
  conversations as conversationsTable,
  rawPages,
  speechFragments,
  transcriptionJobs,
} from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";
import { cut } from "../cut/cutter";
import { withdrawRows } from "../store/jobs";
import { markDirty } from "../store/sources";
import { pageProcessingBench } from "../test-support/page-processing-bench";
import { storeTranscript } from "../test-support/testing";
import { priceAdmission } from "../transcribe/scribe-pricing";
import { loadTurns } from "../transcribe/transcript";
import { rebuildTurns } from "../transcribe/turns";
import { pageLabeler } from "./page-labels";

const bench = await pageProcessingBench();
const {
  vad,
  expected,
  kit,
  SOURCE,
  tables,
  setup,
  store,
  source,
  fragments,
  pieces,
  kitPieces,
  quiet,
  wholeHistory,
} = bench;
test("a fragment withdrawn while a pass stores another is cut again", async () => {
  const { at, audio, pages } = setup();
  await store(audio);
  await pages.run();
  const [first] = fragments();
  // Ten quiet minutes later the last speech goes; while it is stored, the first fragment is
  // withdrawn (a quiet range the Mac reported late), which moves the cursor back.
  at.clock += 11 * 60_000;
  const { put } = audio;
  audio.put = async (key, bytes) => {
    await put(key, bytes);
    if (key.startsWith("fragments/") && first) {
      audio.put = put;
      await withdrawRows(bench.env.db, audio, (tx) => {
        const row = tx
          .delete(speechFragments)
          .where(eq(speechFragments.id, first.id))
          .returning()
          .get();
        return (
          row && {
            ids: [row.id],
            key: row.objectKey,
            pages: row.pages,
            sourceId: SOURCE,
          }
        );
      });
    }
  };
  await pages.run();
  // Its pages are in a fragment again.
  const [[firstPage]] = kit.pages;
  const holders = bench.env.db.all<{ id: string }>(
    sql`select f.id from speech_fragments f, json_each(f.pages) r
      where r.value ->> 0 <= ${firstPage} and r.value ->> 1 >= ${firstPage}`
  );
  expect(holders).toHaveLength(1);
});

test("ten quiet minutes later the rest goes, and a fragment withdrawn at its block's close is cut again without its range", async () => {
  const { at, audio, pages } = setup();
  await store(audio);
  quiet(expected.quiet[0]);
  await pages.run();
  at.clock += 11 * 60_000;
  await pages.run();
  expect(fragments()).toHaveLength(2);
  const late: [number, number] = [
    kit.segments[0][0] + 1000,
    kit.segments[0][0] + 1500,
  ];
  quiet(late);
  await cut(
    bench.env.db,
    audio,
    () => new Date(at.clock + 3_600_000),
    at.clock,
    priceAdmission
  );
  expect(source()?.pagesCutFrom).toBe(kit.pages[0][0]);
  await pages.run();
  expect(fragments().length).toBeGreaterThan(0);
  for (const f of fragments()) {
    expect(f.map.segments.every(([s, e]) => e <= late[0] || s >= late[1])).toBe(
      true
    );
  }
  expect(at.pokes).toBeGreaterThan(0);
});

test("a pass reads the archive by index: no page, piece, job or fragment table is scanned", async () => {
  const { at, audio, pages } = setup();
  await store(audio);
  await pages.run();
  // Every statement a later pass prepares (a fragment's worth of cutting), and its plan.
  const client = bench.env.db.$client;
  const prepare = client.prepare.bind(client);
  const statements = new Set<string>();
  client.prepare = ((query: string) => {
    statements.add(query);
    return prepare(query);
  }) as typeof client.prepare;
  at.clock += 11 * 60_000;
  await pages.run();
  client.prepare = prepare;
  const scans = [...statements]
    .filter((q) => tables.test(q) && !q.startsWith("insert"))
    .flatMap((q) =>
      client
        .prepare(`explain query plan ${q}`)
        .all()
        .map((row) => (row as { detail: string }).detail)
        .filter((detail) => wholeHistory(detail))
        .map((detail) => `${detail} in ${q}`)
    );
  expect(scans).toEqual([]);
  const rejected = client
    .prepare("explain query plan select * from raw_pages")
    .all() as { detail: string }[];
  expect(rejected.some((row) => wholeHistory(row.detail))).toBe(true);
});

test("a worker that dies mid-piece loses nothing: the piece is labeled again from its first page", async () => {
  const { audio } = setup();
  await store(audio);
  const labelBatch = pageLabeler(bench.env.db, audio, {
    batchPages: 100,
    now: () => Date.now(),
    vad,
    vouched: () => Number.POSITIVE_INFINITY,
  });
  // Pages 0 to 99 are an open piece in the worker; then the worker ends.
  expect(await labelBatch(SOURCE)).toBe(true);
  vad.stop();
  // biome-ignore lint/performance/noAwaitInLoops: batch after batch
  while (await labelBatch(SOURCE)) {
    // the next batch
  }
  expect(pieces()).toEqual(kitPieces());
  expect(
    bench.env.db
      .select()
      .from(rawPages)
      .where(eq(rawPages.labeled, false))
      .all()
  ).toEqual([]);
});

test("a call the worker can't answer settles: an exit rejects it, an unknown piece is refused", async () => {
  const request = {
    continues: false,
    end: 60_000,
    final: true,
    start: 0,
    stream: "exit",
  };
  const none = () => [];
  const pending = vad.label(request, none);
  await Bun.sleep(5);
  vad.stop();
  await expect(pending).rejects.toThrow("VAD worker");
  await expect(
    vad.label({ ...request, continues: true, stream: "nothing" }, none)
  ).rejects.toThrow("no piece");
  // The chain goes on.
  expect(
    (await vad.label({ ...request, end: 1000 }, none))?.probabilities
  ).toBeInstanceOf(Float32Array);
});

test("an Omi source's speech becomes a conversation, and its transcript lands in it", async () => {
  const { at, audio, pages } = setup();
  await store(audio);
  await pages.run();
  at.clock += 11 * 60_000;
  await pages.run();
  // Its blocks close by the server's clock; the first job comes back with one turn.
  await cut(
    bench.env.db,
    audio,
    () => new Date(at.clock + 3_600_000),
    at.clock,
    priceAdmission
  );
  const job = bench.env.db
    .select()
    .from(transcriptionJobs)
    .where(eq(transcriptionJobs.sourceId, SOURCE))
    .get();
  if (!job) {
    throw new Error("no job");
  }
  // As job-results.ts `complete` stores it: its words, its turns, its range dirty.
  const word = { logprob: null, speakerId: "speaker_0" };
  storeTranscript(
    bench.env.db,
    job.id,
    [
      {
        end: 2.5,
        speakerId: "speaker_0",
        start: 0.5,
        text: "The quick brown fox.",
      },
    ],
    [
      { ...word, end: 1.2, spacing: "", start: 0.5, text: "The quick" },
      { ...word, end: 2.5, spacing: " ", start: 1.3, text: "brown fox." },
    ]
  );
  rebuildTurns(bench.env.db, job.id);
  markDirty(
    bench.env.db,
    [SOURCE],
    [job.captureStart ?? 0, job.captureEnd ?? 0]
  );
  await pages.run();
  const conversations = bench.env.db
    .select()
    .from(conversationsTable)
    .where(eq(conversationsTable.sourceId, SOURCE))
    .all();
  expect(conversations.length).toBeGreaterThan(0);
  const words = conversations.flatMap(
    (c) => loadTurns(bench.env.db, c.id)?.turns.map((t) => t.text) ?? []
  );
  expect(words.join(" ")).toContain("brown fox.");
});
