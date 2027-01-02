// A thin phone's raw pages under a choice that keeps only some voices (store/held-raw-pages.ts): out of AUDIO_DIR from the
// start, deleted once processed, and never in the way of what comes after.
import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { heldPages, rawPages } from "@voice/db/schema";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import { pageProcessingBench } from "../../test-support/page-processing-bench";
import { loadRecordingChoices } from "../store/audio/recording-choices";
import { ingestState } from "../store/conversations/pages";
import { readReferencedAudioKeys } from "../store/housekeeping/archive";
import {
  doneFilesSql,
  doneRawFiles,
  letGoOfRawPages,
} from "../store/jobs/held-raw-pages";
import { recoverHolding, settleHeld } from "../store/jobs/holding";
import { withHeldAudio } from "../store/jobs/holding-sweep";
import { pageBytes } from "./page-labels";
import { omiRecord } from "./page-rules";
import { storePages } from "./pages";

const bench = await pageProcessingBench();
const { db, fragments, pieces, setup, SOURCE, source, store } = bench;
// Where Kit cut the same pages.
const KIT = z
  .array(z.object({ end: z.number(), start: z.number() }))
  .parse(bench.kitPieces());
const FIRST = KIT[0]?.start ?? 0;
const LAST = KIT.at(-1)?.end ?? 0;
const DAY = 86_400_000;
// A choice counts this close to it (recording-choices.ts).
const NEAR = 2000;
const PAGES = new URL("../../../../fixtures/pages/omi.bin", import.meta.url);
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
const rows = () => db.select().from(rawPages).orderBy(rawPages.pageIndex).all();
// As once every recording was decided and the archive sent the rest.
const settleAll = async () => {
  for (const { id } of ledger()) {
    await settleHeld(db, [id], "deleted");
  }
  db.run("update speech_fragments set object_key = null");
};
const ledger = () => db.select().from(heldPages).all();
const heard = async (audio: ReturnType<typeof setup>["audio"]) => {
  const bytes = await Promise.all(
    fragments().map((f) => audio.get(f.objectKey ?? ""))
  );
  return bytes.map((b) => b?.length);
};

