// Whose voices waiting recordings are, and when they go (held-voices.ts), through the server's own services.
import {
  afterAll,
  beforeEach,
  expect,
  onTestFinished,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import type { JobMap } from "@voice/db/schema";
import {
  buttonPresses,
  conversations,
  heldPages,
  ownerVoice,
  people,
  quietRanges,
  sources,
  speechFragments,
  transcriptionJobs,
} from "@voice/db/schema";

import { joinOggOpus, oggOpusSeconds } from "../cut/audio";
import { cut, storeFragment } from "../cut/cutter";
import { services } from "../services";
import { latestSeq } from "../store/change-log";
import { readConversationFacts } from "../store/conversation-state";
import {
  heldAudio,
  heldBlocks,
  heldRecordings,
} from "../store/held-recordings";
import { recoverHolding, releaseHeld, settleHeld } from "../store/holding";
import { recordPress, settlePendingPresses } from "../store/presses";
import { loadRecordingChoices } from "../store/recording-choices";
import { setSwitches } from "../store/switches";
import {
  fakeSpeechService,
  pendantOgg,
  spokenTurn,
  spokenWord,
  testConfig,
  testDb,
} from "../test-support/testing";

const PENDANT = "limitless-pendant-1";
const T0 = Date.parse("2026-12-01T10:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const OWNER = "00000000-0000-4000-8000-000000000001";
const env = testDb();
const { db } = env;
const speech = fakeSpeechService();
const folder = dirname(db.$client.filename);

// A voice is one axis of the embedding space: the owner's is 0.
const axis = (n: number) =>
  Array.from({ length: 192 }, (_, i) => (i === n ? 1 : 0));
const SECRET = "marmalade";
let voice = 1;
const world = (overrides: Record<string, string | undefined> = {}) =>
  services(
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: "speech-test-secret",
      IDENTITY_URL: `http://127.0.0.1:${speech.server.port}`,
      ...overrides,
    }),
    db
  );
let s = world();

const teachOwner = () => {
  db.insert(people).values({ name: "Owner", id: OWNER, isOwner: true }).run();
  db.insert(ownerVoice)
    .values({
      durationSeconds: 10,
      embedding: axis(0),
      modelId: "test/ecapa",
      modelRevision: "r1",
      personId: OWNER,
    })
    .run();
};
const at = (minute: number) => new Date(T0 + minute * MINUTE);
const heardThrough = (minute: number) =>
  db
    .insert(sources)
    .values({
      heardThrough: at(minute),
      id: PENDANT,
      sentThrough: at(minute),
    })
    .onConflictDoUpdate({
      set: { heardThrough: at(minute), sentThrough: at(minute) },
      target: sources.id,
    })
    .run();
const talk = (id: string, from: number, to: number) =>
  db
    .insert(conversations)
    .values({
      captureEndedAt: at(to),
      captureStartedAt: at(from),
      id: `00000000-0000-8000-8000-${id.padStart(12, "0")}`,
      sourceId: PENDANT,
    })
    .run();
const mapOf = (minute: number, seconds: number): JobMap => ({
  segments: [[+at(minute), +at(minute) + seconds * 1000]],
  separatorMs: 0,
});
async function send(page: number, minute: number, seconds = 20) {
  const bytes = pendantOgg(seconds);
  const answer = await storeFragment(
    db,
    s.audio,
    {
      audioSha256: sha256Hex(bytes),
      map: mapOf(minute, seconds),
      pages: [[page, page + 9]],
      sourceId: PENDANT,
    },
    bytes
  );
  if (typeof answer === "string") {
    throw new TypeError(answer);
  }
  return answer.id;
}
const outcomes = () =>
  Object.fromEntries(
    db
      .select()
      .from(heldPages)
      .all()
      .map((r) => [r.id, r.outcome])
  );

