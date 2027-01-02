import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test as it,
  setSystemTime,
} from "bun:test";

import {
  activityIdOf,
  apnsRequestOf,
  lifeActivityPushOf,
} from "@life/push-relay/apns-request";
import { RelayPush } from "@life/push-relay/push";
import { sha256Hex } from "@life/server/src/core/hash";
import { countRows } from "@voice/db";
import {
  chapters,
  conversations,
  intelligenceRuns,
  people,
  sources,
  speakerAssignments,
  transcriptionJobs,
  transcripts,
} from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  mapJob,
  OWNER_TOKEN,
  oggOpus,
  storedResult,
  storeEdit,
  testConfig,
  testDb,
} from "../test-support/testing";
import { createApp } from "./app";
import { LAST_SUMMARY_VERSION } from "./intelligence/voices-call";
import { storeHistory } from "./phone/location";
import { sealActivity } from "./push/protected-activity";
import { services } from "./services";
import { memoryAudioStore } from "./store/audio/audio-store";
import { addQuietRange } from "./store/audio/quiet-ranges";
import { logChange } from "./store/housekeeping/change-log";
import { PARSER_VERSION } from "./transcribe/provider-transcript";

let env: Awaited<ReturnType<typeof testDb>>;
let app: ReturnType<typeof createApp>;

beforeAll(() => {
  env = testDb();
  app = createApp(
    services(testConfig("http://localhost:1"), env.db, {
      audio: memoryAudioStore(),
      intelligence: null,
      search: null,
    })
  );
});
afterAll(() => {
  env.drop();
});
beforeEach(() => {
  env.reset();
});

const WIRE = `${import.meta.dir}/../../../fixtures/wire`;

async function expectWire(name: string, value: unknown) {
  const file = Bun.file(`${WIRE}/${name}.json`);
  if (process.env.WRITE_WIRE !== undefined && process.env.WRITE_WIRE !== "") {
    await Bun.write(file, `${JSON.stringify(value, null, 2)}\n`);
    return;
  }
  expect(value).toEqual(await file.json());
}

const send = async (
  method: string,
  path: string,
  body?: unknown
): Promise<unknown> => {
  const res = await app.request(path, {
    body: body === undefined ? null : JSON.stringify(body),
    headers: {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      "Content-Type": "application/json",
    },
    method,
  });
  expect(res.status).toBe(200);
  const parsed: unknown = await res.json();
  return parsed;
};

const T = Date.parse("2026-10-14T10:00:00Z");
const iso = (s: number) => new Date(T + s * 1000).toISOString();
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LIVE = id(1);
const RETIRED = id(2);
const JOB = id(3);
const PERSON = id(4);
const GONE = id(5);
const OWNER = id(12);

// A completed job of two turns, with a fixed id.
function job(jobId: string) {
  env.db
    .insert(transcriptionJobs)
    .values({
      admittedAt: new Date(T),
      audioSha256: sha256Hex(jobId),
      billableSeconds: 60,
      id: jobId,
      preparedDurationSeconds: 60,
      settings: { keyterms: [], languageCode: null, numSpeakers: null },
      settingsHash: jobId,
      state: "completed",
    })
    .run();
  env.db
    .insert(transcripts)
    .values({
      createdAt: new Date(T),
      jobId,
      languageCode: "eng",
      parsed: {
        languageCode: "eng",
        languageProbability: 1,
        turns: [
          {
            end: 4,
            speakerId: "speaker_0",
            start: 0,
            text: "Remember the plumber.",
          },
          { end: 9, speakerId: "speaker_1", start: 5, text: "Monday at nine." },
        ],
        // The first turn's words, timed.
        words: ["Remember", "the", "plumber."].map((text, i) => ({
          end: i + 0.8,
          logprob: null,
          spacing: i === 0 ? "" : " ",
          speakerId: "speaker_0",
          start: i,
          text,
        })),
      },
      parserVersion: PARSER_VERSION,
      raw: {},
    })
    .run();
}

