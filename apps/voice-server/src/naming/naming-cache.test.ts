import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  mock,
  setSystemTime,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";

import { clock } from "@life/server/src/core/clock";
import {
  conversations,
  people,
  speakerAssignments,
  voiceSamples,
} from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";

import { seedConversation, testDb } from "../../test-support/testing";
import { assign } from "../speakers/owner-actions";
import { readSpeakerProfiles } from "../speakers/profiles";
import { recognize } from "../speakers/recognize";
import {
  latestSeq,
  latestSeqOf,
  logChange,
  VOICE_CHANGE_KINDS,
} from "../store/housekeeping/change-log";
import { keepServerSamples } from "../store/people/samples";
import { VOICE_MAP_WORKER_URL } from "../worker-urls";
import { MAP_RETRY_DELAY, queueCache } from "./naming-cache";
import type { NamingCard } from "./naming-card";
import { namingQueue } from "./naming-queue";

let env: ReturnType<typeof testDb>;
beforeAll(() => {
  env = testDb();
});
beforeEach(() => {
  env.reset();
});
afterAll(() => {
  env.drop();
});

const caches: ReturnType<typeof queueCache>[] = [];
const cache = () => {
  const queue = queueCache(env.db, VOICE_MAP_WORKER_URL);
  caches.push(queue);
  return queue;
};
afterEach(async () => {
  for (const queue of caches.splice(0)) {
    queue.close();
  }
  await Bun.sleep(20);
});
async function ready(queue: ReturnType<typeof queueCache>) {
  for (let i = 0; i < 1000; i += 1) {
    const map = queue.map();
    if (map && map.building !== true) {
      return map;
    }
    await Bun.sleep(5);
  }
  throw new Error("Voice map worker did not finish");
}

// A guest's voice of `count` turns, 350 words each; `sampled` false is a voice with no samples.
function seed(count = 2, sampled = true) {
  env.db
    .insert(people)
    .values({ isOwner: true, name: "Owner" })
    .onConflictDoNothing()
    .run();
  const turns = Array.from({ length: count }, (_, i) => i).map((i) => ({
    end: i * 10 + 9,
    speakerId: "guest",
    start: i * 10,
    text: "word ".repeat(350),
  }));
  const held = seedConversation(env.db, turns, {
    words: turns.flatMap((t) =>
      Array.from({ length: 350 }, (_, i) => ({
        ...t,
        end: t.start + (i + 1) / 100,
        logprob: null,
        spacing: " ",
        start: t.start + i / 100,
        text: "word",
      }))
    ),
  });
  if (!sampled) {
    return held;
  }
  env.db
    .insert(voiceSamples)
    .values(
      turns.map((_, turnIndex) => ({
        conversationId: held.id,
        durationSeconds: 9,
        embedding: [1, 0],
        jobId: held.jobId,
        modelId: "test",
        modelRevision: "r1",
        speakerLabel: "guest",
        turnIndex,
      }))
    )
    .run();
  return held;
}

test("the map is read-only and cached per queue build, then follows logged changes", async () => {
  const held = seed();
  const queue = cache();
  const before = env.db.$client.serialize();
  const first = await ready(queue);
  expect(first.cards).toHaveLength(1);
  expect(queue.map()).toEqual(first);
  expect(env.db.$client.serialize()).toEqual(before);
  const person = env.db
    .insert(people)
    .values({ name: "Guest" })
    .returning()
    .get();
  logChange(env.db, "person", person.id);
  const renamed = await ready(queue);
  expect(renamed).not.toBe(first);
  expect(renamed.people.some((p) => p.name === "Guest")).toBe(true);
  expect(queue.map()).toEqual(renamed);
  env.db
    .update(conversations)
    .set({ retiredAt: new Date("2026-10-02T00:00:00Z") })
    .where(eq(conversations.id, held.id))
    .run();
  logChange(env.db, "conversation", held.id);
  expect((await ready(queue)).cards).toEqual([]);
});

test("only the main label group is a phone card; recognized turn groups stay on the map", async () => {
  const held = seed();
  env.db
    .insert(speakerAssignments)
    .values({
      candidateId: randomUUID(),
      jobId: held.jobId,
      source: "recognized",
      speakerLabel: "guest",
      status: "unknown",
      turnIndex: 1,
    })
    .run();
  const queue = cache();
  const [card] = await queue.items();
  expect(await queue.items()).toHaveLength(1);
  expect(card?.voices).toEqual([
    { conversationId: held.id, jobId: held.jobId, speakerLabel: "guest" },
  ]);
  expect(card?.words).toBe(350);
  expect(card?.clips.map((c) => c.turnIndex)).toEqual([0]);
  expect((await ready(queue)).cards).toHaveLength(2);
});

