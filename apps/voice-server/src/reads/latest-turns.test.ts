import { afterAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { clock, DAY, MIN } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import {
  people,
  speakerAssignments,
  transcriptionJobs,
} from "@voice/db/schema";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import {
  OWNER_TOKEN,
  seedConversation,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { readRecentLikeness } from "../naming/sounds-like";
import { services } from "../services";
import type { Target } from "../speakers/owner-actions";
import { assign } from "../speakers/owner-actions";
import { addQuietRange } from "../store/audio/quiet-ranges";
import {
  newestTurnsQuery,
  RECENT_TURNS,
} from "../store/conversations/transcript-rows";
import { heldSpeechSql } from "../store/jobs/job-status";
import { keepServerSamples } from "../store/people/samples";
import { latestPassages, wordless } from "./latest-turns";

const { db, drop, reset } = testDb();
beforeEach(reset);
afterAll(drop);

const ANA = [1, 0, 0];
const NEAR_ANA = [0.55, 0.835, 0];
const NOBODY = [0, 0, 1];
const person = (name: string, isOwner = false) => {
  const id = randomUUID();
  db.insert(people).values({ aliases: [], id, isOwner, name }).run();
  return id;
};
// One passage `minutesAgo`: one voice, each turn `seconds` long.
function passage(
  minutesAgo: number,
  { seconds = 9, texts = ["Made-up words."] } = {}
) {
  return seedConversation(
    db,
    texts.map((text, i) => ({
      end: i * 10 + seconds,
      speakerId: "voice",
      start: i * 10,
      text,
    })),
    { at: clock().getTime() - minutesAgo * MIN, ms: 5 * MIN }
  );
}
// Its voices listened to, each turn sounding like `vector`; none kept without one.
const listen = (
  held: { id: string; jobId: string },
  vector?: number[],
  turns = 1
) =>
  keepServerSamples(
    db,
    held.jobId,
    vector
      ? Array.from({ length: turns }, (_, turnIndex) => ({
          conversationId: held.id,
          durationSeconds: 9,
          embedding: vector,
          jobId: held.jobId,
          modelId: "test",
          modelRevision: "1",
          speakerLabel: "voice",
          turnIndex,
        }))
      : []
  );
const say = (jobId: string, target: Target, turnIndex: number | null = null) =>
  assign(db, { jobId, speakerLabel: "voice", target, turnIndex });
const read = ({ busy = "", isOn = true } = {}) =>
  latestPassages(
    db,
    { isListeningTo: (id) => id === busy, isOn: () => isOn },
    () => readRecentLikeness(db)
  );
const states = () => read().map((p) => p.turns.map((t) => t.speaker.state));

test("words show before anyone listened, then say how far the voices got", () => {
  const { jobId } = passage(5);
  const [waiting] = read();
  expect(waiting).toMatchObject({
    turns: [
      { speaker: { name: null, state: "pending" }, text: "Made-up words." },
    ],
    voices: "waiting",
  });
  expect(read({ busy: jobId })[0]?.voices).toBe("identifying");
  expect(read({ isOn: false })[0]?.voices).toBe("off");
});

test("passages are newest first, each in the order spoken, with one voice id a voice", () => {
  passage(30, { texts: ["Older."] });
  passage(5, { texts: ["First.", "Second."] });
  const passages = read();
  expect(passages.map((p) => p.turns.map((t) => t.text))).toEqual([
    ["First.", "Second."],
    ["Older."],
  ]);
  const [a, b] = passages[0]?.turns ?? [];
  expect(a?.speaker.voice).toBe(b?.speaker.voice ?? "");
});

// One recording `secondsAgo`, on `source`, its words at 0 to 4 s, its wake marked when `wake`.
function recording(
  secondsAgo: number,
  text: string,
  {
    closedAfter,
    source = "pendant-a",
    wake = false,
  }: { closedAfter?: number; source?: string; wake?: boolean } = {}
) {
  const at = clock().getTime() - secondsAgo * 1000;
  const held = seedConversation(
    db,
    [{ end: 4, speakerId: "voice", start: 0, text }],
    { at, ms: 4000 }
  );
  const job = db
    .select()
    .from(transcriptionJobs)
    .where(sql`${transcriptionJobs.id} = ${held.jobId}`)
    .get();
  if (!job) throw new Error("no job");
  db.update(transcriptionJobs)
    .set({
      settings: {
        ...job.settings,
        ...(wake && {
          wake: {
            end: at + 1500,
            start: at,
            ...(closedAfter !== undefined && {
              closed: true,
              speechEnd: at + closedAfter * 1000,
            }),
          },
        }),
      },
      sourceId: source,
    })
    .where(sql`${transcriptionJobs.id} = ${held.jobId}`)
    .run();
  return held;
}
const shown = () =>
  read().map((p) => ({
    jobId: p.jobId,
    turns: p.turns.map((t) => [t.turnIndex, t.text]),
  }));

// The fast track cut his "Hey Life" at a 2 s pause: the rest of what he said is the next recording, 5 s later.
test("a wake and the recording joining it within Life's gap are one passage, every word in the order spoken", () => {
  const first = recording(120, "Hey Life, remind me", { wake: true });
  const rest = recording(111, "to water the fern tomorrow");
  expect(shown().filter((p) => p.jobId === first.jobId)).toStrictEqual([
    {
      jobId: first.jobId,
      turns: [
        [0, "Hey Life, remind me"],
        [1, "to water the fern tomorrow"],
      ],
    },
  ]);
  expect(shown().some((p) => p.jobId === rest.jobId)).toBe(false);
  expect(read()).toHaveLength(1);
});

test("another source's recording between a wake and its rest leaves them one passage", () => {
  const first = recording(120, "Hey Life, remind me", { wake: true });
  const other = recording(117, "Made-up words.", { source: "pendant-b" });
  recording(111, "to water the fern tomorrow");
  expect(shown()).toStrictEqual([
    { jobId: other.jobId, turns: [[0, "Made-up words."]] },
    {
      jobId: first.jobId,
      turns: [
        [0, "Hey Life, remind me"],
        [1, "to water the fern tomorrow"],
      ],
    },
  ]);
});

test("a joined recording keeps its own voice's guess", () => {
  const known = passage(60 * 30);
  listen(known, ANA);
  say(known.jobId, { kind: "person", personId: person("Ana") });
  const first = recording(120, "Hey Life, remind me", { wake: true });
  listen(first, NOBODY);
  const rest = recording(111, "to water the fern tomorrow");
  listen(rest, NEAR_ANA);
  const joined = read().find((p) => p.jobId === first.jobId);
  expect(joined?.turns.map((t) => t.speaker.state)).toEqual([
    "too_short",
    "guess",
  ]);
  expect(joined?.turns[1]?.speaker.name).toBe("Ana");
});

test("only a marked wake joins: an unmarked recording, a later wake, another source or a pause past the gap stay apart", () => {
  const plain = recording(300, "Made-up words.");
  const plainNext = recording(294, "More made-up words.");
  const wake = recording(240, "Hey Life, one", { wake: true });
  const ownWake = recording(234, "Hey Life, two", { wake: true });
  const other = recording(180, "Hey Life, three", { wake: true });
  const elsewhere = recording(174, "From the other pendant.", {
    source: "pendant-b",
  });
  const late = recording(120, "Hey Life, four", { wake: true });
  const afterPause = recording(100, "Twenty seconds later.");
  expect(new Set(shown().map((p) => p.jobId))).toStrictEqual(
    new Set(
      [plain, plainNext, wake, ownWake, other, elsewhere, late, afterPause].map(
        (h) => h.jobId
      )
    )
  );
});

test("nothing said after a closed request joins it; the rest of the request itself does", () => {
  const wake = recording(120, "Hey Life, remind me", {
    closedAfter: 14,
    wake: true,
  });
  const rest = recording(111, "to water the fern tomorrow");
  const later = recording(102, "Are you coming to dinner?");
  expect(shown().map((p) => [p.jobId, p.turns.length])).toStrictEqual([
    [later.jobId, 1],
    [wake.jobId, 2],
  ]);
  expect(shown().some((p) => p.jobId === rest.jobId)).toBe(false);
});

test("a voice is named by him, recognized by sound, guessed, or left unnamed", () => {
  const ana = person("Ana");
  const known = passage(60 * 30);
  listen(known, ANA);
  say(known.jobId, { kind: "person", personId: ana });
  const alike = passage(40);
  listen(alike, NEAR_ANA);
  const nobody = passage(30);
  listen(nobody, NOBODY);
  const short = passage(20, { seconds: 2 });
  listen(short);
  const unheard = passage(15);
  listen(unheard);
  const named = passage(10);
  listen(named);
  say(named.jobId, { kind: "person", personId: ana });
  const heard = passage(5);
  listen(heard);
  db.insert(speakerAssignments)
    .values({
      jobId: heard.jobId,
      personId: ana,
      score: 0.8,
      source: "recognized",
      speakerLabel: "voice",
      status: "person",
    })
    .run();
  expect(states()).toEqual([
    ["recognized"],
    ["named"],
    ["unmatched"],
    ["too_short"],
    ["unmatched"],
    ["guess"],
  ]);
  const speakers = read().map((p) => p.turns[0]?.speaker);
  expect(speakers[0]).toMatchObject({ match: 0.8, name: "Ana" });
  expect(speakers[1]).toMatchObject({ match: null, name: "Ana" });
  expect(speakers[5]?.name).toBe("Ana");
  expect(speakers[5]?.match).toBeCloseTo(0.55, 2);
});

test("his answer is never guessed over, and a correction elsewhere ends a guess", () => {
  const ana = person("Ana");
  const known = passage(60 * 30);
  listen(known, ANA);
  say(known.jobId, { kind: "person", personId: ana });
  const alike = passage(10);
  listen(alike, NEAR_ANA);
  expect(states()).toEqual([["guess"]]);
  say(known.jobId, { kind: "person", personId: person("Bo") });
  expect(read()[0]?.turns[0]?.speaker.name).toBe("Bo");
  say(alike.jobId, { kind: "not_relevant" });
  expect(states()).toEqual([["unmatched"]]);
});

test("a turn he named alone keeps its own name", () => {
  const held = passage(5, { texts: ["One.", "Two."] });
  listen(held);
  say(held.jobId, { kind: "person", personId: person("Ana") }, 1);
  expect(states()).toEqual([["unmatched", "named"]]);
});

test("a turn recognition set apart from its voice never takes that voice's guess", () => {
  const known = passage(60 * 30);
  listen(known, ANA);
  say(known.jobId, { kind: "person", personId: person("Ana") });
  const held = passage(5, { texts: ["One.", "Two."] });
  listen(held, NEAR_ANA, 2);
  expect(states()).toEqual([["guess", "guess"]]);
  db.insert(speakerAssignments)
    .values({
      candidateId: randomUUID(),
      jobId: held.jobId,
      source: "recognized",
      speakerLabel: "voice",
      status: "unknown",
      turnIndex: 1,
    })
    .run();
  expect(states()).toEqual([["guess", "unmatched"]]);
});

test("media and dictated words never leave", () => {
  const tv = passage(20);
  say(tv.jobId, { kind: "media" });
  const dictated = passage(10);
  const at = clock().getTime() - 10 * MIN;
  addQuietRange(db, {
    endedAt: new Date(at + 5 * MIN).toISOString(),
    id: randomUUID(),
    source: "made.up.app",
    startedAt: new Date(at - MIN).toISOString(),
  });
  expect(dictated.jobId).not.toBe(tv.jobId);
  expect(read()).toEqual([]);
});

test("the window is whole passages up to 40 turns, none over a day old", () => {
  passage(DAY / MIN + 10, { texts: ["Yesterday."] });
  for (const minutes of [50, 40, 30, 20]) {
    passage(minutes, { texts: Array.from({ length: 15 }, (_, i) => `${i}.`) });
  }
  expect(read().map((p) => p.turns.length)).toEqual([15, 15, 15]);
});

test("speech without words says how much, since when, and what will never come", () => {
  const job = (state: "failed" | "queued" | "submitted", minutesAgo: number) =>
    db
      .insert(transcriptionJobs)
      .values({
        audioSha256: randomUUID(),
        billableSeconds: 60,
        createdAt: new Date(clock().getTime() - minutesAgo * MIN),
        preparedDurationSeconds: 60,
        settings: { keyterms: [], languageCode: null, numSpeakers: null },
        settingsHash: randomUUID(),
        state,
      })
      .run();
  const held = { isTranscribing: () => true };
  expect(wordless(db, held)).toMatchObject({
    gaveUpSeconds: 0,
    waitingSince: null,
  });
  job("queued", 12);
  job("submitted", 3);
  job("failed", 30);
  const now = wordless(db, held);
  expect(now).toMatchObject({
    blockedBy: null,
    gaveUpSeconds: 60,
    queuedSeconds: 60,
    writingSeconds: 60,
  });
  const age = clock().getTime() - Date.parse(now.waitingSince ?? "");
  expect(Math.round(age / MIN)).toBe(12);
  expect(wordless(db, { isTranscribing: () => false }).blockedBy).toBe(
    "transcription_off"
  );
});

test("only the phone's token opens it, and nothing keeps a copy", async () => {
  passage(5);
  const others = {
    CORRECTIONS_TOKEN_HASH: "corrector",
    LIFE_TOKEN_HASH: "life",
    MAP_TOKEN_HASH: "map",
    READ_TOKEN_HASH: "reader",
  };
  const app = createApp(
    services(
      testConfig(
        "http://localhost:1",
        Object.fromEntries(
          Object.entries(others).map(([k, v]) => [k, sha256Hex(v)])
        )
      ),
      db,
      { intelligence: null }
    )
  );
  const get = (token: string) =>
    app.request("/turns/latest", {
      headers: { Authorization: `Bearer ${token}` },
    });
  const answer = await get(OWNER_TOKEN);
  expect(answer.status).toBe(200);
  expect(answer.headers.get("Cache-Control")).toBe("no-store");
  expect(await answer.json()).toMatchObject({ passages: [{ turns: [{}] }] });
  const refused = await Promise.all(
    Object.values(others).map(async (token) => await get(token))
  );
  expect(refused.map((r) => r.status)).toEqual([403, 403, 403, 403]);
});

const SCANS =
  /SCAN (?:turns|transcription_jobs|speech_fragments)(?! USING INDEX)/u;
test("a read every few seconds stays on indexes, whatever the archive holds", () => {
  const plan = (query: SQL) =>
    db
      .all<{ detail: string }>(sql`explain query plan ${query}`)
      .map((r) => r.detail)
      .join("\n");
  const range: [Date, Date] = [new Date(0), clock()];
  const turns = plan(newestTurnsQuery(db, range, RECENT_TURNS).getSQL());
  expect(turns).toContain("USING INDEX turns_start_at");
  expect(turns).not.toMatch(SCANS);
  const held = plan(heldSpeechSql(clock().getTime() - DAY));
  expect(held).toContain("transcription_jobs_failed_updated");
  expect(held).not.toMatch(SCANS);
});