// Every field of every row the phone keeps is set, so a type the phone decodes wrong fails Kit's
// `WireTests` (`mac.llm`, whether model calls run).
it("GET /changes: a page with each kind and every field, a retired conversation and a removed row", async () => {
  job(JOB);
  mapJob(env.db, JOB, [[T, T + 60_000]]);
  env.db
    .insert(conversations)
    .values([
      {
        captureEndedAt: new Date(iso(60)),
        captureStartedAt: new Date(T),
        closedAt: new Date(iso(400)),
        id: LIVE,
        ownerTitle: "The plumber",
        ownerTitleAt: new Date(iso(300)),
        state: "summarized",
      },
      {
        captureEndedAt: new Date(iso(200)),
        captureStartedAt: new Date(iso(120)),
        id: RETIRED,
      },
    ])
    .run();
  env.db.transaction((tx) => {
    tx.update(conversations)
      .set({ retiredAt: new Date(T + 300_000), successorId: LIVE })
      .where(eq(conversations.id, RETIRED))
      .run();
    tx.update(transcriptionJobs)
      .set({ pages: [[1200, 1290]], sourceId: "dev1" })
      .where(eq(transcriptionJobs.id, JOB))
      .run();
    tx.insert(people)
      .values([
        { aliases: ["Mari"], id: PERSON, name: "Marie-Jo" },
        { id: OWNER, isOwner: true, name: "Dave" },
      ])
      .run();
    tx.insert(speakerAssignments)
      .values(
        [
          { personId: OWNER, speakerLabel: "speaker_0" },
          { personId: PERSON, speakerLabel: "speaker_1" },
        ].map((a) => ({
          ...a,
          jobId: JOB,
          source: "owner" as const,
          status: "person" as const,
          updatedAt: new Date(T + 100_000),
        }))
      )
      .run();
    // A summary run of prompt version 11: the title, the TLDR and an unsure split at the second
    // turn, which the feed no longer suggests.
    tx.insert(intelligenceRuns)
      .values({
        conversationId: LIVE,
        id: id(15),
        model: "claude-sonnet-5-5",
        promptVersion: LAST_SUMMARY_VERSION,
        provider: "claude-code",
        result: {
          ...storedResult(0, 1),
          boundarySuggestions: [
            {
              confidence: "medium",
              evidenceTurnIds: [1],
              kind: "split_at_turn",
              reason: "call",
              turnId: 1,
            },
          ],
        },
        state: "valid",
        turns: [0, 1].map((turnIndex) => ({
          capturedAt: iso(turnIndex * 5),
          jobId: JOB,
          turnIndex,
        })),
      })
      .run();
    tx.insert(chapters)
      .values({
        conversationId: LIVE,
        endAt: new Date(T + 60_000),
        id: id(6),
        startAt: new Date(T),
        summary: "The plumber comes Monday.",
        title: "Plumber",
      })
      .run();
    logChange(tx, "conversation", [LIVE, RETIRED]);
    logChange(tx, "job", JOB);
    logChange(tx, "person", [PERSON, OWNER, GONE]);
    logChange(tx, "assignment", JOB);
    logChange(tx, "chapter", id(6));
    // A speech fragment withdrawn from page 200 (cutter.ts `withdrawRows`).
    logChange(tx, "withdrawn", `${id(9)}:200:pendant-1`);
  });
  addQuietRange(env.db, {
    endedAt: iso(50),
    id: id(7),
    source: "com.apple.dictation",
    startedAt: iso(45),
  });
  storeEdit(env.db, {
    at: new Date(iso(20)),
    editedAt: new Date(iso(400)),
    id: id(8),
    kind: "split",
  });
  // A merge taken back: its row carries both ends and when it was undone.
  storeEdit(env.db, {
    editedAt: new Date(iso(410)),
    from: new Date(iso(30)),
    id: id(13),
    kind: "merge",
    to: new Date(iso(150)),
    undoneAt: new Date(iso(420)),
  });
  storeEdit(env.db, {
    editedAt: new Date(iso(420)),
    id: id(14),
    kind: "undo",
    target: id(13),
  });
  storeHistory(env.db, {
    fixes: [
      {
        accuracyM: 8,
        latitude: 21,
        longitude: 105.8,
        observedAt: iso(30),
        placeName: "Bakery, Oakridge 31",
      },
    ],
    visits: [],
  });
  await send("PUT", "/vocabulary", { terms: ["Oakridge"] });
  // Set last: the routes above recompute it (conversation-state.ts).
  env.db
    .update(conversations)
    .set({ waitingReason: "macAway", waitingSince: new Date(iso(70)) })
    .where(eq(conversations.id, LIVE))
    .run();

  const page = z
    .looseObject({ removed: z.unknown() })
    .parse(await send("GET", "/changes?since=0"));
  expect(page.removed).toEqual([
    { firstPage: 200, kind: "job", ref: id(9), sourceId: "pendant-1" },
    { kind: "person", ref: GONE },
  ]);
  await expectWire("changes", page);
});

