// A thin phone's raw pages under a choice that keeps only some voices (store/held-raw-pages.ts): out of AUDIO_DIR from the
// start, deleted once processed, and never in the way of what comes after.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { heldPages, rawPages } from "@voice/db/schema";
import { z } from "zod";

import { readReferencedAudioKeys } from "../store/archive";
import { letGoOfRawPages } from "../store/held-raw-pages";
import { recoverHolding, settleHeld } from "../store/holding";
import { loadRecordingChoices } from "../store/recording-choices";
import { pageProcessingBench } from "../test-support/page-processing-bench";
import { pageBytes } from "./page-labels";
import { omiRecord } from "./page-rules";

const bench = await pageProcessingBench();
const { db, fragments, pieces, setup, SOURCE, source, store } = bench;
// Where Kit cut the same pages.
const KIT = z
  .array(z.object({ end: z.number(), start: z.number() }))
  .parse(bench.kitPieces());
const FIRST = KIT[0]?.start ?? 0;
const LAST = KIT.at(-1)?.end ?? 0;
const DAY = 86_400_000;
const [{ file: archive } = { file: "" }] = db.all<{ file: string }>(
  "select file from pragma_database_list where name = 'main'"
);
const holding = join(dirname(archive), "holding");

const choose = (revision: number, at: number, voices: string) => {
  db.run(
    `insert into recording_choices (revision, at, voices, audio) values (${revision}, ${at}, '${voices}', 'audio_and_words')`
  );
  loadRecordingChoices(db);
};
afterEach(() => {
  db.run("delete from recording_choices");
  loadRecordingChoices(db);
  rmSync(holding, { force: true, recursive: true });
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${holding}.sqlite${suffix}`, { force: true });
  }
});
const rawFiles = () =>
  existsSync(join(holding, "pages", SOURCE))
    ? readdirSync(join(holding, "pages", SOURCE))
    : [];
const keys = () => [
  ...new Set(
    db
      .select()
      .from(rawPages)
      .all()
      .map((r) => r.objectKey.split("/")[0])
  ),
];
const ledger = () => db.select().from(heldPages).all();
const heard = async (audio: ReturnType<typeof setup>["audio"]) => {
  const bytes = await Promise.all(
    fragments().map((f) => audio.get(f.objectKey ?? ""))
  );
  return bytes.map((b) => b?.length);
};

test("a choice made after these pages changes nothing about them", async () => {
  const plain = setup();
  await store(plain.audio);
  await plain.pages.run();
  const before = {
    fragments: fragments().map(({ map, pages }) => ({ map, pages })),
    heard: await heard(plain.audio),
    keys: [...plain.audio.objects.keys()].filter((k) => k.startsWith("pages/")),
    pieces: pieces(),
  };
  bench.reset();
  choose(1, LAST + DAY, "my_conversations");
  const { audio, pages } = setup();
  await store(audio);
  await pages.run();
  expect({
    fragments: fragments().map(({ map, pages: own }) => ({ map, pages: own })),
    heard: await heard(audio),
    keys: [...audio.objects.keys()].filter((k) => k.startsWith("pages/")),
    pieces: pieces(),
  }).toEqual(before);
  expect(ledger()).toEqual([]);
  expect(existsSync(holding)).toBe(false);
});

test("held pages never enter AUDIO_DIR or an export's list, wait for their recordings, then go", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio);
  expect(rawFiles()).toHaveLength(1);
  at.clock += 11 * 60_000;
  await pages.run();
  // Cut as ever, and all of it waits.
  expect(ledger().length).toBeGreaterThan(0);
  expect(fragments()).toEqual([]);
  expect([...audio.objects.keys()]).toEqual([]);
  expect([...readReferencedAudioKeys(archive)]).toEqual([]);
  expect(rawFiles()).toHaveLength(1);

  for (const { id } of ledger()) {
    await settleHeld(db, [id], "deleted");
  }
  await pages.run();
  expect(rawFiles()).toEqual([]);
  expect(keys()).toEqual([""]);
  // The phone sends them again: known by their hashes, and nothing is stored.
  expect(await store(audio)).toMatchObject({ highestPage: 335 });
  expect(rawFiles()).toEqual([]);
  expect([...audio.objects.keys()]).toEqual([]);
});

test("something older taking the cut back passes over deleted pages instead of stopping there", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio);
  at.clock += 11 * 60_000;
  await pages.run();
  const cut = source()?.pagesCutFrom;
  const held = ledger();
  for (const { id } of held) {
    await settleHeld(db, [id], "deleted");
  }
  await pages.run();
  db.run(`update sources set pages_cut_from = 0 where id = '${SOURCE}'`);
  await pages.run();
  expect(source()?.pagesCutFrom).toBeGreaterThanOrEqual(cut ?? 1);
  expect(ledger()).toHaveLength(held.length);
  expect(source()?.sentThrough).toEqual(source()?.heardThrough ?? null);
});

test("one upload across a choice is split: only the pages from after it are held", async () => {
  const at = FIRST + 65_000;
  choose(1, at, "my_conversations");
  const { audio, pages } = setup();
  expect(await store(audio)).toMatchObject({ highestPage: 335 });
  expect(new Set(keys())).toEqual(new Set(["holding", "pages"]));
  // Pages within a minute of a choice follow it too: only the first five seconds are clear of this one.
  const rows = db.select().from(rawPages).orderBy(rawPages.pageIndex).all();
  const plain = rows.filter((r) => r.objectKey.startsWith("pages/"));
  const bytes = await pageBytes(audio, plain);
  const stamps = plain.map(
    (r) => omiRecord(bytes?.get(r.pageIndex) ?? new Uint8Array())?.stampMs ?? 0
  );
  expect(plain.length).toBeGreaterThan(40);
  expect(plain.map((r) => r.pageIndex)).toEqual(plain.map((_, i) => i));
  expect(Math.max(...stamps)).toBe(at - 61_000);
  // Sent again, it is the same upload.
  expect(await store(audio)).toMatchObject({ highestPage: 335 });
  await pages.run();
  // Read back from both files, the speech is where it ever was.
  expect(pieces().map(({ end, start }) => [start, end])).toEqual(
    KIT.map((p) => [p.start, p.end])
  );
});

test("a start keeps held pages, deletes files no row names, and forgets pages whose file is lost", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { audio, pages } = setup();
  await store(audio, 0, 100);
  await store(audio, 100);
  const [kept = "", lost = ""] = rawFiles().toSorted((a, b) =>
    a.startsWith("0-") ? -1 : b.startsWith("0-") ? 1 : 0
  );
  await Bun.write(join(holding, "pages", SOURCE, "9-stray.bin"), "x");
  rmSync(join(holding, "pages", SOURCE, lost));
  await recoverHolding(db);
  expect(rawFiles()).toEqual([kept]);
  // Never read, so the phone may send them again.
  expect(db.select().from(rawPages).all()).toHaveLength(100);
  expect(await store(audio, 100)).toMatchObject({ highestPage: 335 });
  await pages.run();
  expect(pieces().length).toBeGreaterThan(0);
});

test("pages nobody can read go after 7 days, and uncut speech never does", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { audio, pages } = setup();
  await store(audio, 0, 100, new Uint8Array(100 * 444));
  await pages.run();
  expect(
    db
      .select()
      .from(rawPages)
      .all()
      .every((r) => r.labeled)
  ).toBe(true);
  expect(rawFiles()).toHaveLength(1);
  const old = Date.now() - 8 * DAY;
  db.run(`update raw_pages set received_at = ${old}`);
  await pages.run();
  expect(rawFiles()).toEqual([]);

  bench.reset();
  const later = setup();
  await store(later.audio);
  await later.pages.run();
  db.run("delete from held_pages");
  db.run(`update raw_pages set received_at = ${old}`);
  db.run("update sources set pages_cut_from = 0");
  expect(letGoOfRawPages(db, SOURCE)).toEqual([]);
});
