import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";

import type { Embedder } from "@life/server/src/core/embedder";
import {
  EMBEDDER_DIMENSIONS,
  EMBEDDER_MODEL,
  textHashOf,
} from "@life/server/src/core/embedder";
import type { Turn } from "@voice/db/schema";
import {
  conversations,
  people,
  speakerAssignments,
  searchPassages,
  searchIndex,
} from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  mapJob,
  OWNER_TOKEN,
  seedTranscript,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import { addQuietRange } from "../store/audio/quiet-ranges";
import { setSwitches } from "../store/housekeeping/switches";
import type { LoadedTurn } from "../transcribe/transcript";
import { cutPassages, searchFor } from "./search";

let env: Awaited<ReturnType<typeof testDb>>;

beforeAll(() => {
  env = testDb();
});
afterAll(() => {
  env.drop();
});
beforeEach(() => {
  env.reset();
  seeded = 0;
});

// Conversations seeded in this test: each starts two hours after the one before (their words
// never overlap).
let seeded = 0;

const auth = {
  Authorization: `Bearer ${OWNER_TOKEN}`,
  "Content-Type": "application/json",
};

// A unit vector along one axis.
const axis = (i: number) =>
  Array.from({ length: EMBEDDER_DIMENSIONS }, (_, k) => (k === i ? 1 : 0));

// Words hashed into dimensions, so texts sharing words point the same way. `fixed` pins
// the vector of an exact text. Every input it embeds is recorded.
function fakeEmbedder(fixed: Record<string, number[]> = {}) {
  const inputs: string[] = [];
  const bagOfWords = (text: string) => {
    const v = Array.from({ length: EMBEDDER_DIMENSIONS }, () => 0);
    for (const word of text.toLowerCase().match(/\p{L}+/gu) ?? []) {
      const h = [...word].reduce(
        (a, ch) => (a * 31 + ch.charCodeAt(0)) % 1_000_003,
        7
      );
      v[h % EMBEDDER_DIMENSIONS] = (v[h % EMBEDDER_DIMENSIONS] ?? 0) + 1;
    }
    v[EMBEDDER_DIMENSIONS - 1] = 0.01; // never the zero vector
    return v;
  };
  const embedder: Embedder & { inputs: string[] } = {
    embed: (texts) => {
      inputs.push(...texts);
      return Promise.resolve(texts.map((t) => fixed[t] ?? bagOfWords(t)));
    },
    inputs,
    model: EMBEDDER_MODEL,
  };
  return embedder;
}

function setup(embedder = fakeEmbedder()) {
  const search = searchFor(env.db, embedder);
  const app = createApp(
    services(testConfig("http://localhost:1"), env.db, {
      intelligence: null,
      search,
    })
  );
  return { app, embedder, search };
}

// Ten-second turns with these texts and speakers.
const turns = (
  texts: string[],
  speaker = (i: number) => `speaker_${i % 2}`
): Turn[] =>
  texts.map((text, i) => ({
    end: i * 10 + 9,
    speakerId: speaker(i),
    start: i * 10,
    text,
  }));

// A conversation registered with a time map starting at `start`; returns its ids.
function conversation(
  _app: ReturnType<typeof setup>["app"],
  texts: string[],
  start = new Date(
    Date.parse("2026-10-01T09:00:00Z") + seeded * 7_200_000
  ).toISOString(),
  speaker?: (i: number) => string
) {
  seeded += 1;
  const id = randomUUID();
  const jobId = seedTranscript(env.db, turns(texts, speaker));
  const at = Date.parse(start);
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(at + 3_600_000),
      captureStartedAt: new Date(at),
      id,
    })
    .run();
  mapJob(env.db, jobId, [[at, at + 3_600_000]]);
  return { id, jobId };
}

const find = async (
  app: ReturnType<typeof setup>["app"],
  body: Record<string, unknown>
) => {
  const res = await app.request("/search", {
    body: JSON.stringify(body),
    headers: auth,
    method: "POST",
  });
  expect(res.status).toBe(200);
  return z
    .object({ hits: z.array(z.looseObject({ conversationId: z.string() })) })
    .parse(await res.json()).hits;
};

