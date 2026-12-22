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
  heyLifeCandidatesOf,
  heyLifeOwnerTextOf,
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
/** Words spaced 0.5 s apart from `at`, each 0.3 s long. */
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

const rangesOf = (heard: Heard) => {
  const result = heyLifeCandidatesOf(heard);
  return "why" in result ? result : result.candidates.map((c) => c.range);
};

describe("hey-life-verified: candidate turns and boundary jitter", () => {
  it("takes one clean range per candidate turn holding words", () => {
    expect(rangesOf(HIS_ASK)).toEqual([[0, 4]]);
  });

  for (const [what, words] of [
    ["no wake phrase", said(0, "add test oat milk please now")],
    ["a misheard wake", said(0, "hey live, add test oat milk")],
    ["a bare greeting", said(0, "Hey Life.")],
    ["a bare greeting after preamble", said(0, "see you tomorrow Hey Life.")],
    ["a clipped greeting missing Hey", said(0, "Life, add test oat milk")],
    ["a clipped greeting missing Life", said(0, "Hey, add test oat milk")],
    ["a clipped greeting partial name", said(0, "Hey Li, add test oat milk")],
    ["a greeting only repeated", said(0, "Hey Life. Hey Life.")],
  ] as const) {
    it(`gives no text for ${what}`, () => {
      expect(
        heyLifeCandidatesOf(heardOf([turn("0", 0, 8)], [...words]))
      ).toEqual({
        why: "no_wake",
      });
    });
  }

  it("drops a short unverified interjection turn while keeping a clean wake turn, and rejects split greetings", () => {
    const shortPreamble = heardOf(
      [turn("0", 0, 0.8), turn("1", 1, 4)],
      [...said(0, "wait"), ...said(1, "Hey Life, add test oat milk")]
    );
    expect(rangesOf(shortPreamble)).toEqual([[1, 4]]);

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
    expect(heyLifeCandidatesOf(pausedSplit)).toEqual({ why: "no_wake" });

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
    expect(heyLifeCandidatesOf(crossSpeakerSplit)).toEqual({ why: "no_wake" });
  });

  it("falls back when a post-wake turn is too short to verify, never silently dropping it or attaching it", () => {
    // Same speaker trailing word in a short turn ("tomorrow") must not be silently truncated.
    const shortTrailingOwner = heardOf(
      [turn("0", 0, 3), turn("0", 3.2, 3.8)],
      [...said(0, "Hey Life cancel my meeting"), spokenWord(3.3, "tomorrow")]
    );
    expect(heyLifeCandidatesOf(shortTrailingOwner)).toEqual({
      why: "no_clean_sample",
    });

    // Short trailing turn from another speaker also falls back instead of guessing.
    const words = [...said(0, "Hey Life, send it"), spokenWord(4, "now")];
    const owner = turn("0", 0, 4);
    const guest = turn("1", 4, 4.4);
    for (const turns of [
      [owner, guest],
      [guest, owner],
    ]) {
      expect(heyLifeCandidatesOf(heardOf(turns, words))).toEqual({
        why: "no_clean_sample",
      });
    }
    // Overlapping owner and guest turns leave no clean sample.
    expect(
      heyLifeCandidatesOf(heardOf([turn("0", 0, 4.3), guest], words))
    ).toEqual({ why: "no_clean_sample" });
  });

  it("is not verified when the only turn is under 1.5 s of clean speech", () => {
    const heard = heardOf([turn("0", 0, 1.2)], said(0, "Hey Life, go"));
    expect(heyLifeCandidatesOf(heard)).toEqual({ why: "no_clean_sample" });
  });

  it("is not verified when a trailing word falls far outside all turns, or nothing was said", () => {
    expect(
      heyLifeCandidatesOf(
        heardOf(
          [turn("0", 0, 4)],
          [...said(0, "Hey Life, add milk"), spokenWord(8, "bread")]
        )
      )
    ).toEqual({
      why: "words_outside_turns",
    });
    expect(heyLifeCandidatesOf(heardOf([turn("0", 0, 4)], []))).toEqual({
      why: "no_speech",
    });
  });

  it("absorbs 180 ms Parakeet-vs-Sortformer boundary jitter and expands the ECAPA sample range to verify it", () => {
    // Leading "Hey" ends 180 ms before Sortformer's turn onset (live observed jitter).
    const leadingJitter = heardOf(
      [turn("0", 0.5, 4)],
      [
        { end: 0.32, start: 0.05, text: "Hey" },
        ...said(0.6, "Life, add oat milk"),
      ]
    );
    expect(rangesOf(leadingJitter)).toEqual([[0.05, 4]]);

    // Trailing word starts 180 ms after Sortformer's turn offset.
    const trailingJitter = heardOf(
      [turn("0", 0, 3)],
      [
        ...said(0.1, "Hey Life, add milk"),
        { end: 3.45, start: 3.18, text: "please" },
      ]
    );
    expect(rangesOf(trailingJitter)).toEqual([[0, 3.45]]);

    // Long boundary word strictly overlapping a single turn expands its sample range too.
    const longBoundary = heardOf(
      [turn("0", 0.75, 4)],
      [{ end: 0.9, start: 0, text: "Hey" }, ...said(1, "Life, add oat milk")]
    );
    expect(rangesOf(longBoundary)).toEqual([[0, 4]]);

    // Words beyond BOUNDARY_SLACK (0.35 s) after the wake are still rejected as words_outside_turns.
    expect(
      heyLifeCandidatesOf(
        heardOf(
          [turn("0", 0, 3)],
          [
            ...said(0.1, "Hey Life, add milk"),
            { end: 3.9, start: 3.5, text: "eggs" },
          ]
        )
      )
    ).toEqual({ why: "words_outside_turns" });

    // A word within BOUNDARY_SLACK of TWO competing turns (owner + bystander) is ambiguous and rejected.
    expect(
      heyLifeCandidatesOf(
        heardOf(
          [turn("0", 0, 2), turn("1", 2.4, 4.5)],
          [
            ...said(0.1, "Hey Life, add"),
            { end: 2.25, start: 2.1, text: "oat" },
            ...said(2.5, "milk"),
          ]
        )
      )
    ).toEqual({ why: "words_outside_turns" });

    // A word straddling two turns is ambiguous and rejected.
    expect(
      heyLifeCandidatesOf(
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

describe("hey-life-verified: owner filtering and voice verdict", () => {
  const verdict = (
    heard: Heard,
    embeddings: (ReturnType<typeof embedding> | null)[],
    profiles: ProfilesByModel
  ) => {
    const sampled = heyLifeCandidatesOf(heard);
    if ("why" in sampled) return sampled;
    return heyLifeOwnerTextOf(heard.turns, sampled, embeddings, profiles);
  };

  it("returns his words when his turn passes the owner rule", () => {
    expect(verdict(HIS_ASK, [embedding(HIS)], voices("him and clara"))).toEqual(
      { text: "Hey Life, add test oat milk" }
    );
  });

  it("cuts out a bystander's turn and keeps only his verified words", () => {
    const mixed = heardOf(
      [turn("0", 0, 3), turn("1", 3.2, 6)],
      [...said(0, "Hey Life, add test oat"), ...said(3.3, "no make it four")]
    );
    expect(
      verdict(
        mixed,
        [embedding(HIS, 3), embedding(CLARA, 2.8)],
        voices("him and clara")
      )
    ).toEqual({ text: "Hey Life, add test oat" });
  });

  it("rejects when a bystander says Hey Life and the owner only speaks afterward", () => {
    const bystanderWake = heardOf(
      [turn("0", 0, 2.5), turn("1", 2.7, 5)],
      [...said(0.1, "Hey Life, add"), ...said(2.8, "test oat milk")]
    );
    expect(
      verdict(
        bystanderWake,
        [embedding(CLARA, 2.5), embedding(HIS, 2.3)],
        voices("him and clara")
      )
    ).toEqual({ why: "no_wake" });
  });

  it("falls back when a post-wake turn returns a null embedding instead of silently dropping it", () => {
    const twoOwnerTurns = heardOf(
      [turn("0", 0, 3), turn("0", 3.2, 5.2)],
      [...said(0, "Hey Life cancel my meeting"), spokenWord(3.5, "tomorrow")]
    );
    expect(
      verdict(twoOwnerTurns, [embedding(HIS, 3), null], voices("him and clara"))
    ).toEqual({ why: "no_clean_sample" });
  });

  it("verifies owner-only continuations without a second wake phrase while still rejecting bystanders", () => {
    const cont = heardOf(
      [turn("0", 0, 2.5)],
      said(0, "My voice I meant please")
    );
    const sampled = heyLifeCandidatesOf(cont, { continuation: true });
    expect("why" in sampled).toBe(false);
    if ("why" in sampled) {
      throw new Error("expected continuation candidates");
    }
    expect(
      heyLifeOwnerTextOf(
        cont.turns,
        sampled,
        [embedding(HIS, 2.5)],
        voices("him and clara"),
        { continuation: true }
      )
    ).toEqual({ text: "My voice I meant please" });
    expect(
      heyLifeOwnerTextOf(
        cont.turns,
        sampled,
        [embedding(CLARA, 2.5)],
        voices("him and clara"),
        { continuation: true }
      )
    ).toEqual({ why: "not_his" });
    // A leading unowned or short unsampled word ("Don't") must not silently disappear in continuation mode.
    const leadingShort = heardOf(
      [turn("0", 0, 0.7), turn("0", 0.9, 3.2)],
      [spokenWord(0.1, "Don't"), ...said(1, "send that email")]
    );
    expect(heyLifeCandidatesOf(leadingShort, { continuation: true })).toEqual({
      why: "no_clean_sample",
    });
    const leadingUnowned = heardOf(
      [turn("0", 1.5, 4)],
      [spokenWord(0.1, "Don't"), ...said(1.6, "send that email")]
    );
    expect(heyLifeCandidatesOf(leadingUnowned, { continuation: true })).toEqual(
      { why: "words_outside_turns" }
    );
  });

  it("refuses a stranger-like turn, and passes his short turn at the lone-profile bar", () => {
    // 0.55 to him, 0.83 to the strangers: more like them.
    const near = (h: number, s: number) =>
      HIS.map((x, i) => x * h + (STRANGER[i] ?? 0) * s);
    expect(
      verdict(
        HIS_ASK,
        [embedding(near(0.55, 0.83), 3)],
        voices("him", [STRANGER])
      )
    ).toEqual({ why: "not_his" });
    // A 3 s turn at 0.55 to him and 0.5 to Clara, his the only profile: his (the 0.5 bar, no lead needed).
    const short = HIS.map(
      (x, i) => x * 0.55 + (CLARA[i] ?? 0) * 0.5 + (i === 11 ? 0.669 : 0)
    );
    expect(verdict(HIS_ASK, [embedding(short, 3)], voices("him"))).toEqual({
      text: "Hey Life, add test oat milk",
    });
    // With Clara's profile too, it leads her by 0.05, under the 0.1 a short turn needs: not his.
    expect(
      verdict(HIS_ASK, [embedding(short, 3)], voices("him and clara"))
    ).toEqual({ why: "not_his" });
  });

  it("is not verified with no profile of his for the model, or missing embeddings", () => {
    expect(verdict(HIS_ASK, [embedding(HIS)], voices("clara"))).toEqual({
      why: "no_profile",
    });
    expect(
      verdict(
        HIS_ASK,
        [{ ...embedding(HIS), modelRevision: "r2" }],
        voices("him")
      )
    ).toEqual({ why: "no_profile" });
    const twoTurns = heardOf(
      [turn("0", 0, 2.2), turn("1", 2.4, 5.5)],
      [...said(0, "see you later"), ...said(2.5, "Hey Life, add test oat milk")]
    );
    expect(verdict(twoTurns, [embedding(HIS)], voices("him"))).toEqual({
      why: "no_clean_sample",
    });
    expect(verdict(HIS_ASK, [null], voices("him"))).toEqual({
      why: "no_clean_sample",
    });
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

  it("gives his words when his turn is verified, heard and embedded at interactive priority", async () => {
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

  it("cuts out a friend talking before or after his wake and sends only his verified words", async () => {
    const friendAfter = heardOf(
      [turn("0", 0, 3), turn("1", 3.2, 6)],
      [...said(0, "Hey Life, add test oat"), ...said(3.3, "no make it four")]
    );
    const after = await run(friendAfter, ([start]) =>
      start < 3 ? HIS : CLARA
    );
    expect(after.answer).toEqual({ text: "Hey Life, add test oat" });

    const friendBefore = heardOf(
      [turn("0", 0, 2.2), turn("1", 2.4, 5.5)],
      [...said(0, "see you later"), ...said(2.5, "Hey Life, add test oat milk")]
    );
    const before = await run(friendBefore, ([start]) =>
      start < 2.3 ? CLARA : HIS
    );
    expect(before.answer).toEqual({ text: "Hey Life, add test oat milk" });
    expect(before.speech.ranges).toEqual([
      [
        [0, 2.2],
        [2.4, 5.5],
      ],
    ]);
  });

  it("expands the ECAPA sample range to verify a boundary-jittered word", async () => {
    const jittered = heardOf(
      [turn("0", 0.5, 4)],
      [
        { end: 0.32, start: 0.05, text: "Hey" },
        ...said(0.6, "Life, add test oat milk"),
      ]
    );
    const { answer, speech } = await run(jittered, () => HIS);
    expect(answer).toEqual({ text: "Hey Life, add test oat milk" });
    expect(speech.ranges).toEqual([[[0.05, 4]]]);
  });

  for (const [what, words, text] of [
    [
      "a clipped greeting",
      "ey Life, add test oat milk",
      "ey Life, add test oat milk",
    ],
    [
      "a greeting said again",
      "Hey Life, add milk. Hey Life, add bread",
      "Hey Life, add milk. Hey Life, add bread",
    ],
    [
      "a misheard greeting before the real one",
      "Hey live, sorry, Hey Life, add oat milk",
      "Hey Life, add oat milk",
    ],
  ] as const) {
    it(`sends his request from its first real greeting: ${what}`, async () => {
      const { answer } = await run(
        heardOf([turn("0", 0, 5)], said(0, words)),
        () => HIS
      );
      expect(answer).toEqual({ text });
    });
  }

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