it("PUT /sources/{id}/speech and GET /sources/{id}/blocks", async () => {
  // An old job the cutover gave pages to, on a handed-over source.
  const old = id(101);
  job(old);
  env.db
    .insert(sources)
    .values({
      handedOverAt: new Date(T),
      id: "pendant-1",
      sentThrough: new Date(T - 3_599_385),
    })
    .run();
  env.db
    .update(transcriptionJobs)
    .set({
      map: {
        segments: [
          [1_790_000_000_000, 1_790_000_020_000],
          [1_790_000_040_000, 1_790_000_060_000],
        ],
        separatorMs: 400,
      },
      pages: [
        [0, 19],
        [40, 59],
      ],
      sourceId: "pendant-1",
    })
    .where(eq(transcriptionJobs.id, old))
    .run();

  const audio = oggOpus(30);
  const form = new FormData();
  form.append("audio", new File([audio], "a.ogg"));
  form.append(
    "metadata",
    JSON.stringify({
      audioSha256: sha256Hex(audio),
      durationSeconds: 30,
      // Its trailing separator fits in the audio.
      map: { segments: [[T, T + 29_000]], separatorMs: 400 },
      pages: [
        [200, 210],
        [213, 220],
      ],
    })
  );
  const put = await app.request("/sources/pendant-1/speech/200", {
    body: form,
    headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    method: "PUT",
  });
  expect(put.status).toBe(200);
  const answer = z.looseObject({ id: z.string() }).parse(await put.json());
  // The new fragment's id is the database's: a fixed one stands in for it.
  const fixed = (value: unknown): unknown =>
    JSON.parse(JSON.stringify(value).replaceAll(answer.id, id(9)));
  await expectWire("speech-put", fixed(answer));
  await expectWire(
    "blocks",
    fixed(await send("GET", "/sources/pendant-1/blocks"))
  );
  await expectWire(
    "blocks-from",
    await send("GET", "/sources/pendant-1/blocks?from=200")
  );
});

// A thin phone's raw pages (the Android app): what it sends, every field set, and the state it reads.
it("PUT /sources/{id}/pages and GET /sources/{id}/ingest", async () => {
  const bytes = new Uint8Array(500).fill(1, 0, 300).fill(2, 300);
  const batch = {
    codec: "limitless",
    pages: [
      { index: 40, length: 300, startMs: 1_792_656_000_000 },
      { index: 41, length: 200, startMs: 1_792_656_001_500 },
    ],
    sha256: sha256Hex(bytes),
  };
  await expectWire("page-batch", batch);
  const form = new FormData();
  form.append("pages", new File([bytes], "pages.bin"));
  form.append("metadata", JSON.stringify(batch));
  const put = await app.request("/sources/pendant-1/pages/40", {
    body: form,
    headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    method: "PUT",
  });
  expect(put.status).toBe(200);
  const state = await send("GET", "/sources/pendant-1/ingest");
  expect(await put.json()).toEqual(state);
  await expectWire("ingest-state", state);
});

// What the phone plays when an answer cites a recording: a conversation (its parts' time maps, two stretches with a
// separator between) and one turn's clip.
it("a cited conversation and turn as the phone plays them: GET /conversations/{id} and GET /turns/clip", async () => {
  job(JOB);
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(iso(50)),
      captureStartedAt: new Date(T),
      id: LIVE,
    })
    .run();
  mapJob(env.db, JOB, [
    [T, T + 30_000],
    [T + 40_000, T + 70_000],
  ]);
  // Its audio is in the store, so the turn's clip says where it plays.
  env.db
    .update(transcriptionJobs)
    .set({ objectKey: `jobs/${sha256Hex(JOB)}.ogg` })
    .where(eq(transcriptionJobs.id, JOB))
    .run();
  await expectWire("conversation", await send("GET", `/conversations/${LIVE}`));
  const clip = await send("GET", `/turns/clip?jobId=${JOB}&turnIndex=0`);
  await expectWire("turn-clip", clip);
  // Its audio is stored, so the clip names where it plays.
  expect(clip).toMatchObject({ audio: { jobId: JOB } });
});