test("turns become passages of 30 to 60 s that never span parts", () => {
  const turn = (jobId: string, i: number, seconds = 10): LoadedTurn => ({
    endedAt: null,
    endSeconds: i * 10 + seconds,
    languageCode: "eng",
    person: i === 0 ? { id: randomUUID(), name: "Ploy" } : null,
    ref: { capturedAt: null, jobId, turnIndex: i },
    speaker: "speaker_0",
    speakerLabel: "speaker_0",
    startSeconds: i * 10,
    text: `turn ${i}`,
    words: [],
  });
  const a = Array.from({ length: 7 }, (_, i) => turn("a", i));
  const passages = cutPassages([...a, turn("b", 0), turn("b", 1, 100)]);
  expect(passages.map((p) => [p.jobId, p.firstTurn, p.lastTurn])).toEqual([
    ["a", 0, 2],
    ["a", 3, 5],
    ["a", 6, 6],
    ["b", 0, 0], // a new part starts a passage
    ["b", 1, 1], // one long turn stays whole
  ]);
  expect(passages[0]?.text).toBe("Ploy: turn 0\nturn 1\nturn 2");
  expect(passages[0]?.speakers).toEqual(["Ploy"]);
});

test("indexing embeds each passage once, with capture times", async () => {
  const { app, embedder, search } = setup();
  const { id } = conversation(
    app,
    Array.from({ length: 9 }, (_, i) => `we talked about item ${i}`)
  );
  await search.index();
  expect(embedder.inputs).toHaveLength(3);
  const rows = env.db.query.searchPassages
    .findMany({
      orderBy: (p, { asc }) => asc(p.firstTurn),
    })
    .sync();
  expect(rows.map((r) => r.conversationId)).toEqual([id, id, id]);
  expect(rows[1]?.capturedFrom?.toISOString()).toBe("2026-10-01T09:00:40.000Z");
  expect(rows[1]?.capturedTo?.toISOString()).toBe("2026-10-01T09:01:19.000Z");

  // Nothing changed: no new request.
  await search.index();
  expect(embedder.inputs).toHaveLength(3);
});

test("naming a speaker re-embeds only the passages they speak in", async () => {
  const { app, embedder, search } = setup();
  // Two passages of four turns: speaker_0's, then speaker_1's.
  const { jobId } = conversation(
    app,
    Array.from({ length: 8 }, (_, i) => `line ${i}`),
    undefined,
    (i) => (i < 4 ? "speaker_0" : "speaker_1")
  );
  await search.index();
  expect(embedder.inputs).toHaveLength(2);

  const res = await app.request(`/transcripts/${jobId}/speakers/speaker_1`, {
    body: JSON.stringify({
      target: { id: randomUUID(), kind: "new", name: "Somchai" },
    }),
    headers: auth,
    method: "PUT",
  });
  expect(res.status).toBe(200);
  await search.index();
  expect(embedder.inputs.slice(2)).toEqual([
    "Somchai: line 4\nSomchai: line 5\nSomchai: line 6\nSomchai: line 7",
  ]);
  const named = env.db.query.searchPassages
    .findFirst({
      where: (p, { eq }) => eq(p.firstTurn, 4),
    })
    .sync();
  expect(named?.speakers).toEqual(["Somchai"]);
});

test("turns the owner marked as media are left out of passages", async () => {
  const { app, search } = setup();
  const { id, jobId } = conversation(app, [
    "we should leave at six",
    "breaking news tonight",
    "fine, six it is",
    "weather after the break",
  ]);
  await search.index();
  const res = await app.request(`/transcripts/${jobId}/speakers/speaker_1`, {
    body: JSON.stringify({ target: { kind: "media" } }),
    headers: auth,
    method: "PUT",
  });
  expect(res.status).toBe(200);
  await search.index();

  const passages = env.db.query.searchPassages
    .findMany({
      where: (p, { eq }) => eq(p.conversationId, id),
    })
    .sync();
  expect(passages.map((p) => p.text)).toEqual([
    "we should leave at six\nfine, six it is",
  ]);
});