beforeEach(async () => {
  await s.held.stop();
  await s.worker.stop();
  env.reset();
  rmSync(join(folder, "holding"), { force: true, recursive: true });
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(join(folder, `holding.sqlite${suffix}`), { force: true });
  }
  Object.assign(speech, {
    blocks: 0,
    busy: false,
    cut: ([from, to]: [number, number]) => ({
      durationSeconds: to - from,
      embedding: axis(voice),
    }),
    failing: false,
    heard: {
      durationSeconds: 20,
      models: {},
      turns: [spokenTurn(0, 20, "en")],
      words: Array.from({ length: 20 }, (_, i) =>
        spokenWord(i + 0.5, `${SECRET}${i}`)
      ),
    },
    languages: [],
    meanwhile: () => undefined,
    meanwhileEmbed: undefined,
    ranges: [],
  });
  voice = 1;
  setSystemTime(at(60));
  db.$client.run(
    "insert into recording_choices (revision, at, voices, audio) values (1, ?, 'my_conversations', 'audio_and_words')",
    [T0 - HOUR]
  );
  loadRecordingChoices(db);
  teachOwner();
  heardThrough(60);
  s = world();
});
afterAll(async () => {
  setSystemTime();
  await s.held.stop();
  await s.worker.stop();
  await speech.server.stop(true);
  db.$client.run("delete from recording_choices");
  loadRecordingChoices(db);
  env.drop();
});

test("a conversation without the owner is heard here once, leaves no word, and goes 24 hours later", async () => {
  const id = await send(1, 0);
  await s.held.pass();
  await s.held.pass();
  expect(speech.blocks).toBe(1);
  expect(speech.languages).toEqual([false]);
  expect(heldBlocks(db)[0]?.voices).toMatchObject([{ turnIndex: 0 }]);
  for (const file of readdirSync(folder).filter((f) => /^holding\./.test(f))) {
    expect(readFileSync(join(folder, file)).includes(SECRET)).toBe(false);
  }
  setSystemTime(at(60 + 24 * 60 - 1));
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: null });
  setSystemTime(at(60 + 24 * 60));
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: "deleted" });
  expect(heldRecordings(db)).toEqual([]);
  expect(heldBlocks(db)).toEqual([]);
  expect(readdirSync(join(folder, "holding"))).toEqual([]);
  // Nothing of it ever reached the archive.
  expect(db.select().from(speechFragments).all()).toEqual([]);
  expect(db.select().from(transcriptionJobs).all()).toEqual([]);
});

test("the owner anywhere in a conversation keeps all of it, and no other", async () => {
  talk("1", 0, 10);
  talk("2", 30, 40);
  const before = await send(1, 1);
  const other = await send(40, 31);
  await s.held.pass();
  voice = 0;
  const owner = await send(20, 5);
  await s.held.pass();
  setSystemTime(at(60 + 8 * 24 * 60));
  await s.held.pass();
  expect(outcomes()).toEqual({
    [before]: "released",
    [other]: "deleted",
    [owner]: "released",
  });
  // They entered as they came, under their own ids, and nothing of them waits.
  expect(
    db
      .select()
      .from(speechFragments)
      .all()
      .toSorted((a, b) => +a.captureStart - +b.captureStart)
  ).toMatchObject([
    {
      audioSha256: sha256Hex(pendantOgg(20)),
      id: before,
      map: mapOf(1, 20),
      pages: [[1, 10]],
    },
    {
      audioSha256: sha256Hex(pendantOgg(20)),
      id: owner,
      map: mapOf(5, 20),
      pages: [[20, 29]],
    },
  ]);
  expect(heldRecordings(db)).toEqual([]);
  expect(readdirSync(join(folder, "holding"))).toEqual([]);
});

test("a later recording of a conversation already let in follows it, though its own voice is a stranger's", async () => {
  talk("1", 0, 10);
  voice = 0;
  await send(1, 1);
  await s.held.pass();
  voice = 3;
  const later = await send(20, 6);
  await s.held.pass();
  expect(outcomes()[later]).toBe("released");
});

