import { describe, expect, it } from "bun:test";

import type { ProfilesByModel } from "../speakers/index";
import { addQuietRange, setSwitches } from "../store/index";
import {
  fakeSpeechService,
  pendantOgg,
  spokenWord,
  testConfig,
  testDb,
} from "../test-support/testing";
import type { Heard } from "../transcribe/index";
import {
  hearVerifiedHeyLife,
  heyLifeSamplesOf,
  heyLifeVerdictOf,
} from "./hey-life-verified";

// Made-up voices: unit vectors on one axis each (192 dims, the identity service's).
const axis = (i: number) =>
  Array.from({ length: 192 }, (_, k) => (k === i ? 1 : 0));
const HIS = axis(5);
const CLARA = axis(7);
const STRANGER = axis(9);
const MODEL = "test/ecapa@r1";
const voices = (
  people: "him" | "him and clara" | "clara",
  strangers: number[][] = []
) =>
  new Map([
    [
      MODEL,
      {
        people: [
          ...(people === "clara"
            ? []
            : [
                {
                  conversations: ["c1"],
                  exemplars: [HIS],
                  isOwner: true,
                  personId: "owner",
                },
              ]),
          ...(people === "him"
            ? []
            : [
                {
                  conversations: ["c2"],
                  exemplars: [CLARA],
                  isOwner: false,
                  personId: "clara",
                },
              ]),
        ],
        strangerConversations: strangers.map(() => "s"),
        strangers,
      },
    ],
  ]) as ProfilesByModel;

const turn = (speaker: string, start: number, end: number) => ({
  end,
  language: "en",
  scores: null,
  speaker,
  start,
});
/** Words one per second from `at`, each 0.3 s long. */
const said = (at: number, text: string) =>
  text.split(" ").map((w, i) => spokenWord(at + i * 0.5, w));
const heardOf = (turns: Heard["turns"], words: Heard["words"]): Heard => ({
  durationSeconds: Math.max(...turns.map((t) => t.end), 0),
  models: {},
  turns,
  words,
});
const HIS_ASK = heardOf(
  [turn("0", 0, 4)],
  said(0, "Hey Life, add test oat milk")
);
const embedding = (vector: number[], durationSeconds = 4) => ({
  durationSeconds,
  embedding: vector,
  modelId: "test/ecapa",
  modelRevision: "r1",
});