test("a choice made after these pages changes nothing about them but where they wait", async () => {
  const lived = async () => {
    const { at, audio, pages } = setup();
    await store(audio);
    at.clock += 11 * 60_000;
    await pages.run();
    const day = {
      fragments: fragments().map(({ map, pages: own }) => ({
        map,
        pages: own,
      })),
      heard: await heard(audio),
      pieces: pieces(),
    };
    // Once the archive has sent its speech, the raw pages are where they ever were.
    db.run("update speech_fragments set object_key = null");
    await pages.run();
    return {
      ...day,
      keys: [...audio.objects.keys()].filter((k) => k.startsWith("pages/")),
      rows: rows().map(({ receivedAt: _, ...row }) => row),
    };
  };
  const before = await lived();
  bench.reset();
  choose(1, LAST + DAY, "my_conversations");
  expect(await lived()).toEqual(before);
  expect(before.keys).toHaveLength(1);
  expect(ledger()).toEqual([]);
  expect(rawFiles()).toEqual([]);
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

test("raw pages of what only the words are kept of never enter AUDIO_DIR, and go once the words are written", async () => {
  db.run(
    `insert into recording_choices (revision, at, voices, audio) values (1, ${FIRST - DAY}, 'everyone', 'words')`
  );
  loadRecordingChoices(db);
  const { at, audio, pages } = setup();
  await store(audio);
  at.clock += 11 * 60_000;
  await pages.run();
  expect(ledger()).toEqual([]);
  expect(fragments().length).toBeGreaterThan(0);
  expect(
    fragments().filter(
      ({ objectKey }) => objectKey?.startsWith("holding/fragments/") !== true
    )
  ).toEqual([]);
  // This store isn't wrapped: what the archive's own would get is every key outside holding/.
  expect(
    [...audio.objects.keys()].filter((key) => !key.startsWith("holding/"))
  ).toEqual([]);
  expect(rawFiles()).toHaveLength(1);
  // As once the archive has sent its speech.
  db.run("update speech_fragments set object_key = null");
  await pages.run();
  expect(rawFiles()).toEqual([]);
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

test("one upload across a return to everyone's voice is split: only the pages from before it are held", async () => {
  const at = FIRST + 5000;
  choose(1, FIRST - DAY, "my_conversations");
  choose(2, at, "everyone");
  const { audio, pages } = setup();
  expect(await store(audio)).toMatchObject({ highestPage: 335 });
  expect(new Set(keys())).toEqual(new Set(["holding", "pages"]));
  // Pages up to a minute after the stricter choice ended follow it too, and those near it.
  const plain = rows().filter((r) => r.objectKey.startsWith("pages/"));
  const bytes = await pageBytes(db, audio, plain);
  const stamps = plain.map(
    (r) => omiRecord(bytes?.get(r.pageIndex) ?? new Uint8Array())?.stampMs ?? 0
  );
  expect(plain.length).toBeGreaterThan(40);
  expect(plain.at(-1)?.pageIndex).toBe(335);
  expect(Math.min(...stamps)).toBe(at + 62_000);
  // Sent again, it is the same upload.
  expect(await store(audio)).toMatchObject({ highestPage: 335 });
  await pages.run();
  // Read back from both files, the speech is where it ever was.
  expect(pieces().map(({ end, start }) => [start, end])).toEqual(
    KIT.map((p) => [p.start, p.end])
  );
});

test("a start keeps held pages, deletes files no row names, and takes pages whose file is lost again", async () => {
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
  // Never read: the phone goes on from the last page kept, and labeling passes over them until then.
  expect(ingestState(db, SOURCE).highestPage).toBe(99);
  await pages.run();
  expect(rows().filter((r) => r.labeled)).toHaveLength(100);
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
  const before = rows();
  expect(doneRawFiles(db, SOURCE)).toEqual([]);
  await letGoOfRawPages(db, withHeldAudio(db, later.audio), SOURCE, [
    rows()[0]?.objectKey ?? "",
  ]);
  expect(rows()).toEqual(before);
});

test("pages sent after a stricter choice wait whatever they say, and those placed before it stay when the file goes", async () => {
  // Between the two pieces Kit cut.
  const from = KIT[1]?.start ?? 0;
  choose(1, from - 1, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio);
  expect(keys()).toEqual(["holding"]);
  const sent = await pageBytes(db, withHeldAudio(db, audio), rows());
  at.clock += 11 * 60_000;
  await pages.run();
  for (const { id } of ledger()) {
    await settleHeld(db, [id], "deleted");
  }
  // What the archive took of the time before is sent.
  db.run("update speech_fragments set object_key = null");
  await pages.run();
  expect(rawFiles()).toEqual([]);
  const first = pieces()[1]?.first ?? 0;
  const kept = rows().filter((r) => r.objectKey !== "");
  expect(kept.map((r) => r.pageIndex)).toEqual(
    Array.from({ length: first }, (_, i) => i)
  );
  expect(kept.every((r) => r.objectKey.startsWith("pages/"))).toBe(true);
  expect(await pageBytes(db, audio, kept)).toEqual(
    new Map([...(sent ?? [])].slice(0, first))
  );
});

test("a choice made in the middle of a piece parts its pages where it was made", async () => {
  const [piece] = KIT;
  const middle = Math.round(((piece?.start ?? 0) + (piece?.end ?? 0)) / 2);
  choose(1, middle, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio);
  at.clock += 11 * 60_000;
  await pages.run();
  const [first] = pieces();
  expect(first?.end).toBeGreaterThan(middle);
  expect(keys()).toEqual(["holding"]);
  await settleAll();
  await pages.run();
  const kept = rows().filter((r) => r.objectKey.startsWith("pages/"));
  expect(kept.map((r) => r.pageIndex)).toEqual(kept.map((_, i) => i));
  // A page is a tenth of a second.
  expect(Math.abs(kept.length - (middle - NEAR - FIRST) / 100)).toBeLessThan(
    15
  );
  expect(rows()[kept.length]?.objectKey).toBe("");
  expect((await pageBytes(db, audio, kept))?.size).toBe(kept.length);
  expect(rawFiles()).toEqual([]);
});

test("a page is parted by where it was placed for good, not by where an interrupted round put it", async () => {
  // Every page is stamped the same second, so each is placed after those before it.
  const bin = new Uint8Array(await Bun.file(PAGES).arrayBuffer());
  for (let i = 0; i < bin.length; i += 444) {
    new DataView(bin.buffer).setUint32(i, Math.floor(FIRST / 1000));
  }
  const start = Math.floor(FIRST / 1000) * 1000;
  choose(1, start + 15_000, "my_conversations");
  const { at, audio, pages } = setup();
  // The last ones came first, alone placed before the choice, and their round stopped.
  await store(audio, 200, 336, bin);
  const stopped = spyOn(bench.vad, "label").mockRejectedValue(
    new Error("the worker stopped")
  );
  await pages.run().catch(() => undefined);
  expect(stopped).toHaveBeenCalled();
  stopped.mockRestore();
  expect(keys()).toEqual(["holding"]);
  await store(audio, 0, 200, bin);
  at.clock += 11 * 60_000;
  await pages.run();
  await settleAll();
  await pages.run();
  const kept = rows().filter((r) => r.objectKey.startsWith("pages/"));
  expect(kept.map((r) => r.pageIndex)).toEqual(kept.map((_, i) => i));
  expect(Math.abs(kept.length - (15_000 - NEAR) / 100)).toBeLessThan(5);
  expect(rawFiles()).toEqual([]);
});

test("a piece in two files is placed before either goes", async () => {
  const [piece] = KIT;
  const middle = Math.round(((piece?.start ?? 0) + (piece?.end ?? 0)) / 2);
  choose(1, middle, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio, 0, 20);
  await store(audio, 20);
  at.clock += 11 * 60_000;
  await pages.run();
  await settleAll();
  // Something still waits over a later piece alone, which only the second file is in.
  const later = pieces().at(-1)?.last ?? 0;
  expect(later).toBeGreaterThan((pieces()[0]?.last ?? 0) + 1);
  db.run(
    `insert into held_pages (id, source_id, pages, received_at) values ('w', '${SOURCE}', '[[${later},${later}]]', 0)`
  );
  await pages.run();
  expect(rawFiles()).toHaveLength(1);
  db.run("delete from held_pages where id = 'w'");
  await pages.run();
  expect(rawFiles()).toEqual([]);
  const kept = rows().filter((r) => r.objectKey.startsWith("pages/"));
  expect(kept.map((r) => r.pageIndex)).toEqual(kept.map((_, i) => i));
  expect(Math.abs(kept.length - (middle - NEAR - FIRST) / 100)).toBeLessThan(
    15
  );
});

test("a page damaged on disk places no other, and holds back no other file, for 7 days", async () => {
  // Every page is stamped the same second, so each is placed after those before it.
  const bin = new Uint8Array(await Bun.file(PAGES).arrayBuffer());
  for (let i = 0; i < bin.length; i += 444) {
    new DataView(bin.buffer).setUint32(i, Math.floor(FIRST / 1000));
  }
  choose(1, Math.floor(FIRST / 1000) * 1000 + 15_000, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio, 0, 100, bin);
  await store(audio, 100, 336, bin);
  at.clock += 11 * 60_000;
  await pages.run();
  await settleAll();
  const damaged = join(dirname(archive), rows()[0]?.objectKey ?? "");
  const whole = readFileSync(damaged);
  writeFileSync(damaged, whole.subarray(0, -1));
  expect(rows()[99]?.objectKey).not.toBe("lost");
  // What nobody can read, which a pass finds after it.
  await store(audio, 2000, 2100, new Uint8Array(2100 * 444));
  db.run(
    `update raw_pages set received_at = ${Date.now() - 8 * DAY} where page_index >= 2000`
  );
  await pages.run();
  expect(rows().some((r) => r.objectKey.startsWith("pages/"))).toBe(false);
  expect(rows().at(-1)?.objectKey).toBe("");
  expect(rawFiles()).toHaveLength(2);
  // It counts as lost, so the rest of its piece waits for it to come again.
  expect(rows().filter((r) => r.objectKey === "lost")).toHaveLength(1);
  db.run(`update raw_pages set received_at = ${Date.now() - 8 * DAY}`);
  await pages.run();
  expect(rawFiles()).toEqual([]);
  expect(rows().some((r) => r.objectKey.startsWith("pages/"))).toBe(false);
});

test("a page damaged before labeling or before the cut never moves the pages after it into a fragment", async () => {
  for (const isLabeled of [false, true]) {
    bench.reset();
    db.run("delete from recording_choices");
    choose(1, FIRST - DAY, "my_conversations");
    const { at, audio, pages } = setup();
    await store(audio);
    at.clock += 11 * 60_000;
    if (isLabeled) {
      await pages.run();
      // As if the cut had not come this far.
      db.run("delete from held_pages");
      db.run("update sources set pages_cut_from = 0");
    }
    const file = join(dirname(archive), rows()[0]?.objectKey ?? "");
    const bytes = readFileSync(file);
    bytes[100 * 444 + 200] = (bytes[100 * 444 + 200] ?? 0) + 1;
    writeFileSync(file, bytes);
    const page = rows()[100]?.pageIndex ?? 0;
    await pages.run().catch(() => undefined);
    expect(rows()[100]?.objectKey).toBe("lost");
    expect(ledger()).toEqual([]);
    await pages.run();
    expect(
      ledger()
        .flatMap((r) => r.pages)
        .some(([a, z]) => a <= page && page <= z)
    ).toBe(false);
    // It comes again, and all of it is cut.
    await store(audio, 100, 101);
    expect(rows()[100]?.objectKey).toStartWith("holding/");
    at.clock += 11 * 60_000;
    await pages.run();
    await pages.run();
    expect(ledger().length).toBeGreaterThan(0);
  }
});

test("a file that goes missing while Life runs holds back nothing after it", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio, 0, 100);
  rmSync(holding, { recursive: true });
  await store(audio, 100, 336);
  at.clock += 11 * 60_000;
  await pages.run().catch(() => undefined);
  await pages.run();
  const key = (r: { objectKey: string }) => r.objectKey.split("/")[0];
  expect(new Set(rows().slice(0, 100).map(key))).toEqual(new Set(["lost"]));
  expect(new Set(rows().slice(100).map(key))).toEqual(new Set(["holding"]));
  expect(ledger().length).toBeGreaterThan(0);
});

test("a held file that can't be read is tried again for an hour, then holds back nothing after it", async () => {
  for (const isBack of [true, false]) {
    bench.reset();
    db.run("delete from recording_choices");
    choose(1, FIRST - DAY, "my_conversations");
    const { at, audio, pages } = setup();
    await store(audio, 0, 100);
    await store(audio, 100, 336);
    at.clock += 11 * 60_000;
    const file = join(dirname(archive), rows()[0]?.objectKey ?? "");
    chmodSync(file, 0);
    await pages.run().catch(() => undefined);
    expect(keys()).toEqual(["holding"]);
    expect(ledger()).toEqual([]);
    if (isBack) {
      chmodSync(file, 0o600);
    }
    setSystemTime(new Date(Date.now() + 61 * 60_000));
    await pages.run().catch(() => undefined);
    await pages.run();
    setSystemTime();
    expect(rows()[0]?.objectKey.split("/")[0]).toBe(
      isBack ? "holding" : "lost"
    );
    expect(existsSync(file)).toBe(isBack);
    expect(ledger().length).toBeGreaterThan(0);
  }
});

test("a page moved by the loss of the one before it stays held near a choice", async () => {
  // The choice falls inside page 120, which plays 100 ms early without page 100.
  choose(1, FIRST + 12_050, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio);
  const file = join(dirname(archive), rows()[0]?.objectKey ?? "");
  const bytes = readFileSync(file);
  bytes[100 * 444 + 440] = (bytes[100 * 444 + 440] ?? 0) + 1;
  writeFileSync(file, bytes);
  at.clock += 11 * 60_000;
  await pages.run().catch(() => undefined);
  await pages.run();
  await settleAll();
  db.run(`update raw_pages set received_at = ${Date.now() - 8 * DAY}`);
  await pages.run();
  expect(rawFiles()).toEqual([]);
  const kept = rows().filter((r) => r.objectKey.startsWith("pages/"));
  expect(kept.length).toBeGreaterThan(50);
  expect(kept.at(-1)?.pageIndex).toBeLessThan(120);
});

test("kept pages that can't be written keep their file, however old", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  choose(2, FIRST - DAY + 1, "everyone");
  choose(3, LAST + DAY, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio);
  expect(keys()).toEqual(["holding"]);
  at.clock += 11 * 60_000;
  await pages.run();
  await settleAll();
  db.run(`update raw_pages set received_at = ${Date.now() - 8 * DAY}`);
  audio.down = true;
  await pages.run();
  expect(keys()).toEqual(["holding"]);
  expect(rawFiles()).toHaveLength(1);
  audio.down = false;
  await pages.run();
  expect(keys()).toEqual(["pages"]);
  expect(rawFiles()).toEqual([]);
});

test("a file over several pieces that can't be read takes one hour, not one for each", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio);
  at.clock += 11 * 60_000;
  await pages.run();
  expect(pieces().length).toBeGreaterThan(1);
  // As if the cut had not come this far.
  db.run("delete from held_pages");
  db.run("update sources set pages_cut_from = 0");
  chmodSync(join(dirname(archive), rows()[0]?.objectKey ?? ""), 0);
  await pages.run().catch(() => undefined);
  expect(keys()).toEqual(["holding"]);
  setSystemTime(new Date(Date.now() + 61 * 60_000));
  for (const _ of pieces()) {
    await pages.run().catch(() => undefined);
  }
  setSystemTime();
  const inPieces = rows().filter((r) =>
    pieces().some((p) => p.first <= r.pageIndex && r.pageIndex <= p.last)
  );
  expect(new Set(inPieces.map((r) => r.objectKey))).toEqual(new Set(["lost"]));
});