// Leaves what entered as it is: nothing makes a job of it yet.
const pauseWorker = () => {
  const poke = spyOn(s.worker, "poke").mockImplementation(() => undefined);
  onTestFinished(() => poke.mockRestore());
};

test("a recording across a pause is cut there: strangers after it never enter", async () => {
  pauseWorker();
  // The owner until 0:08, the pendant paused, two strangers from 0:12, all in one recording.
  db.insert(conversations)
    .values([
      {
        captureEndedAt: new Date(T0 + 8000),
        captureStartedAt: at(0),
        id: crypto.randomUUID(),
        sourceId: PENDANT,
      },
      {
        captureEndedAt: new Date(T0 + 24_000),
        captureStartedAt: new Date(T0 + 12_000),
        id: crypto.randomUUID(),
        sourceId: PENDANT,
      },
    ])
    .run();
  const map: JobMap = {
    segments: [
      [T0, T0 + 8000],
      [T0 + 12_000, T0 + 24_000],
    ],
    separatorMs: 0,
  };
  speech.heard = {
    ...speech.heard,
    turns: [
      spokenTurn(0, 8, "en"),
      { ...spokenTurn(8, 20, "en"), speaker: "9" },
    ],
  };
  speech.cut = ([from, to]) => ({
    durationSeconds: to - from,
    embedding: axis(from < 8 ? 0 : 3),
  });
  const bytes = pendantOgg(20);
  await storeFragment(
    db,
    s.audio,
    {
      audioSha256: sha256Hex(bytes),
      map,
      pages: [[1, 10]],
      sourceId: PENDANT,
    },
    bytes
  );
  await s.held.pass();
  expect(Object.values(outcomes())).toEqual([null]);
  setSystemTime(at(60 + 24 * 60));
  await s.held.pass();
  expect(Object.values(outcomes())).toEqual(["released"]);
  const [kept] = db.select().from(speechFragments).all();
  expect(kept?.map.segments).toEqual([[T0, T0 + 8000]]);
  const audio = await s.audio.get(kept?.objectKey ?? "");
  expect(oggOpusSeconds(audio ?? new Uint8Array())).toBeCloseTo(8, 1);
});

test("a late quiet range on what entered: its pages may come again, and are judged again", async () => {
  pauseWorker();
  talk("1", 0, 10);
  voice = 0;
  const id = await send(1, 1);
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: "released" });
  db.insert(quietRanges)
    .values({
      endedAt: at(1.1),
      id: crypto.randomUUID(),
      source: "mac",
      startedAt: at(1),
    })
    .run();
  await cut(db, s.audio, +at(60), () => {
    throw new Error("nothing is left to admit");
  });
  expect(outcomes()).toEqual({ [id]: "lost" });
  expect(db.select().from(speechFragments).all()).toEqual([]);
  db.delete(quietRanges).run();
  const again = await send(1, 1);
  expect(again).not.toBe(id);
  expect(outcomes()[again]).toBeNull();
});

test("the archive's audio can't be written: what would enter waits, and enters later", async () => {
  voice = 0;
  const id = await send(1, 0);
  const put = spyOn(s.audio, "put").mockRejectedValue(new Error("full"));
  await s.held.pass();
  put.mockRestore();
  expect(outcomes()).toEqual({ [id]: null });
  expect(heldRecordings(db)).toHaveLength(1);
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: "released" });
});

test("cut off right after it entered, a start only deletes what waited: it is in the archive once", async () => {
  const id = await send(1, 0);
  const [recording] = heldRecordings(db);
  const audio = recording && (await heldAudio(db, recording));
  if (!audio) {
    throw new Error("nothing waits");
  }
  const enters = () =>
    releaseHeld(
      db,
      s.audio,
      recording,
      { audio, map: recording.map },
      () => true
    );
  expect(await enters()).toBe(true);
  expect(await enters()).toBe(false);
  expect(heldRecordings(db)).toHaveLength(1);
  await recoverHolding(db);
  expect(heldRecordings(db)).toEqual([]);
  expect(outcomes()).toEqual({ [id]: "released" });
  const [fragment, ...others] = db.select().from(speechFragments).all();
  expect(others).toEqual([]);
  expect(await s.audio.get(fragment?.objectKey ?? "")).toEqual(audio);
  // Sent again, it is known.
  expect(await send(1, 0)).toBe(id);
});