describe("hey-life-verified: what the transcript alone decides", () => {
  it("takes his words and one clean range per turn holding words", () => {
    expect(heyLifeSamplesOf(HIS_ASK)).toEqual({
      ranges: [[0, 4]],
      text: "Hey Life, add test oat milk",
    });
  });

  for (const [what, words] of [
    ["no wake phrase", said(0, "add test oat milk please now")],
    ["a misheard wake", said(0, "hey live, add test oat milk")],
    ["a bare greeting", said(0, "Hey Life.")],
    ["a bare greeting after preamble", said(0, "see you tomorrow Hey Life.")],
    ["a clipped greeting missing Hey", said(0, "Life, add test oat milk")],
    ["a clipped greeting missing H", said(0, "ey Life, add test oat milk")],
    ["a clipped greeting missing Life", said(0, "Hey, add test oat milk")],
    ["a clipped greeting partial name", said(0, "Hey Li, add test oat milk")],
    [
      "duplicate wake phrases",
      said(0, "Hey Life, add milk. Hey Life, add bread"),
    ],
    [
      "misheard wake beside a real wake",
      said(0, "Hey live, sorry, Hey Life, add oat milk"),
    ],
  ] as const) {
    it(`gives no text for ${what}`, () => {
      expect(heyLifeSamplesOf(heardOf([turn("0", 0, 8)], [...words]))).toEqual({
        why: "no_wake",
      });
    });
  }

  it("strips preamble before the single anchored greeting while keeping all turns for voice verification", () => {
    const sameTurn = heardOf(
      [turn("0", 0, 5)],
      said(0, "see you tomorrow Hey Life, add test oat milk")
    );
    expect(heyLifeSamplesOf(sameTurn)).toEqual({
      ranges: [[0, 5]],
      text: "Hey Life, add test oat milk",
    });

    const priorTurn = heardOf(
      [turn("0", 0, 2.2), turn("0", 2.4, 5.5)],
      [...said(0, "okay see you"), ...said(2.5, "Hey Life, add test oat milk")]
    );
    expect(heyLifeSamplesOf(priorTurn)).toEqual({
      ranges: [
        [0, 2.2],
        [2.4, 5.5],
      ],
      text: "Hey Life, add test oat milk",
    });
  });

  it("rejects a short unverified preamble turn and ambiguous split greetings across pauses or speakers", () => {
    const shortPreamble = heardOf(
      [turn("0", 0, 0.8), turn("0", 1, 4)],
      [...said(0, "wait"), ...said(1, "Hey Life, add test oat milk")]
    );
    expect(heyLifeSamplesOf(shortPreamble)).toEqual({ why: "no_clean_sample" });

    const pausedSplit = heardOf(
      [turn("0", 0, 2), turn("0", 3.5, 6)],
      [
        spokenWord(0.2, "oh"),
        spokenWord(1.4, "Hey"),
        spokenWord(3.6, "Life,"),
        spokenWord(4.2, "add"),
        spokenWord(4.8, "milk"),
      ]
    );
    expect(heyLifeSamplesOf(pausedSplit)).toEqual({ why: "no_wake" });

    const crossSpeakerSplit = heardOf(
      [turn("0", 0, 2), turn("1", 2.1, 5)],
      [
        spokenWord(0.2, "oh"),
        spokenWord(1.6, "Hey"),
        spokenWord(2.2, "Life,"),
        spokenWord(2.8, "add"),
        spokenWord(3.4, "milk"),
      ]
    );
    expect(heyLifeSamplesOf(crossSpeakerSplit)).toEqual({ why: "no_wake" });
  });

  it("never assigns a guest's last word to the previous speaker through timing slack", () => {
    const words = [...said(0, "Hey Life, send it"), spokenWord(4, "now")];
    const owner = turn("0", 0, 4);
    const guest = turn("1", 4, 4.4);
    for (const turns of [
      [owner, guest],
      [guest, owner],
    ]) {
      expect(heyLifeSamplesOf(heardOf(turns, words))).toEqual({
        why: "no_clean_sample",
      });
    }
    for (const turns of [
      [turn("0", 0, 4.3), guest],
      [owner, turn("1", 4.3, 5)],
    ]) {
      expect(heyLifeSamplesOf(heardOf(turns, words))).toEqual({
        why: "words_outside_turns",
      });
    }
  });

  it("is not verified when a turn of his is under 1.5 s of clean speech", () => {
    const heard = heardOf([turn("0", 0, 1.2)], said(0, "Hey Life, go"));
    expect(heyLifeSamplesOf(heard)).toEqual({ why: "no_clean_sample" });
  });

  it("is not verified when a word falls in no turn, or nothing was said", () => {
    expect(
      heyLifeSamplesOf(
        heardOf(
          [turn("0", 0, 4)],
          [...said(0, "Hey Life, add milk"), spokenWord(8, "bread")]
        )
      )
    ).toEqual({
      why: "words_outside_turns",
    });
    expect(heyLifeSamplesOf(heardOf([turn("0", 0, 4)], []))).toEqual({
      why: "no_speech",
    });
  });

  it("accepts a long boundary word whose span strictly overlaps a single turn, and rejects disjoint outer words", () => {
    // A drawn-out opening "Hey" spanning [0.0, 0.9] has midpoint 0.45 (> 0.25 s before turn start 0.75)
    // but strictly overlaps the verified turn [0.75, 4.0].
    expect(
      heyLifeSamplesOf(
        heardOf(
          [turn("0", 0.75, 4)],
          [
            { end: 0.9, start: 0, text: "Hey" },
            ...said(1, "Life, add oat milk"),
          ]
        )
      )
    ).toEqual({
      ranges: [[0.75, 4]],
      text: "Hey Life, add oat milk",
    });

    // Disjoint leading "Hey Life" entirely before the owner's verified turn must be rejected.
    expect(
      heyLifeSamplesOf(
        heardOf(
          [turn("0", 1, 4)],
          [
            { end: 0.3, start: 0, text: "Hey" },
            { end: 0.65, start: 0.35, text: "Life," },
            ...said(1.1, "add oat milk"),
          ]
        )
      )
    ).toEqual({ why: "words_outside_turns" });

    // Disjoint trailing bystander words entirely after the owner's verified turn must be rejected.
    expect(
      heyLifeSamplesOf(
        heardOf(
          [turn("0", 0, 3)],
          [
            ...said(0.1, "Hey Life, add milk"),
            { end: 3.55, start: 3.35, text: "and" },
            { end: 3.9, start: 3.6, text: "eggs" },
          ]
        )
      )
    ).toEqual({ why: "words_outside_turns" });

    // Disjoint trailing bystander word even 50 ms after the owner's turn must be rejected.
    expect(
      heyLifeSamplesOf(
        heardOf(
          [turn("0", 0, 3)],
          [
            ...said(0.1, "Hey Life, add milk"),
            { end: 3.25, start: 3.05, text: "now" },
          ]
        )
      )
    ).toEqual({ why: "words_outside_turns" });

    // A word only touching a turn boundary with zero overlap must be rejected.
    expect(
      heyLifeSamplesOf(
        heardOf(
          [turn("0", 0, 3)],
          [
            ...said(0.1, "Hey Life, add milk"),
            { end: 3.3, start: 3, text: "now" },
          ]
        )
      )
    ).toEqual({ why: "words_outside_turns" });

    // A word straddling two turns (even with midpoint inside one turn) is ambiguous and rejected.
    expect(
      heyLifeSamplesOf(
        heardOf(
          [turn("0", 0, 2), turn("1", 2.1, 4.5)],
          [
            ...said(0.1, "Hey Life, add"),
            { end: 2.32, start: 1.9, text: "oat" },
            ...said(2.5, "milk"),
          ]
        )
      )
    ).toEqual({ why: "words_outside_turns" });
  });
});