test("files missing together hold back what comes after them for one hour, not one each", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio);
  for (const n of [0, 1, 2, 3]) {
    db.run(
      `update raw_pages set object_key = 'pages/away${n}' where page_index / 25 = ${n}`
    );
  }
  at.clock += 11 * 60_000;
  await pages.run().catch(() => undefined);
  setSystemTime(new Date(Date.now() + 61 * 60_000));
  await pages.run().catch(() => undefined);
  await pages.run();
  setSystemTime();
  expect(rows().filter((r) => r.objectKey === "lost")).toHaveLength(100);
  expect(ledger().length).toBeGreaterThan(0);
});

test("labeled pages whose bytes were lost before the cut are passed over, and cut once they come again", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio);
  at.clock += 11 * 60_000;
  await pages.run();
  const cut = ledger().map((r) => r.pages);
  expect(cut.length).toBeGreaterThan(0);
  // As an archive restored without its holding store, copied before the cut.
  db.run("delete from held_pages");
  db.run("update sources set pages_cut_from = 0");
  db.run("update raw_pages set received_at = 1");
  rmSync(holding, { recursive: true });
  await recoverHolding(db);
  expect(keys()).toEqual(["lost"]);
  expect([...readReferencedAudioKeys(archive)]).toEqual([]);
  await pages.run();
  expect(ledger()).toEqual([]);
  // In other groups than the first time.
  // A round between two retries leaves the first one's pages alone.
  const middle = (pieces()[0]?.last ?? 0) - 10;
  await store(audio, 0, middle);
  await pages.run();
  expect(rawFiles()).toHaveLength(1);
  expect(new Set(keys())).toEqual(new Set(["holding", "lost"]));
  await store(audio, middle);
  expect(keys()).toEqual(["holding"]);
  await pages.run();
  expect(ledger().map((r) => r.pages)).toEqual(cut);
});

