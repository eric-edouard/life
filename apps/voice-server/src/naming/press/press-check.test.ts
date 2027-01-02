import { describe, expect, it, spyOn } from "bun:test";

import { events } from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  fakeSpeechService,
  pendantOgg,
  spokenWord,
  testConfig,
  testDb,
} from "../../../test-support/testing";
import type { ProfilesByModel } from "../../speakers/index";
import {
  addQuietRange,
  loadRecordingChoices,
  setSwitches,
} from "../../store/index";
import type { Heard } from "../../transcribe/index";
import { hearPress, pressCandidatesOf, pressTurnsOf } from "./press-check";

// Made-up voices: unit vectors on one axis each (192 dims, the identity service's).
const axis = (i: number) =>
  Array.from({ length: 192 }, (_, k) => (k === i ? 1 : 0));
const HIS = axis(5);
const CLARA = axis(7);
const STRANGER = axis(9);
// Mid-range between HIS and STRANGER (cosine ~0.35): neither confirmed owner nor clearly not owner.
const MID = Array.from({ length: 192 }, (_, k) =>
  k === 5 ? 0.35 : k === 9 ? 0.937 : 0
);
const MODEL = "test/ecapa@r1";

const voices = (who: "him" | "him and clara" | "none"): ProfilesByModel =>
  new Map(
    who === "none"
      ? []
      : [
          [
            MODEL,
            {
              people: [
                {
                  conversations: ["c1"],
                  exemplars: [HIS],
                  isOwner: true,
                  personId: "owner",
                },
                ...(who === "him and clara"
                  ? [
                      {
                        conversations: ["c2"],
                        exemplars: [CLARA],
                        isOwner: false,
                        personId: "clara",
                      },
                    ]
                  : []),
              ],
              strangerConversations: [],
              strangers: [],
            },
          ],
        ]
  );

const turn = (speaker: string, start: number, end: number) => ({
  end,
  language: "en",
  scores: null,
  speaker,
  start,
});

const said = (at: number, text: string) =>
  text.split(" ").map((w, i) => spokenWord(at + i * 0.4, w));

const heardOf = (turns: Heard["turns"], words: Heard["words"]): Heard => ({
  durationSeconds: Math.max(...turns.map((t) => t.end), 0),
  models: {},
  turns,
  words,
});

const embedding = (vector: number[], durationSeconds = 3) => ({
  durationSeconds,
  embedding: vector,
  modelId: "test/ecapa",
  modelRevision: "r1",
});

const FROM = Date.parse("2026-01-05T10:00:00.000Z");
const TO = Date.parse("2026-01-05T10:00:10.000Z");

