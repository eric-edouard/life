// Recordings that wait outside the archive (store/holding.ts): what goes in, what is answered, and every place a crash can
// stop between its database and the archive's.
import { Database } from "bun:sqlite";
import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { heldPages, speechFragments } from "@voice/db/schema";

import { testDb } from "../../test-support/testing";
import { memoryAudioStore } from "../store/audio/audio-store";
import { loadRecordingChoices } from "../store/audio/recording-choices";
import { heldAudio, heldRecordings } from "../store/jobs/held-recordings";
import { recoverHolding, settleHeld } from "../store/jobs/holding";
import { withHeldAudio } from "../store/jobs/holding-sweep";
import { sourcePages } from "../store/jobs/jobs";
import { storeFragment } from "./cutter";

const PENDANT = "limitless-pendant-1";
const T0 = Date.parse("2026-12-01T10:00:00Z");
const MINUTE = 60_000;
let env: ReturnType<typeof testDb>;
let audio: ReturnType<typeof memoryAudioStore>;
beforeEach(() => {
  env = testDb();
  audio = memoryAudioStore();
});
afterEach(() => {
  env.db.$client.run("delete from recording_choices");
  loadRecordingChoices(env.db);
  env.drop();
});

// The stricter choices have no name in the schema until the settings that offer them exist.
const choose = (revision: number, minute: number, voices: string) => {
  env.db.$client.run(
    "insert into recording_choices (revision, at, voices, audio) values (?, ?, ?, 'audio_and_words')",
    [revision, T0 + minute * MINUTE, voices]
  );
  loadRecordingChoices(env.db);
};
const WORDS = "a made-up secret word";
const send = (
  page: number,
  minute: number,
  { last = page + 9, sourceId = PENDANT, text = WORDS } = {}
) => {
  const bytes = new TextEncoder().encode(`${text} ${page}`);
  const start = T0 + minute * MINUTE;
  return storeFragment(
    env.db,
    audio,
    {
      audioSha256: sha256Hex(bytes),
      map: { segments: [[start, start + 20_000]], separatorMs: 0 },
      pages: [[page, last]],
      sourceId,
    },
    bytes
  );
};
const idOf = (answer: Awaited<ReturnType<typeof send>>) => {
  if (typeof answer === "string") {
    throw new TypeError(answer);
  }
  return answer.id;
};
const folder = () => dirname(env.db.$client.filename);
const waitingFiles = () =>
  existsSync(join(folder(), "holding"))
    ? readdirSync(join(folder(), "holding"))
    : [];
const ledger = () => env.db.select().from(heldPages).all();
const fragments = () => env.db.select().from(speechFragments).all();

test("with no choice stored, or everyone's voice chosen, a recording enters the archive and no holding store is made", async () => {
  await send(1, 0);
  choose(1, 5, "everyone");
  await send(20, 10);
  await recoverHolding(env.db);
  expect(fragments()).toHaveLength(2);
  expect(ledger()).toEqual([]);
  expect(readdirSync(folder()).filter((f) => f.startsWith("holding"))).toEqual(
    []
  );
});

test("with no choice stored a start leaves a folder Life didn't make alone", async () => {
  const theirs = join(folder(), "holding");
  mkdirSync(theirs);
  writeFileSync(join(theirs, "notes.txt"), "not Life's");
  await recoverHolding(env.db);
  expect(readdirSync(theirs)).toEqual(["notes.txt"]);
  expect(existsSync(join(folder(), "holding.sqlite"))).toBe(false);
  rmSync(theirs, { recursive: true });
});

test("what a failed write leaves halfway goes a while later", async () => {
  choose(1, 0, "my_conversations");
  await send(1, 1);
  const before = waitingFiles();
  const later = spyOn(globalThis, "setTimeout");
  chmodSync(join(folder(), "holding"), 0o500);
  expect(await send(20, 2)).toBe("unavailable");
  chmodSync(join(folder(), "holding"), 0o700);
  const [again] =
    later.mock.calls.find(([, wait]) => wait === 10 * MINUTE) ?? [];
  later.mockRestore();
  writeFileSync(join(folder(), "holding", "x.ogg.y.part"), "half");
  setSystemTime(new Date(Date.now() + 11 * MINUTE));
  again?.();
  setSystemTime();
  expect(waitingFiles()).toEqual(before);
});

test("a recording whose row can't be written leaves no audio", async () => {
  choose(1, 0, "my_conversations");
  await send(1, 1);
  const before = waitingFiles();
  const store = new Database(join(folder(), "holding.sqlite"));
  store.run("alter table recordings rename to away");
  expect(await send(20, 2).catch(String)).toContain("no such table");
  expect(waitingFiles()).toEqual(before);
  store.run("alter table away rename to recordings");
  store.close(true);
});