test("bytes lost from the holding store go back there, whatever time a retry says they are of", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  choose(2, FIRST + DAY, "everyone");
  const { audio } = setup();
  const bytes = new Uint8Array(
    await Bun.file(PAGES).slice(0, 444).arrayBuffer()
  );
  const send = (startMs: number) =>
    storePages(
      db,
      audio,
      SOURCE,
      0,
      {
        codec: "limitless",
        pages: [{ index: 0, length: 444, startMs }],
        sha256: sha256Hex(bytes),
      },
      bytes
    );
  for (const labeled of [0, 1]) {
    bench.reset();
    await send(FIRST);
    db.run(`update raw_pages set labeled = ${labeled}`);
    rmSync(holding, { recursive: true });
    await recoverHolding(db);
    expect(keys()).toEqual(["lost"]);
    await send(FIRST + 3 * DAY);
    expect(keys()).toEqual(["holding"]);
    expect(rows()[0]?.startAt?.getTime()).toBe(FIRST);
    expect([...audio.objects.keys()]).toEqual([]);
  }
});

test("held audio never outlives a write or a deletion that failed", async () => {
  // The held pages are written, then the others can't be.
  choose(1, FIRST - DAY, "my_conversations");
  choose(2, FIRST - 65_000, "everyone");
  choose(3, FIRST - 64_000, "my_conversations");
  choose(4, FIRST - 50_000, "everyone");
  const first = setup();
  first.audio.down = true;
  expect(await store(first.audio)).toBe("unavailable");
  expect(rawFiles()).toEqual([]);

  bench.reset();
  loadRecordingChoices(db);
  choose(1, FIRST - DAY, "my_conversations");
  const { audio, pages } = setup();
  await store(audio, 0, 100, new Uint8Array(100 * 444));
  await pages.run();
  db.run("update raw_pages set received_at = 1");
  const file = join(dirname(archive), rows()[0]?.objectKey ?? "");
  // As another program reading it stops a deletion on Windows.
  chmodSync(dirname(file), 0o500);
  const later = spyOn(globalThis, "setTimeout");
  await pages.run();
  expect(keys()).toEqual([""]);
  expect(existsSync(file)).toBe(true);
  const [again] =
    later.mock.calls.find(([, wait]) => wait === 10 * 60_000) ?? [];
  later.mockRestore();
  chmodSync(dirname(file), 0o700);
  setSystemTime(new Date(Date.now() + 11 * 60_000));
  again?.();
  setSystemTime();
  expect(existsSync(file)).toBe(false);
});