describe("press-check: candidate selection and turn labeling", () => {
  it("picks at most one clean sample per speaker (the longest) across multiple turns", () => {
    const heard = heardOf(
      [
        turn("0", 0, 2),
        turn("1", 2.5, 4.5),
        turn("0", 5, 9),
        turn("1", 9.5, 13.5),
        turn("2", 14, 18), // wordless speaker: skipped
      ],
      [
        ...said(0.2, "first part"),
        ...said(2.7, "clara short"),
        ...said(5.2, "longer owner turn"),
        ...said(9.7, "clara longer turn"),
      ]
    );
    const sampled = pressCandidatesOf(heard);
    expect(sampled.candidates).toEqual([
      { range: [5, 9], turnIndex: 2 },
      { range: [9.5, 13.5], turnIndex: 3 },
    ]);
  });

  it("labels him alone, him then another, another alone, and joins neighbours of the same who", () => {
    const heard = heardOf(
      [turn("0", 0, 3), turn("0", 3.5, 6), turn("1", 6.5, 9.5)],
      [
        ...said(0.2, "book a table"),
        ...said(3.7, "for tonight"),
        ...said(6.7, "make it eight"),
      ]
    );
    const sampled = pressCandidatesOf(heard);
    expect(sampled.candidates).toHaveLength(2);

    // Him then another (two adjacent owner turns joined into one)
    expect(
      pressTurnsOf(
        heard.turns,
        sampled,
        [embedding(HIS), embedding(CLARA)],
        voices("him and clara")
      )
    ).toEqual([
      { text: "book a table for tonight", who: "owner" },
      { text: "make it eight", who: "other" },
    ]);

    // Him alone
    const alone = heardOf([turn("0", 0, 3)], said(0.2, "remind me tomorrow"));
    const sampledAlone = pressCandidatesOf(alone);
    expect(
      pressTurnsOf(alone.turns, sampledAlone, [embedding(HIS)], voices("him"))
    ).toEqual([{ text: "remind me tomorrow", who: "owner" }]);

    // Another alone
    expect(
      pressTurnsOf(
        alone.turns,
        sampledAlone,
        [embedding(STRANGER)],
        voices("him")
      )
    ).toEqual([{ text: "remind me tomorrow", who: "other" }]);
  });

  it("marks unsure voice, no enrolled profile, short turns, overlapping and unplaced words as unsure", () => {
    // Mid-range unsure voice
    const single = heardOf([turn("0", 0, 3)], said(0.2, "maybe me"));
    const sampledSingle = pressCandidatesOf(single);
    expect(
      pressTurnsOf(single.turns, sampledSingle, [embedding(MID)], voices("him"))
    ).toEqual([{ text: "maybe me", who: "unsure" }]);

    // No enrolled profile -> never guesses owner
    expect(
      pressTurnsOf(
        single.turns,
        sampledSingle,
        [embedding(HIS)],
        voices("none")
      )
    ).toEqual([{ text: "maybe me", who: "unsure" }]);

    // Short turn (< 1.5 s), overlapping word, unplaced word -> all unsure, neighbours joined
    const messy = heardOf(
      [turn("0", 0, 1), turn("1", 0.8, 1.6)],
      [
        spokenWord(0.1, "quick"),
        spokenWord(0.85, "overlap"),
        spokenWord(4, "unplaced"),
      ]
    );
    const sampledMessy = pressCandidatesOf(messy);
    expect(sampledMessy.candidates).toEqual([]);
    expect(pressTurnsOf(messy.turns, sampledMessy, [], voices("him"))).toEqual([
      { text: "quick overlap unplaced", who: "unsure" },
    ]);
  });

  it("returns empty turns on silence", () => {
    const silent = heardOf([], []);
    const sampled = pressCandidatesOf(silent);
    expect(pressTurnsOf(silent.turns, sampled, [], voices("him"))).toEqual([]);
  });

  it("keeps a clip under my_conversations only when his confirmed voice is in it", () => {
    const mixed = heardOf(
      [turn("0", 0, 3), turn("1", 3.5, 6.5), turn("2", 7, 8)],
      [
        ...said(0.2, "my part"),
        ...said(3.7, "friend part"),
        spokenWord(7.2, "short"),
      ]
    );
    const sampledMixed = pressCandidatesOf(mixed);

    // My conversations: keeps conversation when owner speaks
    expect(
      pressTurnsOf(
        mixed.turns,
        sampledMixed,
        [embedding(HIS), embedding(CLARA)],
        voices("him and clara"),
        true
      )
    ).toEqual([
      { text: "my part", who: "owner" },
      { text: "friend part", who: "other" },
      { text: "short", who: "unsure" },
    ]);

    // My conversations without confirmed owner: drops everything
    const otherOnly = heardOf([turn("0", 0, 3)], said(0.2, "private chat"));
    const sampledOther = pressCandidatesOf(otherOnly);
    expect(
      pressTurnsOf(
        otherOnly.turns,
        sampledOther,
        [embedding(CLARA)],
        voices("him and clara"),
        true
      )
    ).toEqual([]);
  });
});