test("a quiet range that arrives later takes its words out of passages", async () => {
  const { app, search } = setup();
  const { id } = conversation(app, [
    "we should leave at six",
    "reply to Anna about the invoice",
    "fine, six it is",
  ]);
  await search.index();
  const at = Date.parse("2026-10-01T09:00:00Z");
  addQuietRange(env.db, {
    endedAt: new Date(at + 20_000).toISOString(),
    id: randomUUID(),
    source: "com.FluidApp.app",
    startedAt: new Date(at + 10_000).toISOString(),
  });
  await search.index();

  const passages = env.db.query.searchPassages
    .findMany({
      where: (p, { eq }) => eq(p.conversationId, id),
    })
    .sync();
  expect(passages.map((p) => p.text)).toEqual([
    "we should leave at six\nfine, six it is",
  ]);
});

test("a passage both rankings find outranks one only meaning finds", async () => {
  const embedder = fakeEmbedder({
    Somchai: axis(2), // the query means the ferry passage most, the boat one a little
    "Somchai said the boat leaves at six": axis(1).map(
      (x, i) => x + (i === 2 ? 0.5 : 0)
    ),
    "the ferry departs early tomorrow": axis(2),
  });
  const { app, search } = setup(embedder);
  conversation(app, ["the ferry departs early tomorrow"]);
  conversation(app, ["Somchai said the boat leaves at six"]);
  await search.index();

  const hits = await find(app, { query: "Somchai" });
  expect(hits.map((h) => h.text)).toEqual([
    "Somchai said the boat leaves at six",
    "the ferry departs early tomorrow",
  ]);
  expect(hits[0]?.exact).toBe(true);
  expect(hits[1]?.exact).toBe(false);
});

test("meaning finds a passage that shares no exact phrase; noise is dropped", async () => {
  const { app, search } = setup();
  conversation(app, ["the budget for the new office is too high"]);
  conversation(app, ["completely unrelated chatter about football"]);
  await search.index();

  const hits = await find(app, { query: "office budget worries" });
  expect(hits.map((h) => h.text)).toEqual([
    "the budget for the new office is too high",
  ]);
  expect(hits[0]?.capturedFrom).toBe("2026-10-01T09:00:00.000Z");
});

test("the date range keeps passages captured inside it", async () => {
  const { app, search } = setup();
  const early = conversation(
    app,
    ["lunch plans at the market"],
    "2026-09-01T12:00:00Z"
  );
  const late = conversation(
    app,
    ["lunch plans at the market"],
    "2026-10-05T12:00:00Z"
  );
  await search.index();

  const all = await find(app, { query: "lunch plans" });
  expect(new Set(all.map((h) => h.conversationId))).toEqual(
    new Set([early.id, late.id])
  );
  const october = await find(app, {
    dateRange: { from: "2026-10-01T00:00:00Z", to: "2026-11-01T00:00:00Z" },
    query: "lunch plans",
  });
  expect(october.map((h) => h.conversationId)).toEqual([late.id]);
});

test("people keeps the passages one of them speaks in", async () => {
  const { app, search } = setup();
  const named = conversation(app, ["dinner with the neighbours on Friday"]);
  conversation(app, ["dinner with the neighbours on Friday"]);
  const person = env.db
    .insert(people)
    .values({ name: "Quill Testperson" })
    .returning()
    .get();
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: named.jobId,
      personId: person?.id ?? null,
      source: "owner",
      speakerLabel: "speaker_0",
      status: "person",
    })
    .run();
  await search.index();
  const hits = await find(app, { people: [person?.id], query: "dinner" });
  expect(hits.map((h) => h.conversationId)).toEqual([named.id]);
});