test("when labeling fails halfway, what is labeled is still cut, and after 7 days nothing of the file is left", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio);
  at.clock += 11 * 60_000;
  const label = bench.vad.label.bind(bench.vad);
  let calls = 0;
  const broken = spyOn(bench.vad, "label").mockImplementation((...args) => {
    calls += 1;
    return calls === 1 ? label(...args) : Promise.reject(new Error("no model"));
  });
  await pages.run().catch(() => undefined);
  expect(new Set(rows().map((r) => r.labeled))).toEqual(new Set([true, false]));
  expect(ledger().length).toBeGreaterThan(0);
  db.run(`update raw_pages set received_at = ${Date.now() - 8 * DAY}`);
  setSystemTime(new Date(Date.now() + 61 * 60_000));
  await pages.run().catch(() => undefined);
  setSystemTime();
  broken.mockRestore();
  expect(rawFiles()).toEqual([]);
});

test("speech that can't be stored for an hour doesn't keep its pages past 7 days", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio);
  at.clock += 11 * 60_000;
  db.run(`update raw_pages set received_at = ${Date.now() - 8 * DAY}`);
  // No recording can be written beside the pages.
  chmodSync(holding, 0o500);
  await pages.run();
  expect(rawFiles()).toHaveLength(1);
  setSystemTime(new Date(Date.now() + 61 * 60_000));
  await pages.run();
  setSystemTime();
  chmodSync(holding, 0o700);
  expect(ledger()).toEqual([]);
  expect(rawFiles()).toEqual([]);
});