describe("hearPress: speech service, quiet ranges, recording choices and events", () => {
  it("embeds once per speaker at interactive priority and logs only numbers in press.heard", async () => {
    const env = testDb();
    loadRecordingChoices(env.db);
    const speech = fakeSpeechService();
    speech.heard = heardOf(
      [turn("0", 0, 2.5), turn("0", 3, 6), turn("1", 6.5, 9.5)],
      [
        ...said(0.2, "secret alpha"),
        ...said(3.2, "secret beta"),
        ...said(6.7, "secret gamma"),
      ]
    );
    speech.cut = ([start, end]) => ({
      durationSeconds: end - start,
      embedding: start < 6 ? HIS : CLARA,
    });
    try {
      const config = testConfig("http://127.0.0.1:1", {
        IDENTITY_SECRET: "speech-test-secret",
        IDENTITY_URL: `http://127.0.0.1:${speech.server.port}`,
      });
      const result = await hearPress(
        { config, db: env.db },
        pendantOgg(10),
        [FROM, TO],
        undefined,
        () => voices("him and clara")
      );
      expect(result).toEqual({
        turns: [
          { text: "secret alpha secret beta", who: "owner" },
          { text: "secret gamma", who: "other" },
        ],
      });
      expect(speech.priorities).toEqual(["interactive"]);
      expect(speech.rangePriorities).toEqual(["interactive"]);
      // Only 2 samples embedded in one call (one per speaker), not 3 turns.
      expect(speech.ranges).toEqual([
        [
          [3, 6],
          [6.5, 9.5],
        ],
      ]);

      const logged = env.db
        .select()
        .from(events)
        .where(eq(events.name, "press.heard"))
        .all();
      expect(logged).toHaveLength(1);
      expect(logged[0]?.fields).toMatchObject({
        from: FROM,
        other: 1,
        owner: 1,
        to: TO,
        turns: 2,
        unsure: 0,
      });
      z.object({
        embedMs: z.number(),
        hearingMs: z.number(),
        ms: z.number(),
      }).parse(logged[0]?.fields);
      const raw = JSON.stringify(logged);
      expect(raw).not.toContain("secret");
      expect(raw).not.toContain("alpha");
      expect(raw).not.toContain("gamma");
    } finally {
      env.db.$client.run("delete from recording_choices");
      loadRecordingChoices(env.db);
      await speech.server.stop(true);
    }
  });

  it("holds before transcribing and also when a quiet range is added while transcribing", async () => {
    const env = testDb();
    loadRecordingChoices(env.db);
    const speech = fakeSpeechService();
    speech.heard = heardOf([turn("0", 0, 3)], said(0.2, "should not escape"));
    try {
      const config = testConfig("http://127.0.0.1:1", {
        IDENTITY_SECRET: "speech-test-secret",
        IDENTITY_URL: `http://127.0.0.1:${speech.server.port}`,
      });
      // Added while transcribing: speech service transcribes, then quiet range appears before embed/answer.
      speech.meanwhile = () => {
        addQuietRange(env.db, {
          endedAt: new Date(TO).toISOString(),
          id: "q-mid",
          source: "com.example.dictation",
          startedAt: new Date(FROM).toISOString(),
        });
        return Promise.resolve();
      };
      const mid = await hearPress(
        { config, db: env.db },
        pendantOgg(3),
        [FROM, TO],
        undefined,
        () => voices("him")
      );
      expect(mid).toEqual({ error: "held" });
      expect(speech.ranges).toHaveLength(0);

      // Already present before transcribing: never calls speech service.
      const blocksBefore = speech.blocks;
      const before = await hearPress(
        { config, db: env.db },
        pendantOgg(3),
        [FROM, TO],
        undefined,
        () => voices("him")
      );
      expect(before).toEqual({ error: "held" });
      expect(speech.blocks).toBe(blocksBefore);
    } finally {
      env.db.$client.run("delete from recording_choices");
      loadRecordingChoices(env.db);
      await speech.server.stop(true);
    }
  });

  it("gives nothing of a conversation he is not in, under my_conversations", async () => {
    const env = testDb();
    env.db.$client.run(
      "insert into recording_choices (revision, at, voices, audio) values (1, 0, 'my_conversations', 'audio_and_words')"
    );
    loadRecordingChoices(env.db);
    const speech = fakeSpeechService();
    speech.heard = heardOf(
      [turn("0", 0, 3), turn("1", 3.5, 6.5)],
      [...said(0.2, "their words"), ...said(3.7, "other words")]
    );
    speech.cut = ([start, end]) => ({
      durationSeconds: end - start,
      embedding: start < 3.5 ? STRANGER : CLARA,
    });
    try {
      const config = testConfig("http://127.0.0.1:1", {
        IDENTITY_SECRET: "speech-test-secret",
        IDENTITY_URL: `http://127.0.0.1:${speech.server.port}`,
      });
      const result = await hearPress(
        { config, db: env.db },
        pendantOgg(7),
        [FROM, TO],
        undefined,
        () => voices("him and clara")
      );
      expect(result).toEqual({ turns: [] });
    } finally {
      env.db.$client.run("delete from recording_choices");
      loadRecordingChoices(env.db);
      await speech.server.stop(true);
    }
  });

  it("leaves a language local speech doesn't hear to the recording, whoever speaks it", async () => {
    const env = testDb();
    loadRecordingChoices(env.db);
    const speech = fakeSpeechService();
    speech.cut = () => ({ durationSeconds: 3, embedding: HIS });
    try {
      const config = testConfig("http://127.0.0.1:1", {
        IDENTITY_SECRET: "speech-test-secret",
        IDENTITY_URL: `http://127.0.0.1:${speech.server.port}`,
        LIFE_CLOUD_SPEECH_SCOPE: "hybrid",
        OPENROUTER_API_KEY: "test-key",
      });
      setSwitches(env.db, { transcriber: "hybrid" });
      const heardIn = async (language: string) => {
        speech.heard = heardOf(
          [turn("0", 0, 3), { ...turn("1", 3.5, 6.5), language }],
          [...said(0.2, "book it"), ...said(3.7, "garbled words")]
        );
        return await hearPress(
          { config, db: env.db },
          pendantOgg(7),
          [FROM, TO],
          undefined,
          () => voices("him")
        );
      };
      expect(await heardIn("th")).toEqual({ error: "language" });
      expect(speech.ranges).toHaveLength(0);
      expect(await heardIn("fr")).toHaveProperty("turns");
    } finally {
      setSwitches(env.db, { transcriber: "local" });
      env.db.$client.run("delete from recording_choices");
      loadRecordingChoices(env.db);
      await speech.server.stop(true);
    }
  });

  it("never sends the clip to a speech service on another computer, whatever he records", async () => {
    const env = testDb();
    loadRecordingChoices(env.db);
    const fetched = spyOn(globalThis, "fetch");
    try {
      const config = testConfig("http://127.0.0.1:1", {
        IDENTITY_SECRET: "speech-test-secret",
        IDENTITY_URL: "http://speech.example.test",
      });
      expect(
        await hearPress({ config, db: env.db }, pendantOgg(3), [FROM, TO])
      ).toMatchObject({ error: "identity_unavailable" });
      expect(fetched).not.toHaveBeenCalled();
    } finally {
      fetched.mockRestore();
    }
  });

  it("returns error when speech service is busy or down", async () => {
    const env = testDb();
    loadRecordingChoices(env.db);
    const speech = fakeSpeechService();
    try {
      const config = testConfig("http://127.0.0.1:1", {
        IDENTITY_SECRET: "speech-test-secret",
        IDENTITY_URL: `http://127.0.0.1:${speech.server.port}`,
      });
      speech.busy = true;
      expect(
        await hearPress({ config, db: env.db }, pendantOgg(3), [FROM, TO])
      ).toMatchObject({ error: "identity_busy" });

      speech.busy = false;
      speech.failing = true;
      expect(
        await hearPress({ config, db: env.db }, pendantOgg(3), [FROM, TO])
      ).toMatchObject({ error: "identity_unavailable" });
    } finally {
      env.db.$client.run("delete from recording_choices");
      loadRecordingChoices(env.db);
      await speech.server.stop(true);
    }
  });
});