test("speech that comes before any timeline of its source isn't even heard until it does", async () => {
  db.delete(sources).run();
  voice = 0;
  const id = await send(1, 0, 130);
  await s.held.pass();
  setSystemTime(at(60 + 6 * 24 * 60));
  await s.held.pass();
  expect(speech.blocks).toBe(0);
  expect(outcomes()).toEqual({ [id]: null });
  heardThrough(60);
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: "released" });
});

// A conversation of 0:00 to 10:00 becomes two, parted at `minute`.
const splitAt = (minute: number) => {
  db.update(conversations)
    .set({ captureEndedAt: at(minute) })
    .run();
  talk("2", minute, 10);
};

test("a conversation split after its owner's part entered: what comes late of the other part isn't theirs", async () => {
  talk("1", 0, 10);
  voice = 0;
  await send(1, 1);
  await s.held.pass();
  voice = 3;
  const inside = await send(20, 6);
  await s.held.pass();
  expect(outcomes()[inside]).toBe("released");
  splitAt(4);
  const [stranger, near] = [await send(40, 8), await send(60, 2)];
  await s.held.pass();
  expect(outcomes()).toMatchObject({ [near]: "released", [stranger]: null });
});

test("a conversation split while its audio is written: the stranger's part doesn't enter", async () => {
  talk("1", 0, 10);
  voice = 3;
  const stranger = await send(20, 6);
  await s.held.pass();
  voice = 0;
  await send(1, 1);
  const put = s.audio.put.bind(s.audio);
  const writing = spyOn(s.audio, "put").mockImplementation(async (...file) => {
    writing.mockRestore();
    await put(...file);
    splitAt(4);
  });
  await s.held.pass();
  await s.held.pass();
  expect(outcomes()[stranger]).toBeNull();
  const others = Object.values({ ...outcomes(), [stranger]: undefined });
  expect(others.filter(Boolean)).toEqual(["released"]);
});

test("the owner speaking on across a split is heard on both sides of it: nothing is cut", async () => {
  pauseWorker();
  talk("1", 0, 10);
  splitAt(9 / 60);
  voice = 0;
  const id = await send(1, 0);
  await s.held.pass();
  expect(speech.ranges).toContainEqual([
    [0.5, 9],
    [9, 19.8],
  ]);
  expect(outcomes()).toEqual({ [id]: "released" });
  expect(db.select().from(speechFragments).all()[0]?.map).toEqual(mapOf(0, 20));
});

test("a drawn-out word across the split: the owner is still heard on both sides", async () => {
  pauseWorker();
  talk("1", 0, 10);
  splitAt(9 / 60);
  voice = 0;
  speech.heard = {
    ...speech.heard,
    words: [
      ...Array.from({ length: 7 }, (_, i) => spokenWord(i, "early")),
      { ...spokenWord(7, "long"), end: 11 },
      ...Array.from({ length: 8 }, (_, i) => spokenWord(i + 11.5, "late")),
    ],
  };
  const id = await send(1, 0);
  await s.held.pass();
  expect(speech.ranges.at(-1)).toHaveLength(2);
  expect(outcomes()).toEqual({ [id]: "released" });
  expect(db.select().from(speechFragments).all()[0]?.map).toEqual(mapOf(0, 20));
});

// What sounded like the owner at minute 1 was a voice note being played.
const played = () =>
  db
    .insert(quietRanges)
    .values({
      endedAt: at(2),
      id: "played",
      source: "playback",
      startedAt: at(1),
    })
    .run();