test("a file gone from AUDIO_DIR holds back the held pages after it for an hour", async () => {
  choose(1, FIRST + 10_000, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio);
  for (const key of audio.objects.keys()) {
    audio.objects.delete(key);
  }
  at.clock += 11 * 60_000;
  db.run(
    "update raw_pages set object_key = 'pages/away' where page_index < 100"
  );
  await pages.run().catch(() => undefined);
  expect(ledger()).toEqual([]);
  setSystemTime(new Date(Date.now() + 61 * 60_000));
  await pages.run().catch(() => undefined);
  await pages.run();
  setSystemTime();
  expect(rows()[0]?.objectKey).toBe("lost");
  expect(ledger().length).toBeGreaterThan(0);
});

test("pages labeling keeps failing on go after 7 days, however many wait, and not on its first bad moment", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { audio, pages } = setup();
  await store(audio);
  db.run(`update raw_pages set received_at = ${Date.now() - 8 * DAY}`);
  const broken = spyOn(bench.vad, "label").mockRejectedValue(
    new Error("no model")
  );
  await pages.run().catch(() => undefined);
  expect(rawFiles()).toHaveLength(1);
  setSystemTime(new Date(Date.now() + 61 * 60_000));
  await pages.run().catch(() => undefined);
  setSystemTime();
  broken.mockRestore();
  expect(keys()).toEqual([""]);
  expect(rawFiles()).toEqual([]);
});

