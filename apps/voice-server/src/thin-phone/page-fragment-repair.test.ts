import { expect, test } from "bun:test";

import {
  conversations as conversationsTable,
  speechFragments,
  transcriptionJobs,
} from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";

import { cut } from "../cut/cutter";
import { withdrawRows } from "../store/jobs";
import { markDirty } from "../store/sources";
import { pageProcessingBench } from "../test-support/page-processing-bench";
import { storeTranscript } from "../test-support/testing";
import { priceAdmission } from "../transcribe/mai-pricing";
import { loadTurns } from "../transcribe/transcript";
import { rebuildTurns } from "../transcribe/turns";

const bench = await pageProcessingBench();
const {
  expected,
  kit,
  SOURCE,
  tables,
  setup,
  store,
  source,
  fragments,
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
      await withdrawRows(bench.db, audio, (tx) => {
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
  const holders = bench.db.all<{ id: string }>(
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
    bench.db,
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
  const client = bench.db.$client;
  const prepare = client.prepare.bind(client);
  const statements = new Set<string>();
  const captured: ReturnType<typeof prepare>[] = [];
  client.prepare = ((query: string) => {
    statements.add(query);
    const stmt = prepare(query);
    captured.push(stmt);
    return stmt;
  }) as typeof client.prepare;
  try {
    at.clock += 11 * 60_000;
    await pages.run();
  } finally {
    client.prepare = prepare;
    for (const stmt of captured) {
      stmt.finalize();
    }
  }
  const plan = (query: string): string[] => {
    const stmt = client.prepare<{ detail: string }, []>(
      `explain query plan ${query}`
    );
    try {
      return stmt.all().map((row): string => row.detail);
    } finally {
      stmt.finalize();
    }
  };
  const scans = [...statements]
    .filter((q) => tables.test(q) && !q.startsWith("insert"))
    .flatMap((q) =>
      plan(q)
        .filter((detail) => wholeHistory(detail))
        .map((detail) => `${detail} in ${q}`)
    );
  expect(scans).toEqual([]);
  expect(plan("select * from raw_pages").some(wholeHistory)).toBe(true);
});

test("an Omi source's speech becomes a conversation, and its transcript lands in it", async () => {
  const { at, audio, pages } = setup();
  await store(audio);
  await pages.run();
  at.clock += 11 * 60_000;
  await pages.run();
  // Its blocks close by the server's clock; the first job comes back with one turn.
  await cut(
    bench.db,
    audio,
    () => new Date(at.clock + 3_600_000),
    at.clock,
    priceAdmission
  );
  const job = bench.db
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
    bench.db,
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
  rebuildTurns(bench.db, job.id);
  markDirty(bench.db, [SOURCE], [job.captureStart ?? 0, job.captureEnd ?? 0]);
  await pages.run();
  const conversations = bench.db
    .select()
    .from(conversationsTable)
    .where(eq(conversationsTable.sourceId, SOURCE))
    .all();
  expect(conversations.length).toBeGreaterThan(0);
  const words = conversations.flatMap(
    (c) => loadTurns(bench.db, c.id)?.turns.map((t) => t.text) ?? []
  );
  expect(words.join(" ")).toContain("brown fox.");
});
