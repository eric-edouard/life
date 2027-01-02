import { afterAll, describe, expect, it, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  pageFixture,
  turnFixture,
  voiceServer,
} from "../test-data/store-fixtures";
import { voiceDbOf } from "../test-data/voice-store-test-db";
import { apply } from "./voice-server-feed";
import {
  answerNamingQueue,
  hasHeardOwner,
  namingQueueGuessesOf,
  readJobMonths,
  readNamingQueue,
  readNamingQueueNow,
  readVoiceNames,
} from "./voice-server-speakers";
import { openStore, withStore } from "./voice-store";

const DANA = "00000000-0000-4000-8000-000000000001";
const KOFI = "00000000-0000-4000-8000-000000000002";
const item = {
  clips: [],
  conversations: 2,
  evidence: [],
  id: "job-1:speaker_1",
  isLikely: false,
  kind: "known_person" as const,
  likely: [DANA, KOFI],
  name: null,
  personId: DANA,
  voices: [],
  words: 400,
};
let queue: (jobs: string | null) => unknown = () => [item];
const server = voiceServer({
  "/naming-queue": (_: unknown, query: URLSearchParams): unknown =>
    queue(query.get("jobs")),
  "/naming-queue/answer": () => ({ ok: true }),
});
afterAll(() => server.close());

const ids = (q: { id: string }[]) => q.map((i) => i.id);
/** The voice server's queue held open: each GET waits until `answerGet` gives it its list. */
const held: ((list: unknown) => void)[] = [];
const holdQueue = () => {
  queue = () =>
    new Promise((r) => {
      held.push(r);
    });
};
/** Waits, a millisecond at a time, until `f` is true: no fixed sleep. */
const until = async (f: () => boolean | Promise<boolean>) => {
  while (!(await f())) {
    await Bun.sleep(1);
  }
};
const answerGet = async (list: unknown) => {
  await until(() => held.length > 0);
  held.shift()?.(list);
};
const shows = async (id: string) =>
  ids(await readNamingQueue()).join(",") === id;

test("the open requests' queue: the first read waits, then the last list comes at once with one read behind it; a failure keeps it and the next read retries", async () => {
  // One process for every test file: another may have kept a list first, so this server's shows on a later read.
  await until(() => shows("job-1:speaker_1"));
  holdQueue();
  // At once, twice: the kept list, with one read of the voice server behind it.
  expect(ids(await readNamingQueue())).toEqual(["job-1:speaker_1"]);
  expect(ids(await readNamingQueue())).toEqual(["job-1:speaker_1"]);
  await until(() => held.length > 0);
  expect(held.length).toBe(1);
  await answerGet([{ ...item, id: "job-2:speaker_1" }]);
  queue = () => [{ ...item, id: "job-2:speaker_1" }];
  await until(() => shows("job-2:speaker_1"));
  // Failed reads keep the list, and the next read tries again.
  let failed = 0;
  queue = () => {
    failed += 1;
    return [{ id: 1 }];
  };
  await until(async () => (await shows("job-2:speaker_1")) && failed >= 2);
  queue = () => [{ ...item, id: "job-4:A" }];
  await until(() => shows("job-4:A"));
  queue = () => [{ id: 1 }];
  await expect(readNamingQueueNow()).rejects.toThrow();
});

test("an answered voice leaves the kept list; a read started before the answer does not bring it back", async () => {
  const voice = { conversationId: "c1", jobId: "job-3", speakerLabel: "A" };
  const listed = [{ ...item, id: "job-3:A", voices: [voice] }];
  queue = () => listed;
  await until(() => shows("job-3:A"));
  holdQueue();
  expect(ids(await readNamingQueue())).toEqual(["job-3:A"]);
  await until(() => held.length === 1);
  await answerNamingQueue([voice], { kind: "stranger" });
  await answerGet(listed);
  // Every read until the display's old read has settled (a new one starts) shows the answered voice gone.
  const seen: string[][] = [];
  await until(async () => {
    seen.push(ids(await readNamingQueue()));
    return held.length > 0;
  });
  expect(seen.flat()).toEqual([]);
  await answerGet([]);
});

test("a voice's guesses: its best guess first, each once", () => {
  expect(namingQueueGuessesOf({ ...item, likely: [KOFI, DANA, KOFI] })).toEqual(
    [DANA, KOFI]
  );
});

test("a job's months run from its first conversation's start to its last turn; a job not held has none", async () => {
  await withStore((store) => {
    const db = voiceDbOf(store);
    for (const [id, start] of [
      ["c-months-2", "2026-09-01T00:10:00.000Z"],
      ["c-months", "2026-07-31T23:00:00.000Z"],
    ] as const) {
      db.run(
        "insert or replace into conversations (id, start_at, end_at, kind, state) values (?, ?, ?, 'speech', 'live')",
        [id, start, start]
      );
    }
    // The job's last turn sits in the later conversation: its months still start at the first one.
    for (const [i, conversation, at] of [
      [0, "c-months", "2026-07-31T23:30:00.000Z"],
      [1, "c-months-2", "2026-09-01T00:30:00.000Z"],
    ] as const) {
      db.run(
        "insert or replace into turns (job_id, turn_index, conversation_id, start_at) values ('j-months', ?, ?, ?)",
        [i, conversation, at]
      );
    }
  });
  expect(await readJobMonths(["j-months", "j-none"])).toEqual([
    "2026-07",
    "2026-08",
    "2026-09",
  ]);
});