test("the owner's voice was only played, known while it enters: nobody else enters for it", async () => {
  talk("1", 0, 10);
  voice = 3;
  const stranger = await send(20, 6);
  await s.held.pass();
  voice = 0;
  await send(1, 1);
  const put = s.audio.put.bind(s.audio);
  const writing = spyOn(s.audio, "put").mockImplementation(async (...file) => {
    writing.mockRestore();
    await put(...file);
    played();
  });
  await s.held.pass();
  await s.held.pass();
  expect(outcomes()[stranger]).toBeNull();
});

test("the owner's voice was only played, known while somebody enters for it later: they don't", async () => {
  talk("1", 0, 10);
  voice = 0;
  await send(1, 1);
  await s.held.pass();
  voice = 3;
  const stranger = await send(20, 6);
  const put = s.audio.put.bind(s.audio);
  const writing = spyOn(s.audio, "put").mockImplementation(async (...file) => {
    writing.mockRestore();
    await put(...file);
    played();
  });
  await s.held.pass();
  await s.held.pass();
  expect(outcomes()[stranger]).toBeNull();
});

test("the owner's voice was only played, known after it entered: nobody enters later for it", async () => {
  talk("1", 0, 10);
  voice = 0;
  await send(1, 1);
  await s.held.pass();
  played();
  voice = 3;
  const stranger = await send(20, 6);
  await s.held.pass();
  expect(outcomes()[stranger]).toBeNull();
});

test("where conversations part isn't known yet: the owner's recording waits for it", async () => {
  voice = 0;
  setSystemTime(at(2));
  heardThrough(0);
  const id = await send(1, 0);
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: null });
  heardThrough(2);
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: "released" });
});

test("for people who agreed no whole conversation enters", async () => {
  db.$client.run("update recording_choices set voices = 'people_who_agreed'");
  loadRecordingChoices(db);
  voice = 0;
  const id = await send(1, 0);
  await s.held.pass();
  setSystemTime(at(60 + 8 * 24 * 60));
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: null });
});

test("a block is judged again right before it would go", async () => {
  voice = 5;
  const id = await send(1, 0);
  await s.held.pass();
  // The owner's profile learned another way they sound.
  db.update(ownerVoice)
    .set({ embedding: axis(5) })
    .run();
  setSystemTime(at(60 + 25 * 60));
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: "released" });
});

test("a part nobody could hear holds its whole conversation back, for 7 days", async () => {
  talk("1", 0, 10);
  const heard = await send(1, 1);
  await s.held.pass();
  speech.failing = true;
  const unheard = await send(20, 5);
  await s.held.pass();
  setSystemTime(at(60 + 3 * 24 * 60));
  await s.held.pass();
  expect(outcomes()).toEqual({ [heard]: null, [unheard]: null });
  setSystemTime(at(60 + 7 * 24 * 60));
  await s.held.pass();
  expect(outcomes()).toEqual({ [heard]: null, [unheard]: "deleted" });
  await s.held.pass();
  expect(outcomes()).toEqual({ [heard]: "deleted", [unheard]: "deleted" });
});

test("without the owner's voice taught, silence about it is not a stranger", async () => {
  db.delete(ownerVoice).run();
  const id = await send(1, 0);
  await s.held.pass();
  setSystemTime(at(60 + 6 * 24 * 60));
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: null });
  setSystemTime(at(60 + 7 * 24 * 60));
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: "deleted" });
});

test("one recording the service fails on lets the next be heard; a busy service is asked again", async () => {
  await send(1, 0);
  await send(20, 10);
  speech.busy = true;
  await s.held.pass();
  expect(heldBlocks(db).map((b) => b.refusedAt)).toEqual([null, null]);
  speech.busy = false;
  let calls = 0;
  speech.meanwhile = () => {
    calls += 1;
    speech.failing = calls === 1;
  };
  await s.held.pass();
  expect(heldBlocks(db).filter((b) => b.voices)).toHaveLength(1);
  await s.held.pass();
  expect(calls).toBe(2);
  setSystemTime(at(121));
  await s.held.pass();
  expect(heldBlocks(db).filter((b) => b.voices)).toHaveLength(2);
});