it("GET /turns/latest: a named voice, one matched by sound, and speech waiting for its words", async () => {
  setSystemTime(new Date(T + 5 * 60_000));
  try {
    job(JOB);
    mapJob(env.db, JOB, [[T, T + 60_000]]);
    env.db
      .insert(people)
      .values([
        { id: PERSON, name: "Marie-Jo" },
        { id: OWNER, isOwner: true, name: "Dave" },
      ])
      .run();
    env.db
      .insert(speakerAssignments)
      .values([
        {
          jobId: JOB,
          personId: OWNER,
          source: "owner",
          speakerLabel: "speaker_0",
          status: "person",
        },
        {
          jobId: JOB,
          personId: PERSON,
          score: 0.8,
          source: "recognized",
          speakerLabel: "speaker_1",
          status: "person",
        },
      ])
      .run();
    env.db
      .insert(transcriptionJobs)
      .values({
        audioSha256: sha256Hex(LIVE),
        billableSeconds: 42,
        createdAt: new Date(T + 4 * 60_000),
        id: LIVE,
        preparedDurationSeconds: 42,
        settings: { keyterms: [], languageCode: null, numSpeakers: null },
        settingsHash: LIVE,
      })
      .run();
    const latest = await send("GET", "/turns/latest");
    await expectWire("latest-turns", latest);
    expect(latest).toMatchObject({ wordless: { queuedSeconds: 42 } });
  } finally {
    setSystemTime();
  }
});

it("a replayed answer naming a new person makes one person, and a replayed merge answers the same", async () => {
  job(JOB);
  const request = (method: string, path: string, body: unknown) =>
    app.request(path, {
      body: JSON.stringify(body),
      headers: {
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "Content-Type": "application/json",
      },
      method,
    });
  // The phone chose the new person's id: a replay finds the person made the first time.
  const answer = async (personId: string, name = "Hugo") => {
    const res = await request("PUT", `/transcripts/${JOB}/speakers/speaker_0`, {
      target: { id: personId, kind: "new", name },
    });
    expect(res.status).toBe(200);
    return z
      .array(z.object({ personId: z.string().nullable() }))
      .parse(await res.json())
      .map((a) => a.personId);
  };
  expect(await answer(id(10))).toEqual(await answer(id(10)));
  expect(countRows(env.db, people)).toBe(1);
  await answer(id(11), "Mina");
  expect(countRows(env.db, people)).toBe(2);
  // A merge sent again after it succeeded: the same person, 200.
  const merge = () =>
    request("POST", `/people/${id(10)}/merge`, { personId: id(11) });
  const merged = await merge();
  const replayed = await merge();
  expect([merged.status, replayed.status]).toEqual([200, 200]);
  expect(await replayed.json()).toEqual(await merged.json());
  expect(countRows(env.db, people)).toBe(1);
});