test("what is done is found without walking the archive", () => {
  const { params, sql: text } = new SQLiteSyncDialect().sqlToQuery(
    doneFilesSql(SOURCE)
  );
  const plan = db.$client
    .query<{ detail: string }, (string | number)[]>(
      `explain query plan ${text}`
    )
    .all(...z.array(z.union([z.string(), z.number()])).parse(params))
    .map(({ detail }) => detail);
  const reads = plan.filter((d) =>
    /\b(raw_pages|p|h|o|j)\b.*USING|^SCAN (raw_pages|p|h|o|j)\b/.test(d)
  );
  expect(reads.length).toBeGreaterThan(6);
  for (const read of reads) {
    expect(read).toMatch(
      /raw_pages_held \(source_id=\?|\(source_id=\? AND (last_page|<expr>)>\?\)/
    );
  }
});

test("a clock that stopped before the choice doesn't let what came after it into AUDIO_DIR", async () => {
  // A minute and a half of audio, all stamped the same second.
  const once = new Uint8Array(await Bun.file(PAGES).arrayBuffer());
  const bin = new Uint8Array(Buffer.concat([once, once, once]));
  for (let i = 0; i < bin.length; i += 444) {
    new DataView(bin.buffer).setUint32(i, Math.floor(FIRST / 1000));
  }
  choose(1, FIRST + 61_000, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio, 0, bin.length / 444, bin);
  at.clock += 11 * 60_000;
  await pages.run();
  expect(pieces().at(-1)?.end).toBeGreaterThan(FIRST + 61_000);
  await settleAll();
  await pages.run();
  // Placed a tenth of a second each, back to back, only those of the first 61 seconds, less the last two, are surely of the time before.
  const kept = rows().filter((r) => r.objectKey.startsWith("pages/"));
  expect(kept.at(-1)?.pageIndex).toBe(kept.length - 1);
  expect(Math.abs(kept.length - (61_000 - NEAR) / 100)).toBeLessThan(5);
  expect(rows()[kept.length]?.objectKey).toBe("");
});

test("an Omi page is placed by its own stamp, whatever time the phone sends beside it", async () => {
  const bytes = new Uint8Array(
    await Bun.file(PAGES).slice(0, 444).arrayBuffer()
  );
  choose(1, FIRST - DAY, "my_conversations");
  choose(2, FIRST + DAY, "everyone");
  const { audio } = setup();
  await storePages(
    db,
    audio,
    SOURCE,
    0,
    {
      codec: "omi",
      pages: [{ index: 0, length: 444, startMs: FIRST + 3 * DAY }],
      sha256: sha256Hex(bytes),
    },
    bytes
  );
  expect(keys()).toEqual(["holding"]);
});

test("a retry grouped with new pages never brings back bytes that were deleted", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { audio, pages } = setup();
  await store(audio, 0, 100);
  // As after everything of them was processed.
  db.run("update raw_pages set object_key = '', labeled = 1");
  rmSync(join(holding, "pages"), { recursive: true });
  await store(audio, 0, 200);
  expect(rawFiles()).toHaveLength(1);
  const [file = ""] = rawFiles();
  expect(Bun.file(join(holding, "pages", SOURCE, file)).size).toBe(100 * 444);
  expect(rows().filter((r) => r.objectKey === "")).toHaveLength(100);
  // Nor when the new ones are of a time everyone's voice is kept.
  choose(2, FIRST - DAY / 2, "everyone");
  await store(audio, 0);
  const plain = [...audio.objects].filter(([k]) => k.startsWith("pages/"));
  expect(plain.map(([, bytes]) => bytes.length)).toEqual([136 * 444]);
  expect(
    await pageBytes(db, withHeldAudio(db, audio), rows().slice(100))
  ).not.toBe(null);
  await pages.idle();
});