test("new samples refresh the cached map even when an owner-named job needs no recognition change", async () => {
  env.db.insert(people).values({ isOwner: true, name: "Owner" }).run();
  const held = seedConversation(env.db, [
    { end: 10, speakerId: "guest", start: 0, text: "Made-up speech." },
  ]);
  const personId = randomUUID();
  assign(env.db, {
    jobId: held.jobId,
    speakerLabel: "guest",
    target: { id: personId, kind: "new", name: "Guest" },
    turnIndex: null,
  });
  const queue = cache();
  const before = await ready(queue);
  expect(before.models).toEqual([]);
  expect(recognize(env.db, held.jobId)).toBe(false);
  const sample = {
    conversationId: held.id,
    durationSeconds: 10,
    embedding: [1, 0],
    jobId: held.jobId,
    modelId: "test",
    modelRevision: "r1",
    speakerLabel: "guest",
    turnIndex: 0,
  };
  keepServerSamples(env.db, held.jobId, [sample]);
  expect(recognize(env.db, held.jobId)).toBe(false);
  const after = await ready(queue);
  expect(after).not.toBe(before);
  expect(after.models[0]?.model).toBe("test@r1");
  expect(after.models[0]?.points.map((p) => p.personId)).toEqual([
    personId,
    personId,
  ]);
  expect(queue.map()).toEqual(after);
  keepServerSamples(env.db, held.jobId, [sample]);
  expect(queue.map()).toEqual(after);
});

test("one queue reader decodes a voice once and deduplicates repeated conversation references", () => {
  const { jobId } = seed();
  const reader = readSpeakerProfiles(env.db);
  const voice = { jobId, speakerLabel: "guest" };
  const first = reader.samples([voice]);
  expect(first).toHaveLength(2);
  const repeated = reader.samples([voice, voice]);
  expect(repeated).toEqual(first);
  expect(repeated[0]).toBe(first[0]);
  expect(reader.rank([voice, voice], null)).toHaveLength(2);
});

class FakeWorker extends EventTarget implements Worker {
  kind: string | undefined;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  threadId = 0;
  readonly postCalls: unknown[] = [];
  referenced = true;
  terminated = false;

  terminate(): void {
    this.terminated = true;
  }

  ref(): void {
    this.referenced = true;
  }

  unref(): void {
    this.referenced = false;
  }

  postMessage(message: unknown) {
    this.postCalls.push(message);
    if (
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      typeof message.kind === "string" &&
      message.kind !== ""
    ) {
      this.kind = message.kind;
    }
  }
}

async function runFailedRebuildTest(
  retry: "revision" | "backoff" | "write during build"
) {
  seed();
  const workers: FakeWorker[] = [];
  const originalWorker = globalThis.Worker;
  const spawn = mock(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  });
  Object.defineProperty(globalThis, "Worker", {
    configurable: true,
    value: spawn,
    writable: true,
  });
  const now = clock().getTime();
  setSystemTime(now);
  try {
    const queue = cache();
    expect(queue.map()).toBeNull();
    const [mapWorker] = workers;
    if (!mapWorker) {
      throw new Error("missing map worker");
    }
    const snapshot = namingQueue(env.db).projection();
    mapWorker.onmessage?.(
      new MessageEvent("message", {
        data: { seen: latestSeq(env.db), value: snapshot },
      })
    );
    const displayed = queue.map();
    expect(displayed).toEqual({ ...snapshot, building: false });
    expect(displayed).not.toBe(snapshot);

    // Items runs on its own independent worker and is not starved by a stalled map build.
    const itemsPromise = queue.items();
    const [, itemsWorker] = workers;
    if (!itemsWorker) {
      throw new Error("missing items worker");
    }
    const initialItems = namingQueue(env.db).items();
    itemsWorker.onmessage?.(
      new MessageEvent("message", {
        data: { seen: latestSeq(env.db), value: initialItems },
      })
    );
    expect(await itemsPromise).toEqual(initialItems);

    logChange(env.db, "person", "changed");
    const items = queue.items();
    expect(queue.map()?.building).toBe(true);
    expect(displayed?.building).toBe(false);
    expect(snapshot).not.toHaveProperty("building");
    if (retry === "write during build") {
      logChange(env.db, "person", "newer");
    }
    mapWorker.onerror?.(
      new ErrorEvent("error", { message: "failed map rebuild" })
    );
    itemsWorker.onerror?.(
      new ErrorEvent("error", { message: "failed items rebuild" })
    );
    await expect(items).rejects.toThrow("could not build");
    return { now, queue, spawn, workers };
  } catch (error) {
    Object.defineProperty(globalThis, "Worker", {
      configurable: true,
      value: originalWorker,
      writable: true,
    });
    setSystemTime();
    throw error;
  }
}