describe("apns-wire-fixtures-route", (): void => {
  const pushHex = (head: string, tail: string): string => `${head}${tail}`;
  const cardId = pushHex("9f2c41d0", "7ab35e68");
  const calendarId = pushHex("01234567", "89abcdef");
  const byLex = (a: string, b: string): number => a.localeCompare(b);

  it("apns-wire-fixtures-route: every Push kind's APNs payload matches fixtures/wire/apns-payloads.json", async (): Promise<void> => {
    // The phone decodes its `content-state` as `LifeActivityState` (Kit's `LifeActivityPushContractTests`).
    const voiceAsk = lifeActivityPushOf({
      around: {
        agentCount: 2,
        agents: [
          {
            doing: "Comparing three quotes",
            done: 3,
            isSilent: false,
            provider: "claudeAgent",
            title: "Bike repair",
            total: 5,
          },
          { isSilent: true, provider: "codex", title: "Trip to Lisbon" },
        ],
        agentsLead: false,
        needs: "faceID",
      },
      ask: {
        id: activityIdOf(1_798_000_000_000),
        wake: { end: 1_798_000_002_500, start: 1_798_000_000_000 },
      },
      asked: "What is on tomorrow",
      event: "update",
      now: 1_798_000_005_000,
      phase: { answering: { entry: 4127, step: "Reading the calendar" } },
    });
    if (!("heyLife" in voiceAsk.state.lead)) {
      throw new Error("a voice ask leads as one");
    }
    const samples: RelayPush[] = [
      { kind: "calendar.added", pushId: calendarId },
      { kind: "chat.message", pushId: cardId },
      { kind: "chat.messages.removed", removed: [cardId, calendarId] },
      { kind: "exactAlert.matched", pushId: calendarId },
      { kind: "hostMove.started" },
      { kind: "hostUpdate.available" },
      { kind: "notifications.test" },
      { kind: "requestForOwner.new", pushId: cardId },
      { kind: "requestsForOwner.removed", removed: [cardId, calendarId] },
      { kind: "thread.answered", pushId: calendarId },
      { kind: "thread.failed", pushId: calendarId },
      { kind: "thread.heard", pushId: calendarId },
      { kind: "voice.ready" },
      { kind: "voice.waiting" },
      sealActivity(voiceAsk, Buffer.alloc(32, 2), 1, 1),
    ];
    const schemaKinds = RelayPush.options
      .map((o): string => o.shape.kind.value)
      .toSorted(byLex);
    expect(samples.map((p): string => p.kind).toSorted(byLex)).toStrictEqual(
      schemaKinds
    );
    const payloads: Record<string, unknown> = {};
    // A Live Activity push carries the instant it was sent.
    setSystemTime(new Date(1_798_000_005_000));
    for (const push of samples) {
      RelayPush.parse(push);
      const payload: unknown = JSON.parse(
        apnsRequestOf(push, "com.example.life").body
      );
      payloads[push.kind] = payload;
    }
    setSystemTime();
    expect(payloads.liveActivity).toMatchObject({
      aps: { "content-state": { v: 2, event: "update" } },
    });
    const typed = lifeActivityPushOf({
      ask: { id: "0b8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f" },
      asked: "Book the bike in",
      event: "end",
      now: 1_798_000_005_000,
      phase: { answered: { entry: 4128, firstLine: "Booked for Friday." } },
    });
    // Keep the historical plaintext projections for Glance parity only.
    // The production transport must reject both old shapes.
    const spoken = voiceAsk.state.lead.heyLife.state;
    const old = { event: "update", kind: "heyLife.activity", state: spoken };
    expect(RelayPush.safeParse(old).success).toBe(false);
    expect(RelayPush.safeParse(typed).success).toBe(false);
    const { at, id, lead } = voiceAsk.state;
    const timestamp = 1_798_000_005;
    payloads.liveActivity = {
      aps: {
        "content-state": { ...spoken, ...voiceAsk.state },
        event: "update",
        timestamp,
        "stale-date": voiceAsk.staleAt,
      },
    };
    payloads["heyLife.activity"] = {
      aps: {
        "content-state": {
          ...spoken,
          agentCount: 0,
          agents: [],
          agentsLead: false,
          at,
          id,
          lead,
        },
        event: "update",
        timestamp,
      },
    };
    payloads["liveActivity.typed"] = {
      aps: { "content-state": typed.state },
    };
    await expectWire("apns-payloads", payloads);
  });

  it("SourceId route grammar accepts Pendant, android-omi-*, server, and import:* while rejecting retired computer:* and arbitrary colon prefixes", async () => {
    const auth = { Authorization: `Bearer ${OWNER_TOKEN}` };
    for (const valid of [
      "limitless-pendant",
      "android-omi",
      "android-omi-c0ffee000001",
      "server",
      "import:old-1",
      "550e8400-e29b-41d4-a716-446655440000",
    ]) {
      const res = await app.request(
        `/sources/${encodeURIComponent(valid)}/blocks`,
        { headers: auth }
      );
      expect(res.status).toBe(200);
    }
    for (const invalid of [
      "computer:mac-1",
      "computer:550e8400-e29b-41d4-a716-446655440000",
      "other:prefix",
      "import:",
    ]) {
      const res = await app.request(
        `/sources/${encodeURIComponent(invalid)}/blocks`,
        { headers: auth }
      );
      expect(res.status).toBe(400);
    }
    for (const dotSegment of ["%2E", "%2E%2E"]) {
      const res = await app.request(`/sources/${dotSegment}/blocks`, {
        headers: auth,
      });
      expect([400, 403]).toContain(res.status);
    }
  });
});