describe("hey-life-verified: whose voice", () => {
  it("is his only when every turn is his by the owner rule", () => {
    expect(
      heyLifeVerdictOf(1, [embedding(HIS)], voices("him and clara"))
    ).toBeNull();
    expect(
      heyLifeVerdictOf(
        2,
        [embedding(HIS), embedding(CLARA)],
        voices("him and clara")
      )
    ).toBe("not_his");
  });

  it("refuses a stranger-like turn, and passes his short turn at the lone-profile bar", () => {
    // 0.55 to him, 0.83 to the strangers: more like them.
    const near = (h: number, s: number) =>
      HIS.map((x, i) => x * h + (STRANGER[i] ?? 0) * s);
    expect(
      heyLifeVerdictOf(
        1,
        [embedding(near(0.55, 0.83), 3)],
        voices("him", [STRANGER])
      )
    ).toBe("not_his");
    // A 3 s turn at 0.55 to him and 0.5 to Clara, his the only profile: his (the 0.5 bar, no lead needed).
    const short = HIS.map(
      (x, i) => x * 0.55 + (CLARA[i] ?? 0) * 0.5 + (i === 11 ? 0.669 : 0)
    );
    expect(
      heyLifeVerdictOf(1, [embedding(short, 3)], voices("him"))
    ).toBeNull();
    // With Clara's profile too, it leads her by 0.05, under the 0.1 a short turn needs: not his.
    expect(
      heyLifeVerdictOf(1, [embedding(short, 3)], voices("him and clara"))
    ).toBe("not_his");
  });

  it("is not verified with no profile of his for the model, or fewer vectors than turns", () => {
    expect(heyLifeVerdictOf(1, [embedding(HIS)], voices("clara"))).toBe(
      "no_profile"
    );
    expect(
      heyLifeVerdictOf(
        1,
        [{ ...embedding(HIS), modelRevision: "r2" }],
        voices("him")
      )
    ).toBe("no_profile");
    expect(heyLifeVerdictOf(2, [embedding(HIS)], voices("him"))).toBe(
      "no_clean_sample"
    );
    expect(heyLifeVerdictOf(1, [null], voices("him"))).toBe("no_clean_sample");
  });
});