test("a file stays while anything over a piece it shares with another may be taken back", async () => {
  choose(1, FIRST - DAY, "my_conversations");
  const { at, audio, pages } = setup();
  await store(audio, 0, 20);
  await store(audio, 20);
  at.clock += 11 * 60_000;
  await pages.run();
  const [first] = pieces();
  expect(first?.last).toBeGreaterThan(20);
  const held = ledger();
  for (const { id } of held) {
    await settleHeld(db, [id], "deleted");
  }
  // A recording over the piece's later pages alone, waiting again.
  db.run(
    `update held_pages set settled_at = null, outcome = null, pages = '[[30,40]]' where id = '${held[0]?.id}'`
  );
  await pages.run();
  expect(rawFiles().some((f) => f.startsWith("0-"))).toBe(true);
  db.run(
    "update held_pages set settled_at = 1, outcome = 'deleted' where settled_at is null"
  );
  db.run(
    `insert into speech_fragments (id, source_id, pages, map, audio_sha256, object_key, capture_start, capture_end, created_at)
     values ('f', '${SOURCE}', '[[30,40]]', '{"segments":[],"separatorMs":0}', 'x', 'fragments/x', 0, 0, 0)`
  );
  await pages.run();
  expect(rawFiles().some((f) => f.startsWith("0-"))).toBe(true);
  db.run("delete from speech_fragments");
  await pages.run();
  expect(rawFiles()).toEqual([]);
});