async function finishRetryVerification(
  queue: ReturnType<typeof cache>,
  spawn: ReturnType<typeof mock>,
  workers: FakeWorker[],
  originalWorker: typeof Worker
) {
  try {
    expect(queue.map()?.building).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(3);
    const retryItems = queue.items();
    expect(spawn).toHaveBeenCalledTimes(4);
    const nextItemsWorker = workers[3];
    if (!nextItemsWorker) {
      throw new Error("missing replacement items worker");
    }
    nextItemsWorker.onerror?.(
      new ErrorEvent("error", { message: "failed again" })
    );
    await expect(retryItems).rejects.toThrow("could not build");
    expect(spawn).toHaveBeenCalledTimes(4);
  } finally {
    Object.defineProperty(globalThis, "Worker", {
      configurable: true,
      value: originalWorker,
      writable: true,
    });
    setSystemTime();
  }
}

test.each(["revision", "backoff"] as const)(
  "failed rebuild rejects stale items and retries only after %s",
  async (retry) => {
    const originalWorker = globalThis.Worker;
    const { now, queue, spawn, workers } = await runFailedRebuildTest(retry);
    try {
      for (let i = 0; i < 3; i += 1) {
        expect(queue.map()?.building).toBe(false);
      }
      await expect(queue.items()).rejects.toThrow("could not build");
      expect(spawn).toHaveBeenCalledTimes(2);
      setSystemTime(now + MAP_RETRY_DELAY - 1);
      queue.map();
      expect(spawn).toHaveBeenCalledTimes(2);
      if (retry === "revision") {
        logChange(env.db, "person", "newer");
      } else {
        setSystemTime(now + MAP_RETRY_DELAY);
      }
    } finally {
      await finishRetryVerification(queue, spawn, workers, originalWorker);
    }
  }
);

test("failed rebuild rejects stale items and retries only after write during build", async () => {
  const originalWorker = globalThis.Worker;
  const { queue, spawn, workers } =
    await runFailedRebuildTest("write during build");
  expect(workers).toHaveLength(2);
  await finishRetryVerification(queue, spawn, workers, originalWorker);
});

// A write and a reader during the items build wait for it: no second worker, no second build posted.
const readDuringBuild = (
  queue: ReturnType<typeof cache>,
  workers: unknown[],
  postCalls: unknown[]
): { started: number[]; waiting: Promise<NamingCard[]> } => {
  logChange(env.db, "person", "during");
  const waiting = Promise.resolve(queue.items());
  return { started: [workers.length, postCalls.length], waiting };
};

test("voice-naming-one-build-in-flight: unrelated change-log writes (mac, switches) do not invalidate cached items or map, a slow map never blocks items, and readers during a build start no second one", async () => {
  seed();
  const workers: FakeWorker[] = [];
  const originalWorker = globalThis.Worker;
  const spawn = mock(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  });
  Object.defineProperty(globalThis, "Worker", {
    configurable: true,
    value: spawn,
    writable: true,
  });
  try {
    const queue = cache();
    // Start a map build and never finish it (simulating slow 3D PCA).
    expect(queue.map()).toBeNull();
    expect(workers).toHaveLength(1);
    expect(workers[0]?.kind).toBe("projection");

    // Naming queue completes on its own worker while map is still building.
    const itemsPromise = queue.items();
    expect(workers).toHaveLength(2);
    const [, itemsWorker] = workers;
    expect(itemsWorker?.kind).toBe("items");
    if (!itemsWorker) {
      throw new Error("missing items worker");
    }
    const during = readDuringBuild(queue, workers, itemsWorker.postCalls);
    expect(during.started).toStrictEqual([2, 1]);
    const expected = namingQueue(env.db).items();
    itemsWorker.onmessage?.(
      new MessageEvent("message", {
        data: { seen: latestSeq(env.db), value: expected },
      })
    );
    expect(await itemsPromise).toEqual(expected);
    expect(await during.waiting).toBe(await itemsPromise);

    // Unrelated change-log kinds do not trigger a rebuild of items.
    const beforeCalls = itemsWorker.postCalls.length;
    logChange(env.db, "mac", "mac");
    logChange(env.db, "switches", "switches");
    logChange(env.db, "vocabulary", "vocabulary");
    expect(await queue.items()).toEqual(expected);
    expect(itemsWorker.postCalls.length).toBe(beforeCalls);

    // A relevant change makes `itemsStale()` return the warm snapshot immediately while triggering a background rebuild.
    logChange(env.db, "job", "job-dirty");
    const staleResult = await queue.itemsStale();
    expect(staleResult).toEqual(expected);
    expect(itemsWorker.postCalls.length).toBe(beforeCalls + 1);

    // After an owner answer (`invalidateStale`), `itemsStale()` must NOT return the pre-answer snapshot;
    // it waits for a rebuild covering the answer seq.
    logChange(env.db, "assignment", "answered-voice");
    queue.invalidateStale();
    const afterAnswerPromise = queue.itemsStale();
    let resolvedEarly = false;
    void afterAnswerPromise.then(() => {
      resolvedEarly = true;
    });
    await Promise.resolve();
    expect(resolvedEarly).toBe(false);
    // Completing the stale in-flight build (pre-answer seq) must still wait for the post-answer rebuild.
    itemsWorker.onmessage?.(
      new MessageEvent("message", {
        data: { seen: latestSeq(env.db) - 1, value: [...expected] },
      })
    );
    await Promise.resolve();
    expect(resolvedEarly).toBe(false);
    // Completing the post-answer rebuild resolves `itemsStale()` with the updated snapshot.
    itemsWorker.onmessage?.(
      new MessageEvent("message", {
        data: { seen: latestSeq(env.db), value: [] },
      })
    );
    expect(await afterAnswerPromise).toEqual([]);
  } finally {
    Object.defineProperty(globalThis, "Worker", {
      configurable: true,
      value: originalWorker,
      writable: true,
    });
  }
});

