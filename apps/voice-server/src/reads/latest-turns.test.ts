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

import { createApp } from "../app";
import { readRecentLikeness } from "../naming/sounds-like";
import { services } from "../services";
import type { Target } from "../speakers/owner-actions";
import { assign } from "../speakers/owner-actions";
import { heldSpeechSql } from "../store/job-status";
import { addQuietRange } from "../store/quiet-ranges";
import { keepServerSamples } from "../store/samples";
import { newestTurnsQuery, RECENT_TURNS } from "../store/transcript-rows";
import {
  OWNER_TOKEN,
  seedConversation,
  testConfig,
  testDb,
} from "../test-support/testing";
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
  const held = { isTranscribing: () => true, macStuckSince: () => null };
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
  expect(
    wordless(db, { ...held, macStuckSince: () => clock() }).blockedBy
  ).toBe("mac_away");
  expect(wordless(db, { ...held, isTranscribing: () => false }).blockedBy).toBe(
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
  const refused = await Promise.all(Object.values(others).map(get));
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