test("search needs the owner's token and an embedder, not summaries", async () => {
  const { app } = setup();
  setSwitches(env.db, { ai: false });
  expect(await find(app, { query: "anything" })).toEqual([]);
  const anonymous = await app.request("/search", {
    body: JSON.stringify({ query: "anything" }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  expect(anonymous.status).toBe(401);

  const keyless = createApp(
    services(testConfig("http://localhost:1"), env.db, {
      intelligence: null,
      search: null,
    })
  );
  const res = await keyless.request("/search", {
    body: JSON.stringify({ query: "anything" }),
    headers: auth,
    method: "POST",
  });
  expect(res.status).toBe(503);
});

test("with the embedder down, every word typed still finds a passage, in any order", async () => {
  const fake = fakeEmbedder();
  const { app, search } = setup({
    ...fake,
    embed: (texts, as) =>
      as === "query"
        ? Promise.reject(new Error("connection refused"))
        : fake.embed(texts, as),
  });
  conversation(app, ["the ferry to the island departs early tomorrow"]);
  conversation(app, ["the ferry was late"]);
  await search.index();
  const hits = await find(app, { query: "departs ferry" });
  expect(hits.map((h) => h.text)).toEqual([
    "the ferry to the island departs early tomorrow",
  ]);
});

test("voice-search-words-in-time: a busy embedder leaves the words time to answer inside Life's 5 s", async () => {
  const { app, search } = setup();
  conversation(app, ["the ferry to the island departs early tomorrow"]);
  await search.index();
  // The embedder it runs with, whose answer never comes.
  const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(
    AbortSignal.abort()
  );
  try {
    const hits = await searchFor(env.db).query({ limit: 5, text: "ferry" });
    expect(hits.map((h) => h.text)).toEqual([
      "the ferry to the island departs early tomorrow",
    ]);
    expect(timeout.mock.calls).toEqual([[2500]]);
  } finally {
    timeout.mockRestore();
  }
});

test("two characters are enough to search", async () => {
  const { app, search } = setup();
  conversation(app, ["on se retrouve à Aix"]);
  conversation(app, ["我们明天去北京"]);
  await search.index();
  const hits = await find(app, { query: "北京" });
  expect(hits.filter((h) => h.exact === true).map((h) => h.text)).toEqual([
    "我们明天去北京",
  ]);
});

test("live query pauses background indexing before the next passage batch", async () => {
  const fake = fakeEmbedder();
  const order: string[] = [];
  const firstPassageStarted = Promise.withResolvers<void>();
  const releaseFirstPassage = Promise.withResolvers<void>();
  const releaseQuery = Promise.withResolvers<void>();
  let passageCalls = 0;
  const { app, search } = setup({
    ...fake,
    embed: async (texts, as) => {
      if (as === "passage") {
        passageCalls += 1;
        order.push(`passage:${passageCalls}`);
        if (passageCalls === 1) {
          firstPassageStarted.resolve();
          await releaseFirstPassage.promise;
        }
      } else {
        order.push("query:start");
        await releaseQuery.promise;
        order.push("query:end");
      }
      return await fake.embed(texts, as);
    },
  });
  conversation(app, ["first conversation about coffee"]);
  conversation(app, ["second conversation about tea"]);
  const indexing = search.index();
  await firstPassageStarted.promise;
  // Launch a live query while background indexing is between conversation 1 and 2.
  const querying = search.query({ limit: 10, text: "coffee" });
  releaseFirstPassage.resolve();
  // Give the event loop a tick so background indexing would start passage:2 if unpaused.
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 15);
  });
  expect(order).toEqual(["passage:1", "query:start"]);
  releaseQuery.resolve();
  await Promise.all([querying, indexing]);
  expect(order).toEqual(["passage:1", "query:start", "query:end", "passage:2"]);
});

test("limit one protects a cached continuation and embedding without changing the source", async () => {
  const { app, search, embedder } = setup();
  const { id, jobId } = conversation(app, [
    "one",
    "two",
    "three",
    "Password:",
    "syntheticviolet",
    "meet near lantern",
  ]);
  conversation(app, ["Can you pin the map for me?", "The bus uses a token."]);
  await search.index();
  expect(embedder.inputs).toContain("[secret removed]\nmeet near lantern");
  expect(embedder.inputs).toContain(
    "Can you pin the map for me?\nThe bus uses a token."
  );
  const text = "syntheticviolet\nmeet near lantern";
  env.db
    .update(searchPassages)
    .set({ textHash: textHashOf(EMBEDDER_MODEL, text) })
    .where(eq(searchPassages.text, text))
    .run();
  const cached = env.db.query.searchPassages.findMany().sync();
  const [hit] = await find(app, {
    query: "lantern",
    limit: 1,
    dateRange: { from: "2026-10-01T09:00:40Z" },
  });
  expect(hit).toMatchObject({
    conversationId: id,
    jobId,
    firstTurn: 4,
    lastTurn: 5,
    text: "[secret removed]\nmeet near lantern",
    exact: true,
  });
  expect(env.db.query.searchPassages.findMany().sync()).toEqual(cached);
  const original = await app.request(`/conversations/${hit?.conversationId}`, {
    headers: auth,
  });
  expect(original.status).toBe(200);
  const { parts } = z
    .object({ parts: z.array(z.object({ jobId: z.string() })) })
    .parse(await original.json());
  expect(parts[0]?.jobId).toBe(jobId);
  const transcript = await app.request(
    `/transcription-jobs/${parts[0]?.jobId}/transcript`,
    { headers: auth }
  );
  expect(transcript.status).toBe(200);
  expect(await transcript.text()).toContain("syntheticviolet");
  await find(app, { query: "Password: syntheticviolet" });
  expect(embedder.inputs.join("\n")).not.toContain("syntheticviolet");
  const order = "Order #1234567890123456";
  await find(app, { query: order });
  expect(embedder.inputs.at(-1)).toBe(order);
  const count = embedder.inputs.length;
  for (let i = 0; i < 2; i++) {
    env.db.delete(searchIndex).where(eq(searchIndex.conversationId, id)).run();
    await search.index();
  }
  expect(embedder.inputs.slice(count)).toEqual([
    "[secret removed]\nmeet near lantern",
  ]);
});