test("latestSeqOf walks change_log backwards by PK instead of scanning change_log_kind_ref", () => {
  logChange(env.db, "person", "p1");
  const voiceSeq = latestSeq(env.db);
  logChange(env.db, "mac", "mac");
  expect(latestSeqOf(env.db, VOICE_CHANGE_KINDS)).toBe(voiceSeq);
  const plan = env.db
    .all<{ detail: string }>(
      sql`explain query plan select seq from change_log where +kind in (${sql.join(
        VOICE_CHANGE_KINDS.map((k) => sql`${k}`),
        sql`, `
      )}) order by seq desc limit 1`
    )
    .map((r) => r.detail)
    .join(" ");
  const walksPrimaryKey = (text: string) =>
    !(text.includes("change_log_kind_ref") || text.includes("TEMP B-TREE"));
  expect(walksPrimaryKey(plan)).toBe(true);
  const rejected = env.db
    .all<{ detail: string }>(
      sql`explain query plan select seq from change_log where kind in (${sql.join(
        VOICE_CHANGE_KINDS.map((k) => sql`${k}`),
        sql`, `
      )}) order by seq desc limit 1`
    )
    .map((row) => row.detail)
    .join(" ");
  expect(walksPrimaryKey(rejected)).toBe(false);
});

// 11 Nov: 41 of the owner's 57 cards had no samples, so no names to offer first, and they came
// before the ones that had.
test("a voice with no samples comes after the ones with names to offer", () => {
  const named = seed();
  const [ana] = env.db.insert(people).values({ name: "Ana" }).returning().all();
  assign(env.db, {
    jobId: named.jobId,
    speakerLabel: "guest",
    target: { kind: "person", personId: ana?.id ?? "" },
    turnIndex: null,
  });
  const silent = seed(3, false);
  const heard = seed();
  expect(
    namingQueue(env.db)
      .items()
      .map((c) => c.id)
  ).toEqual([`${heard.jobId}/guest`, `${silent.jobId}/guest`]);
});

test("whom a new voice sounds like is worked out off the request, and follows a correction", async () => {
  const person = (name: string) =>
    env.db.insert(people).values({ name }).returning().get().id;
  const known = seed();
  assign(env.db, {
    jobId: known.jobId,
    speakerLabel: "guest",
    target: { kind: "person", personId: person("Ana") },
    turnIndex: null,
  });
  const at = clock().getTime() - 5 * 60_000;
  const { id, jobId } = seedConversation(
    env.db,
    [{ end: 9, speakerId: "guest", start: 0, text: "Made-up words." }],
    { at, ms: 60_000 }
  );
  keepServerSamples(env.db, jobId, [
    {
      conversationId: id,
      durationSeconds: 9,
      embedding: [1, 0],
      jobId,
      modelId: "test",
      modelRevision: "r1",
      speakerLabel: "guest",
      turnIndex: 0,
    },
  ]);
  const queue = cache();
  const likeness = async (isDone: (people: string[]) => boolean) => {
    for (let i = 0; i < 1000; i += 1) {
      const found = queue.likeness().map((like) => like.personId);
      if (isDone(found)) {
        return found;
      }
      await Bun.sleep(5);
    }
    throw new Error("The likeness worker did not answer");
  };
  // Nothing is known yet, so the first ask answers at once, empty.
  expect(queue.likeness()).toEqual([]);
  const [ana] = await likeness((found) => found.length > 0);
  const bo = person("Bo");
  assign(env.db, {
    jobId: known.jobId,
    speakerLabel: "guest",
    target: { kind: "person", personId: bo },
    turnIndex: null,
  });
  expect(await likeness((found) => found[0] !== ana)).toEqual([bo]);
});