describe("hey-life-verified: heard on this computer", () => {
  const FROM = Date.parse("2026-01-05T10:00:00.000Z");
  const run = async (
    heard: Heard,
    cut: (range: [number, number]) => number[],
    set: (env: ReturnType<typeof testDb>) => void = () => undefined
  ) => {
    const env = testDb();
    setSwitches(env.db, { heyLife: true });
    set(env);
    const speech = fakeSpeechService();
    speech.heard = heard;
    speech.cut = (range) => ({
      durationSeconds: range[1] - range[0],
      embedding: cut(range),
    });
    try {
      const config = testConfig("http://localhost:1", {
        IDENTITY_SECRET: "speech-test-secret",
        IDENTITY_URL: `http://localhost:${speech.server.port}`,
      });
      const answer = await hearVerifiedHeyLife(
        { config, db: env.db },
        pendantOgg(4),
        [FROM, FROM + 4000],
        undefined,
        () => voices("him and clara")
      );
      const events = env.db.$client
        .query<{ data: string }, []>(
          "select fields as data from events where name = 'hey_life.verified'"
        )
        .all();
      return { answer, events, speech };
    } finally {
      await speech.server.stop(true);
    }
  };

  it("gives his words when every turn is his, heard and embedded at interactive priority", async () => {
    const { answer, events, speech } = await run(HIS_ASK, () => HIS);
    expect(answer).toEqual({ text: "Hey Life, add test oat milk" });
    expect(speech.priorities).toEqual(["interactive"]);
    expect(speech.rangePriorities).toEqual(["interactive"]);
    expect(speech.ranges).toEqual([[[0, 4]]]);
    // Logs carry a verdict, counts and times, never words.
    expect(events).toHaveLength(1);
    expect(events[0]?.data).not.toMatch(/oat|milk|Life/i);
  });

  it("never takes a bystander's Hey Life", async () => {
    const { answer, events } = await run(HIS_ASK, () => CLARA);
    expect(answer).toEqual({ why: "not_his" });
    expect(events[0]?.data).not.toMatch(/oat|milk/i);
  });

  it("falls back on a mixed recording, never sending his part alone", async () => {
    const mixed = heardOf(
      [turn("0", 0, 3), turn("1", 3.2, 6)],
      [...said(0, "Hey Life, add test oat"), ...said(3.3, "no make it four")]
    );
    const { answer } = await run(mixed, ([start]) => (start < 3 ? HIS : CLARA));
    expect(answer).toEqual({ why: "not_his" });
  });

  it("strips owner preamble while verifying the whole audio, and rejects a guest preamble", async () => {
    const twoTurns = heardOf(
      [turn("0", 0, 2.2), turn("1", 2.4, 5.5)],
      [...said(0, "see you later"), ...said(2.5, "Hey Life, add test oat milk")]
    );
    const ownerPreamble = await run(twoTurns, () => HIS);
    expect(ownerPreamble.answer).toEqual({
      text: "Hey Life, add test oat milk",
    });
    expect(ownerPreamble.speech.ranges).toEqual([
      [
        [0, 2.2],
        [2.4, 5.5],
      ],
    ]);

    const guestPreamble = await run(twoTurns, ([start]) =>
      start < 2.3 ? CLARA : HIS
    );
    expect(guestPreamble.answer).toEqual({ why: "not_his" });
    expect(guestPreamble.speech.ranges).toEqual([
      [
        [0, 2.2],
        [2.4, 5.5],
      ],
    ]);
  });

  it("asks no voice of the identity service when the transcript already fails", async () => {
    const { answer, speech } = await run(
      heardOf([turn("0", 0, 4)], said(0, "hey live add test oat")),
      () => HIS
    );
    expect(answer).toEqual({ why: "no_wake" });
    expect(speech.ranges).toEqual([]);
  });

  it("checks his dictation to the Mac again before any voice leaves for embedding", async () => {
    let added = false;
    const env = testDb();
    setSwitches(env.db, { heyLife: true });
    const speech = fakeSpeechService();
    speech.heard = HIS_ASK;
    speech.meanwhile = () => {
      // His dictation to the Mac starts while the turns are heard.
      addQuietRange(env.db, {
        endedAt: "2026-01-05T10:00:03.000Z",
        id: "q1",
        source: "com.example.dictation",
        startedAt: "2026-01-05T10:00:02.000Z",
      });
      added = true;
    };
    try {
      const answer = await hearVerifiedHeyLife(
        {
          config: testConfig("http://localhost:1", {
            IDENTITY_SECRET: "speech-test-secret",
            IDENTITY_URL: `http://localhost:${speech.server.port}`,
          }),
          db: env.db,
        },
        pendantOgg(4),
        [FROM, FROM + 4000],
        undefined,
        () => voices("him")
      );
      expect(added).toBe(true);
      expect(answer).toEqual({ why: "held" });
      expect(speech.ranges).toEqual([]);
    } finally {
      await speech.server.stop(true);
    }
  });

  it("with no speech service, nothing is heard and nothing verified", async () => {
    const env = testDb();
    const answer = await hearVerifiedHeyLife(
      {
        config: testConfig("http://localhost:1", {
          IDENTITY_SECRET: undefined,
          IDENTITY_URL: undefined,
        }),
        db: env.db,
      },
      pendantOgg(4),
      [FROM, FROM + 4000],
      undefined,
      () => voices("him")
    );
    expect(answer).toEqual({ why: "no_speech_service" });
  });
});