test("a recording that can't be read as it came is not judged, and holds back no other", async () => {
  const ids = [await send(1, 0), await send(20, 10), await send(40, 20)];
  const file = (i: number) => join(folder, "holding", `${ids[i]}.ogg`);
  // One no program can read (a folder in its place), one cut short.
  rmSync(file(0));
  mkdirSync(file(0));
  writeFileSync(file(1), readFileSync(file(1)).subarray(0, -1));
  await s.held.pass();
  const blocks = heldBlocks(db);
  expect(blocks.filter((b) => b.refusedAt)).toHaveLength(2);
  expect(blocks.filter((b) => b.voices)).toHaveLength(1);
  setSystemTime(at(60 + 2 * 24 * 60));
  await s.held.pass();
  expect(Object.values(outcomes()).filter(Boolean)).toEqual(["deleted"]);
});

test("a late quiet range takes back what it touches, heard or not, and its pages may come again", async () => {
  const quiet = await send(1, 0);
  const near = await send(20, 0.4);
  await s.held.pass();
  expect(heldBlocks(db)).toHaveLength(1);
  db.insert(quietRanges)
    .values({
      endedAt: new Date(T0 + 10_000),
      id: crypto.randomUUID(),
      source: "mac",
      startedAt: new Date(T0 + 5000),
    })
    .run();
  await s.held.pass();
  expect(outcomes()).toEqual({ [near]: null, [quiet]: "lost" });
  // What was heard of both is gone, and the other alone is heard again.
  expect(speech.blocks).toBe(2);
  expect(heldBlocks(db)).toHaveLength(1);
  expect(await send(1, 0)).not.toBe(quiet);
});

test("a quiet range that comes while a block is heard keeps its voices from being read", async () => {
  await send(1, 0);
  speech.meanwhile = () => {
    db.insert(quietRanges)
      .values({
        endedAt: at(1),
        id: crypto.randomUUID(),
        source: "mac",
        startedAt: at(0),
      })
      .run();
  };
  await s.held.pass();
  expect(speech.ranges).toEqual([]);
  expect(heldBlocks(db)[0]?.voices ?? null).toBeNull();
});

test("a quiet range that comes while the last voices are read takes the recording back at once", async () => {
  const id = await send(1, 0);
  speech.meanwhileEmbed = () => {
    db.insert(quietRanges)
      .values({
        endedAt: at(1),
        id: crypto.randomUUID(),
        source: "mac",
        startedAt: at(0),
      })
      .run();
  };
  await s.held.pass();
  expect(speech.ranges).toHaveLength(1);
  expect(outcomes()).toEqual({ [id]: "lost" });
  expect(heldBlocks(db)).toEqual([]);
});

test("a quiet range that comes while another is applied still takes its recording back, due or not", async () => {
  const [first, second] = [await send(1, 0), await send(20, 10)];
  await s.held.pass();
  setSystemTime(at(60 + 25 * 60));
  heardThrough(60 + 25 * 60);
  const last = await send(40, 60 + 24 * 60);
  const quiet = (minute: number) =>
    `insert into quiet_ranges (id, source, started_at, ended_at, created_at)
     values ('${crypto.randomUUID()}', 'mac', ${+at(minute)}, ${+at(minute + 1)}, 0)`;
  // The second range comes the moment the first takes its recording back.
  db.$client
    .run(`create temp trigger meanwhile after update of outcome on main.held_pages
    when new.id = '${first}' begin ${quiet(10)}; end`);
  speech.meanwhileEmbed = () => {
    db.$client.run(quiet(0));
    speech.meanwhileEmbed = undefined;
  };
  await s.held.pass();
  db.$client.run("drop trigger meanwhile");
  expect(outcomes()).toEqual({
    [first]: "lost",
    [last]: null,
    [second]: "lost",
  });
});