test("a start stopped while it empties another archive's store goes on at the next, chosen or not", async () => {
  choose(1, 0, "my_conversations");
  await send(1, 1);
  const [file] = waitingFiles();
  // An older archive put back, with no choice in it, while another program reads the audio.
  env.db.$client.run("pragma application_id = 77");
  env.db.run("delete from held_pages");
  env.db.run("delete from recording_choices");
  loadRecordingChoices(env.db);
  chmodSync(join(folder(), "holding"), 0o500);
  await recoverHolding(env.db);
  expect(waitingFiles()).toEqual([file ?? ""]);
  expect(heldRecordings(env.db)).toEqual([]);
  chmodSync(join(folder(), "holding"), 0o700);
  await recoverHolding(env.db);
  expect(waitingFiles()).toEqual([]);
});

test("audio left by another archive's store goes at a start, chosen or not", async () => {
  choose(1, 0, "my_conversations");
  await withHeldAudio(env.db, audio).put(
    "holding/pages/x/0-a.bin",
    new Uint8Array(4)
  );
  // An older archive put back, with no choice in it.
  env.db.run("delete from recording_choices");
  loadRecordingChoices(env.db);
  await recoverHolding(env.db);
  expect(readdirSync(join(folder(), "holding", "pages", "x"))).toEqual([]);
});

test("with no choice stored a start looks nothing up", async () => {
  await send(1, 0);
  const asked = spyOn(env.db, "select");
  const raw = spyOn(env.db, "all");
  await recoverHolding(env.db);
  expect(asked).not.toHaveBeenCalled();
  // Only where the archive's own file is.
  expect(raw.mock.calls.length).toBeLessThanOrEqual(2);
  asked.mockRestore();
  raw.mockRestore();
});

test("a recording follows the strictest choice in force while it was captured; an import never waits", async () => {
  choose(1, 10, "my_conversations");
  choose(2, 20, "everyone");
  await send(1, 9);
  await send(20, 9.9); // goes on past the first change
  await send(40, 15);
  await send(60, 19.9); // starts before the second
  await send(70, 20); // too near the second to be sure
  await send(80, 20.1);
  await send(100, 15, { sourceId: "import:recorder" });
  expect(fragments().map((f) => f.pages[0]?.[0])).toEqual([1, 80, 100]);
  expect(ledger().map((r) => r.pages[0]?.[0])).toEqual([20, 40, 60, 70]);
  // None of it is in the archive's audio.
  expect(audio.objects.size).toBe(3);
});

test("the same pages sent at once with two times, one of them stricter, are only ever written in one place", async () => {
  choose(1, 10, "my_conversations");
  const put = spyOn(audio, "put");
  const strict = await Promise.all([send(1, 11), send(1, 1)]);
  expect(strict[1]).toEqual(strict[0]);
  expect(put).not.toHaveBeenCalled();
  expect(fragments()).toEqual([]);
  expect(ledger()).toHaveLength(1);

  await Promise.all([send(20, 1), send(20, 11)]);
  expect(fragments()).toHaveLength(1);
  expect(ledger()).toHaveLength(1);
  expect(waitingFiles()).toHaveLength(1);
});

test("one that fails lets the next of its source in", async () => {
  choose(1, 10, "my_conversations");
  const put = audio.put.bind(audio);
  audio.put = () => Promise.reject(new Error("no disk"));
  const first = send(1, 1);
  const second = send(20, 11);
  await first.catch(() => undefined);
  expect(idOf(await second)).toBeString();
  audio.put = put;
  expect(idOf(await send(1, 1))).toBeString();
});

test("a recording lost from the holding store goes back there, whatever time a retry says it is of", async () => {
  choose(1, 0, "my_conversations");
  choose(2, 20, "everyone");
  const lost = idOf(await send(1, 1));
  await Bun.file(join(folder(), "holding", `${lost}.ogg`)).delete();
  await recoverHolding(env.db);
  expect(ledger()).toMatchObject([{ outcome: "lost" }]);
  idOf(await send(1, 30));
  expect(fragments()).toEqual([]);
  expect(waitingFiles()).toHaveLength(1);
  expect(audio.objects.size).toBe(0);
});