test("the name voice server gave a person id is its newest turn's, found by id or by any name it gave", async () => {
  await withStore((store) => {
    const db = voiceDbOf(store);
    for (const [i, at, id, name] of [
      [0, "2026-10-02T00:00:00.000Z", "p-names-1", "Dana"],
      [1, "2026-10-01T00:00:00.000Z", "p-names-1", "Dani"],
      [2, "2026-10-03T00:00:00.000Z", "p-names-1", null],
      [3, "2026-10-01T00:00:00.000Z", "p-names-2", null],
    ] as const) {
      db.run(
        "insert or replace into turns (job_id, turn_index, conversation_id, start_at, person_id, person_name) values ('j-names', ?, 'c-months', ?, ?, ?)",
        [i, at, id, name]
      );
    }
  });
  // By id, and by a name it gave (any case): an id with no named turn has none.
  expect(await readVoiceNames(["p-names-1", "p-names-2"])).toEqual({
    "p-names-1": "Dana",
  });
  expect(await readVoiceNames([], ["dani"])).toEqual({ "p-names-1": "Dana" });
  expect(await readVoiceNames([])).toEqual({});
});

describe("voice-queue-progress", () => {
  const voice = { conversationId: "c1", jobId: DANA, speakerLabel: "A" };
  const match = { ...item, id: "match", voices: [voice] };
  const other = { ...item, id: "other" };
  const jobs = new Set([DANA]);
  const full = (filter: string | null): unknown =>
    filter === DANA ? [match] : [match, other];
  it("scoped reads keep the open requests whole and large reads stay complete", async () => {
    queue = full;
    await until(() => shows("match,other"));
    expect(ids(await readNamingQueue(jobs))).toStrictEqual(["match"]);
    expect(ids(await readNamingQueue())).toStrictEqual(["match", "other"]);
    const large = new Set(
      Array.from({ length: 129 }, () => crypto.randomUUID())
    );
    expect(ids(await readNamingQueueNow(large))).toStrictEqual([
      "match",
      "other",
    ]);
  });
  it("a late scoped reply cannot restore an answered voice", async () => {
    queue = full;
    await until(async () => (await readNamingQueue(jobs)).length === 1);
    holdQueue();
    await until(async () => {
      await readNamingQueue(jobs);
      return held.length === 1;
    });
    await answerNamingQueue([voice], { kind: "stranger" });
    await answerGet([match]);
    const seen: string[][] = [];
    await until(async () => {
      seen.push(ids(await readNamingQueue(jobs)));
      return held.length > 0;
    });
    await answerGet([]);
    expect(seen.flat()).toStrictEqual([]);
  });
});

test("cold-naming-queue-wait: a read that only shows gives up on the first queue and shows it once read; every other read waits for it", async () => {
  // A recording asked alone has its own cache, so its first read is cold whatever ran before.
  const jobs = new Set(["00000000-0000-4000-8000-0000000000c1"]);
  const voice = { conversationId: "c1", jobId: "job-9", speakerLabel: "A" };
  const listed = [{ ...item, id: "job-9:A", voices: [voice] }];
  holdQueue();
  let isRead = false;
  const whole = readNamingQueue(jobs).then((q) => {
    isRead = true;
    return ids(q);
  });
  expect(await readNamingQueue(jobs, 20)).toEqual([]);
  expect(await readNamingQueue(jobs, 20)).toEqual([]);
  // The read that answers a card or names a voice is still waiting, behind the one read of the voice server.
  expect([isRead, held.length]).toEqual([false, 1]);
  await answerGet(listed);
  expect(await whole).toEqual(["job-9:A"]);
  expect(ids(await readNamingQueue(jobs, 20))).toEqual(["job-9:A"]);
  await answerGet(listed);
});

test("cold-naming-queue-answered: an answer sent while the given-up read goes on is not undone when it lands", async () => {
  const jobs = new Set(["00000000-0000-4000-8000-0000000000c2"]);
  const voice = { conversationId: "c1", jobId: "job-8", speakerLabel: "A" };
  holdQueue();
  expect(await readNamingQueue(jobs, 20)).toEqual([]);
  await answerNamingQueue([voice], { kind: "stranger" });
  await answerGet([{ ...item, id: "job-8:A", voices: [voice] }]);
  // Until a read behind the old one starts, and it finds the voice gone.
  const seen: string[][] = [];
  await until(async () => {
    seen.push(ids(await readNamingQueue(jobs, 5)));
    return held.length > 0;
  });
  expect(seen.flat()).toEqual([]);
  await answerGet([]);
});

// fresh-install-voice-not-set-up: a fresh install hears no turn of his until his voice is set up.
test("hasHeardOwner: false with no store or only unknown and other voices, true once one turn is his", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-voice-"));
  expect(hasHeardOwner(dir)).toBe(false);
  const store = openStore(dir);
  const at = "2026-12-01T10:00:00.000Z";
  const page = (turns: ReturnType<typeof turnFixture>[]) =>
    apply(store, pageFixture({ turns }), at);
  page([turnFixture(0, at, null, null), turnFixture(1, at, DANA, "Dana")]);
  expect(hasHeardOwner(dir)).toBe(false);
  page([turnFixture(2, at, KOFI, "Me", "c1", true)]);
  expect(hasHeardOwner(dir)).toBe(true);
  store.close();
});