test("a button press or a wake closes a waiting block as it closes any other", async () => {
  const closes = async (mark: () => void) => {
    // 25 seconds in: 5 after the last word, 30 being what silence alone takes.
    setSystemTime(at(25 / 60));
    heardThrough(25 / 60);
    const id = await send(1, 0);
    await s.held.pass();
    expect(heldBlocks(db)).toEqual([]);
    mark();
    await s.held.pass();
    const closed = heldBlocks(db).length;
    await settleHeld(db, [id], "deleted");
    db.delete(heldPages).run();
    return closed;
  };
  expect(
    await closes(() => {
      recordPress(db, {
        id: crypto.randomUUID(),
        pressedAt: at(10 / 60),
        sourceId: PENDANT,
      });
    })
  ).toBe(1);
  db.delete(buttonPresses).run();
  setSwitches(db, { heyLife: true });
  expect(
    await closes(() => {
      s.worker.markWake({ end: T0 + 1500, sourceId: PENDANT, start: T0 + 500 });
    })
  ).toBe(1);
});

test("a voice that couldn't be read is not a stranger's: its block is heard again", async () => {
  speech.cut = () => null;
  const id = await send(1, 0);
  await s.held.pass();
  expect(heldBlocks(db)[0]).toMatchObject({ checkedAt: null, voices: [] });
  setSystemTime(at(60 + 25 * 60));
  await s.held.pass();
  expect(speech.blocks).toBe(2);
  expect(outcomes()).toEqual({ [id]: null });
});

test("the owner heard beside a voice nobody can read lets the recording in", async () => {
  speech.heard = {
    ...speech.heard,
    turns: [
      spokenTurn(0, 10, "en"),
      { ...spokenTurn(10, 20, "en"), speaker: "9" },
    ],
  };
  speech.cut = ([from, to]) =>
    from < 10 ? { durationSeconds: to - from, embedding: axis(0) } : null;
  const id = await send(1, 0);
  await s.held.pass();
  expect(speech.ranges[0]).toHaveLength(2);
  setSystemTime(at(60 + 8 * 24 * 60));
  // Not heard again and again for it.
  await s.held.pass();
  expect(speech.blocks).toBe(1);
  expect(outcomes()).toEqual({ [id]: "released" });
});

test("the owner read in a first call is enough when a later one fails", async () => {
  // One call carries 25 voices.
  speech.heard = {
    durationSeconds: 130,
    models: {},
    turns: Array.from({ length: 26 }, (_, i) => ({
      ...spokenTurn(i * 5, i * 5 + 5, "en"),
      speaker: String(i),
    })),
    words: Array.from({ length: 130 }, (_, i) => spokenWord(i + 0.5, `w${i}`)),
  };
  speech.cut = ([from, to]) => ({
    durationSeconds: to - from,
    embedding: axis(from < 5 ? 0 : 3),
  });
  speech.meanwhileEmbed = () => {
    speech.busy = speech.ranges.length === 1;
  };
  const id = await send(1, 0, 130);
  await s.held.pass();
  expect(speech.ranges.map((r) => r.length)).toEqual([25]);
  expect(outcomes()).toEqual({ [id]: "released" });
});

test("a recording whose file can't be deleted yet is over all the same, and goes later", async () => {
  const id = await send(1, 0);
  const file = join(folder, "holding", `${id}.ogg`);
  // A folder in its place can't be deleted as a file is.
  const bytes = readFileSync(file);
  rmSync(file);
  mkdirSync(file);
  await settleHeld(db, [id], "deleted");
  expect(existsSync(file)).toBe(true);
  db.insert(quietRanges)
    .values({
      endedAt: at(1),
      id: crypto.randomUUID(),
      source: "mac",
      startedAt: at(0),
    })
    .run();
  await s.held.pass();
  // Neither heard again nor opened to a new upload.
  expect(speech.blocks).toBe(0);
  expect(outcomes()).toEqual({ [id]: "deleted" });
  rmSync(file, { recursive: true });
  writeFileSync(file, bytes);
  await s.held.pass();
  expect(existsSync(file)).toBe(false);
  expect(heldRecordings(db)).toEqual([]);
});