test("the ledger answers a repeated upload, before and after its audio went", async () => {
  choose(1, 0, "my_conversations");
  const first = await send(1, 1);
  const id = idOf(first);
  expect(await send(1, 1)).toEqual(first);
  expect(await send(5, 1)).toBe("held");
  expect(waitingFiles()).toEqual([`${id}.ogg`]);
  expect(sourcePages(env.db, PENDANT).blocks).toEqual([{ pages: [[1, 10]] }]);

  await settleHeld(env.db, [id], "deleted");
  expect(ledger()).toMatchObject([{ id, outcome: "deleted" }]);
  expect(await send(1, 1)).toEqual(first);
  expect(waitingFiles()).toEqual([]);
  expect(heldRecordings(env.db)).toEqual([]);
  // Even once he keeps everyone's voice again.
  choose(2, 0.5, "everyone");
  expect(await send(1, 1)).toEqual(first);
  expect(fragments()).toEqual([]);
});

test("the same upload twice at once waits once", async () => {
  choose(1, 0, "my_conversations");
  const [a, b] = await Promise.all([send(1, 1), send(1, 1)]);
  expect(idOf(a)).toBe(idOf(b));
  expect(waitingFiles()).toEqual([`${idOf(a)}.ogg`]);
  expect(heldRecordings(env.db)).toHaveLength(1);
});

test("what is deleted leaves no word behind in the holding store's files", async () => {
  choose(1, 0, "my_conversations");
  const id = idOf(await send(1, 1));
  await settleHeld(env.db, [id], "deleted");
  const left = readdirSync(folder()).filter((f) => f.startsWith("holding."));
  expect(left.length).toBeGreaterThan(0);
  for (const file of left) {
    expect(readFileSync(join(folder(), file)).includes(PENDANT)).toBe(false);
  }
});

test("a start ends what a crash cut off, and keeps what waits", async () => {
  choose(1, 0, "my_conversations");
  const waits = idOf(await send(1, 1));
  const settled = idOf(await send(20, 2));
  const lost = idOf(await send(40, 3));
  const unnamed = idOf(await send(60, 4));
  // Settled in the ledger, its audio not yet deleted.
  env.db.$client.run(
    "update held_pages set outcome = 'deleted', settled_at = 1 where id = ?",
    [settled]
  );
  // Its audio gone with a disk.
  await Bun.file(join(folder(), "holding", `${lost}.ogg`)).delete();
  // Stored, but cut off before the ledger: its phone was never answered.
  env.db.$client.run("delete from held_pages where id = ?", [unnamed]);
  writeFileSync(join(folder(), "holding", "stray.ogg.x.part"), "half");

  await recoverHolding(env.db);
  await recoverHolding(env.db);
  expect(waitingFiles()).toEqual([`${waits}.ogg`]);
  expect(heldRecordings(env.db).map((r) => r.id)).toEqual([waits]);
  expect(Object.fromEntries(ledger().map((r) => [r.id, r.outcome]))).toEqual({
    [lost]: "lost",
    [settled]: "deleted",
    [waits]: null,
  });
  // The phone hears that the lost one's pages are wanted again, and may send them.
  expect(
    env.db.$client
      .query("select ref from change_log where kind = 'withdrawn'")
      .values()
  ).toEqual([[`${lost}:40:${PENDANT}`]]);
  expect(idOf(await send(40, 3))).not.toBe(lost);
  expect(idOf(await send(20, 2))).toBe(settled);
  const left = heldRecordings(env.db).find((r) => r.id === waits);
  expect(left && (await heldAudio(env.db, left))).toEqual(
    new TextEncoder().encode(`${WORDS} 1`)
  );
});

test("after a move only the archive is there: what waited is taken again and waits, what was deleted stays gone", async () => {
  choose(1, 0, "my_conversations");
  await send(1, 1);
  await settleHeld(env.db, [idOf(await send(20, 2))], "deleted");
  rmSync(join(folder(), "holding"), { recursive: true });
  rmSync(join(folder(), "holding.sqlite"));
  await recoverHolding(env.db);
  await send(1, 1);
  await send(20, 2);
  expect(heldRecordings(env.db).map((r) => r.pages)).toEqual([[[1, 10]]]);
  expect(ledger().map((r) => r.outcome)).toEqual(["lost", "deleted", null]);
  expect(fragments()).toEqual([]);
});

test("a holding store left beside another archive is deleted, and what this one still waits for is asked again", async () => {
  choose(1, 0, "my_conversations");
  const id = idOf(await send(1, 1));
  // As every import stamps the archive it brings in.
  env.db.$client.run("pragma application_id = 77");
  await recoverHolding(env.db);
  expect(waitingFiles()).toEqual([]);
  expect(ledger()).toMatchObject([{ id, outcome: "lost" }]);
  await send(1, 1);
  const store = new Database(join(folder(), "holding.sqlite"));
  expect(store.query("pragma application_id").values()).toEqual([[77]]);
  store.close(true);
});