test("speaker prefixes cannot consume a prompt or disguise a label", async () => {
  const { app, search, embedder } = setup();
  for (const [prompt, value] of [
    ["OTP:", "836201. Meet at noon"],
    ["Recovery phrase:\nalpha bravo charlie", "delta echo foxtrot"],
  ] as const) {
    const { jobId } = conversation(
      app,
      ["one", "two", "three", prompt, value, "Meet by lighthouse."],
      undefined,
      (i) => (i < 4 ? "speaker_0" : "speaker_1")
    );
    const ids = [randomUUID(), randomUUID()];
    for (const [i, name] of (prompt === "OTP:"
      ? ["Mira", "Robin"]
      : ["Rin", "Kai"]
    ).entries()) {
      const res = await app.request(
        `/transcripts/${jobId}/speakers/speaker_${i}`,
        {
          body: JSON.stringify({ target: { id: ids[i], kind: "new", name } }),
          headers: auth,
          method: "PUT",
        }
      );
      expect(res.status).toBe(200);
    }
    await search.index();
    const [hit] = await find(app, {
      query: "lighthouse",
      people: [ids[1]],
      limit: 1,
    });
    expect(hit?.text).toContain("Meet by lighthouse.");
    expect(hit?.text).not.toContain(value);
    expect(hit?.text).toContain("[secret removed]");
    expect(hit?.text).toContain(
      prompt === "OTP:" ? "Meet at noon" : "[secret removed]"
    );
  }
  const { jobId } = conversation(app, ["Pin: 4821", "Afternoon ferry"]);
  const res = await app.request(`/transcripts/${jobId}/speakers/speaker_1`, {
    body: JSON.stringify({
      target: { id: randomUUID(), kind: "new", name: "Pin" },
    }),
    headers: auth,
    method: "PUT",
  });
  expect(res.status).toBe(200);
  await search.index();
  const [hit] = await find(app, { query: "Pin: 4821", limit: 1 });
  expect(hit).toMatchObject({ exact: true, jobId });
  expect(hit?.text).not.toContain("4821");
  expect(embedder.inputs.join("\n")).not.toMatch(
    /4821|836201|delta echo|alpha bravo/
  );
});

test("carry follows the conversation across jobs and stops at its boundary", async () => {
  const { app, search, embedder } = setup();
  const { id } = conversation(app, ["Password:"]);
  const at = Date.parse("2026-10-01T09:10:00Z");
  const jobId = seedTranscript(
    env.db,
    turns(["syntheticorchid", "orchard picnic", "Password:"])
  );
  mapJob(env.db, jobId, [[at, at + 60000]]);
  const next = conversation(app, ["Afternoon picnic"]);
  await search.index();
  const hits = await find(app, { query: "picnic" });
  expect(hits.find((h) => h.conversationId === id)).toMatchObject({
    jobId,
    text: "[secret removed]\norchard picnic\nPassword:",
  });
  expect(hits.find((h) => h.conversationId === next.id)?.text).toBe(
    "Afternoon picnic"
  );
  expect(embedder.inputs.join("\n")).not.toContain("syntheticorchid");
});