test("the 24 hours run from the first check that could tell, not from when it was heard", async () => {
  const taught = db.select().from(ownerVoice).all();
  db.delete(ownerVoice).run();
  const id = await send(1, 0);
  await s.held.pass();
  setSystemTime(at(60 + 48 * 60));
  db.insert(ownerVoice).values(taught).run();
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: null });
  setSystemTime(at(60 + 72 * 60));
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: "deleted" });
  expect(speech.blocks).toBe(1);
});

test("a block first heard after a week still waits its 24 hours", async () => {
  speech.busy = true;
  const id = await send(1, 0);
  setSystemTime(at(60 + 7 * 24 * 60 - 60));
  speech.busy = false;
  await s.held.pass();
  setSystemTime(at(60 + 7 * 24 * 60));
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: null });
  setSystemTime(at(60 + 8 * 24 * 60 - 60));
  await s.held.pass();
  expect(outcomes()).toEqual({ [id]: "deleted" });
});

test("a block is heard in the order it was captured, whatever its recordings' ids", async () => {
  // Each a different length, so any other order is other audio.
  const lengths = [4, 7, 5, 8, 6, 9];
  for (const [i, seconds] of lengths.entries()) {
    await send(1 + i * 20, i * 0.4, seconds);
  }
  let heard: Uint8Array | undefined;
  speech.onSent = (path, _, audio) => {
    heard = path === "/transcribe" ? audio : heard;
  };
  await s.held.pass();
  speech.onSent = undefined;
  expect(heldBlocks(db)).toHaveLength(1);
  const inOrder = joinOggOpus(
    lengths.map((seconds, i) => ({
      audio: pendantOgg(seconds),
      map: mapOf(i * 0.4, seconds),
    }))
  );
  expect(sha256Hex(heard ?? "")).toBe(sha256Hex(inOrder?.audio ?? "none"));
});

test("a speech service anywhere but this computer never gets a waiting recording", async () => {
  await send(1, 0);
  s = world({ IDENTITY_URL: `http://speech.invalid:${speech.server.port}` });
  const sent = spyOn(globalThis, "fetch");
  await s.held.pass();
  expect(sent).not.toHaveBeenCalled();
  sent.mockRestore();
  expect(heldBlocks(db)[0]?.voices).toBeNull();
});

test("a start after a crash in the middle of a deletion ends it", async () => {
  const id = await send(1, 0);
  await s.held.pass();
  db.$client.run(
    "update held_pages set outcome = 'deleted', settled_at = 1 where id = ?",
    [id]
  );
  await recoverHolding(db);
  expect(heldBlocks(db)).toEqual([]);
  expect(readdirSync(join(folder, "holding"))).toEqual([]);
});

test("what waits is work not finished: for its conversation, and for a button press in it", async () => {
  talk("1", 0, 10);
  talk("2", 30, 40);
  const id = await send(1, 1);
  recordPress(db, {
    id: crypto.randomUUID(),
    pressedAt: at(2),
    sourceId: PENDANT,
  });
  const busy = () =>
    readConversationFacts<{ busy: number; id: string }>(
      db,
      0,
      db
        .select()
        .from(conversations)
        .all()
        .map((c) => c.id)
    )
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .map((c) => c.busy);
  expect(busy()).toEqual([1, 0]);
  expect(settlePendingPresses(db)).toEqual([]);
  const before = latestSeq(db);
  await settleHeld(db, [id], "deleted");
  expect(busy()).toEqual([0, 0]);
  expect(settlePendingPresses(db)).toHaveLength(1);
  // Where the conversation stands is read again.
  expect(
    db.$client
      .query("select kind from change_log where seq > ? order by seq")
      .values(before)
  ).toEqual([["conversation"], ["press"]]);
});

test("with no choice stored a pass does nothing", async () => {
  db.$client.run("delete from recording_choices");
  loadRecordingChoices(db);
  await send(1, 0);
  await s.held.pass();
  expect(speech.blocks).toBe(0);
  expect(existsSync(join(folder, "holding.sqlite"))).toBe(false);
});
