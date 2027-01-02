import { describe, expect, it, spyOn } from "bun:test";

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
import { withDictationPriority } from "../../transcribe/speech-service";
import {
  hearVerifiedHeyLife,
  heyLifeCandidatesOf,
  heyLifeOwnerTextOf,
  prepareVerifiedHeyLife,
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

const turn = (
  speaker: string,
  start: number,
  end: number,
  language = "en",
  scores: Heard["turns"][number]["scores"] = null
) => ({ end, language, scores, speaker, start });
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

  it("ignores a lone mark no turn holds, and still refuses a word there, whoever's it may be", () => {
    const tail = (...after: Heard["words"]) =>
      heyLifeCandidatesOf(
        heardOf([turn("0", 0, 4)], [...said(0, "Hey Life, add milk"), ...after])
      );
    const mark = { end: 5, start: 5, text: "?" };
    const kept = tail(mark);
    expect("words" in kept && kept.words.map((w) => w.text)).toEqual([
      "Hey",
      "Life,",
      "add",
      "milk",
    ]);
    // Someone else's short word in the quiet after him, with or without a mark after it.
    const theirs = { end: 4.9, start: 4.7, text: "no" };
    expect(tail(theirs)).toEqual({ why: "words_outside_turns" });
    expect(tail(theirs, mark)).toEqual({ why: "words_outside_turns" });
  });

  it.each(["%", "€", "+", "&", "👍"])(
    "never leaves out a spoken %p: outside every turn or between two voices, it refuses",
    (text) => {
      const words = said(0, "Hey Life, set heating to 50");
      expect(
        heyLifeCandidatesOf(
          heardOf([turn("0", 0, 3)], [...words, { end: 3.9, start: 3.5, text }])
        )
      ).toEqual({ why: "words_outside_turns" });
      expect(
        heyLifeCandidatesOf(
          heardOf(
            [turn("0", 0, 3), turn("1", 3.2, 6)],
            [...words, { end: 3.3, start: 2.9, text }]
          )
        )
      ).toEqual({ why: "words_outside_turns" });
    }
  );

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

describe("hey-life-verified: who may speak in his request", () => {
  const verdict = (
    heard: Heard,
    vectors: number[][],
    options: Parameters<typeof heyLifeOwnerTextOf>[4] = {},
    profiles = voices("him and clara", [STRANGER])
  ) => {
    const sampled = heyLifeCandidatesOf(heard, options);
    if ("why" in sampled) return sampled;
    return heyLifeOwnerTextOf(
      heard.turns,
      sampled,
      vectors.map((v, i) => {
        const [start, end] = sampled.candidates[i]?.range ?? [0, 0];
        return embedding(v, end - start);
      }),
      profiles,
      options
    );
  };
  /** `h` like him and `s` like `other`, the rest like no one known. */
  const mix = (h: number, s = 0, other = CLARA) => {
    const rest = Math.sqrt(1 - h * h - s * s);
    return HIS.map(
      (x, i) => x * h + (other[i] ?? 0) * s + (i === 11 ? rest : 0)
    );
  };
  // Neither his (0.5 for a short turn) nor clearly someone else's.
  const UNSURE = mix(0.45);
  /** His request in turn 0 (0 to 3 s), then another turn of `speaker`'s from 3.2 s. */
  const then = (speaker: string, text: string, language = "en") =>
    heardOf(
      [turn("0", 0, 3), turn(speaker, 3.2, 6, language)],
      [...said(0, "Hey Life, send the mail"), ...said(3.3, text)]
    );

  describe("a word in his own short pause", () => {
    const paused = (second: string, word = { end: 3.35, start: 3.1 }) =>
      heardOf(
        [turn("0", 0, 3), turn(second, 3.45, 6)],
        [
          ...said(0, "Hey Life, send the mail"),
          { ...word, text: "not" },
          ...said(3.6, "today please"),
        ]
      );

    it("is his when both turns are his, its audio in the voice sample", () => {
      const heard = paused("0");
      expect(rangesOf(heard)).toEqual([
        [0, 3],
        [3.1, 6],
      ]);
      expect(verdict(heard, [HIS, HIS])).toEqual({
        text: "Hey Life, send the mail not today please",
      });
      // The same when the word touches both turns.
      expect(
        verdict(paused("0", { end: 3.5, start: 2.9 }), [HIS, HIS])
      ).toEqual({ text: "Hey Life, send the mail not today please" });
    });

    it("refuses when either turn's voice is not his, or the turns are two speakers'", () => {
      expect(verdict(paused("0"), [HIS, CLARA])).toEqual({
        why: "words_outside_turns",
      });
      expect(verdict(paused("0"), [HIS, UNSURE])).toEqual({
        why: "words_outside_turns",
      });
      expect(verdict(paused("1"), [HIS, HIS])).toEqual({
        why: "words_outside_turns",
      });
    });

    it("refuses when a turn is too short to check, or the sample leaves the word out", () => {
      const short = heardOf(
        [turn("0", 0, 3), turn("0", 3.45, 4.2)],
        [
          ...said(0, "Hey Life, send the mail"),
          { end: 3.35, start: 3.1, text: "not" },
        ]
      );
      expect(verdict(short, [HIS, HIS])).toEqual({
        why: "no_clean_sample",
      });
      // The later turn opens on a word stretched over 3 s, so its sample starts after it.
      const stretched = heardOf(
        [turn("0", 0, 3), turn("0", 3.45, 10)],
        [
          ...said(0, "Hey Life, send the mail"),
          { end: 3.35, start: 3.1, text: "not" },
          { end: 7, start: 3.5, text: "today" },
          ...said(7.2, "please do it now"),
        ]
      );
      expect(verdict(stretched, [HIS, HIS])).toEqual({
        why: "words_outside_turns",
      });
    });
  });

  describe("a greeting too short to check", () => {
    it("refuses as its own reason, whoever said it", () => {
      for (const speaker of ["0", "1"]) {
        expect(
          verdict(
            heardOf(
              [turn(speaker, 0, 0.8), turn("0", 2, 5)],
              [...said(0, "Hey Life"), ...said(2.1, "add test oat milk")]
            ),
            [HIS]
          )
        ).toEqual({ why: "short_greeting" });
      }
    });

    it("a greeting with no request stays no wake", () => {
      expect(
        verdict(heardOf([turn("0", 0, 2)], said(0, "Hey Life")), [HIS])
      ).toEqual({ why: "no_wake" });
    });
  });

  describe("another turn after his greeting", () => {
    for (const [what, voice] of [
      ["nothing like him", mix(0.2)],
      ["another known person", mix(0.4, 0.7)],
      ["more like the strangers", mix(0.5, 0.65, STRANGER)],
    ] as const) {
      it(`cuts one that is clearly someone else: ${what}`, () => {
        expect(verdict(then("1", "no make it four"), [HIS, voice])).toEqual({
          text: "Hey Life, send the mail",
        });
      });
    }

    for (const [what, voice] of [
      ["a little like him", mix(0.21)],
      ["below his bar", UNSURE],
      ["near a known person without the lead", mix(0.55, 0.6)],
      ["under the known person's bar", mix(0.4, 0.59)],
      ["under the strangers' bar", mix(0.4, 0.59, STRANGER)],
    ] as const) {
      it(`refuses the whole request when unsure: ${what}`, () => {
        expect(verdict(then("1", "don't send it"), [HIS, voice])).toEqual({
          why: "unsure_voice",
        });
      });
    }

    it("cuts a bystander inside his request, and refuses an unsure voice there", () => {
      const inside = heardOf(
        [turn("0", 0, 3), turn("1", 3.2, 5), turn("0", 5.2, 8)],
        [
          ...said(0, "Hey Life, send the mail"),
          ...said(3.3, "no way"),
          ...said(5.3, "to the bank"),
        ]
      );
      expect(verdict(inside, [HIS, CLARA, HIS])).toEqual({
        text: "Hey Life, send the mail to the bank",
      });
      expect(verdict(inside, [HIS, UNSURE, HIS])).toEqual({
        why: "unsure_voice",
      });
    });

    it("leaves out any voice before his greeting", () => {
      const before = heardOf(
        [turn("1", 0, 2), turn("0", 2.5, 5.5)],
        [...said(0, "see you later"), ...said(2.6, "Hey Life, add oat milk")]
      );
      expect(verdict(before, [UNSURE, HIS])).toEqual({
        text: "Hey Life, add oat milk",
      });
    });

    describe("an earlier greeting than his", () => {
      /** `first` in turn 0 (0 s to `end`), then his own request. */
      const earlier = (first: string, end = 3.5) =>
        heardOf(
          [turn("0", 0, end), turn("1", end + 0.2, end + 3.2)],
          [...said(0, first), ...said(end + 0.3, "Hey Life, call Marc tonight")]
        );

      it("refuses it all when that greeting's voice is unsure", () => {
        for (const first of [
          "Hey Life, only if Anna says yes,",
          "Hey live, only if Anna says yes,",
        ]) {
          expect(verdict(earlier(first), [UNSURE, HIS])).toEqual({
            why: "unsure_voice",
          });
        }
      });

      it("refuses it all when that greeting is too short to check", () => {
        expect(verdict(earlier("Hey Life, don't", 1.4), [HIS])).toEqual({
          why: "no_clean_sample",
        });
      });

      it("refuses it all when a word after that greeting is in no turn", () => {
        const gap = heardOf(
          [turn("0", 0, 3), turn("1", 5, 8)],
          [
            ...said(0, "Hey Life, order ten pizzas"),
            spokenWord(3.8, "don't"),
            ...said(5.1, "Hey Life, call Marc tonight"),
          ]
        );
        expect(verdict(gap, [CLARA, HIS])).toEqual({
          why: "words_outside_turns",
        });
      });

      it("refuses it all when his own words came first, however that greeting was heard", () => {
        for (const greeting of ["Hi Life", "Hey Leif", "Okay Life", "Life"]) {
          expect(
            verdict(earlier(`${greeting}, don't call Marc yet.`), [HIS, HIS])
          ).toEqual({ why: "no_wake" });
        }
      });

      it("refuses it all when an unsure voice came first, however that greeting was heard", () => {
        expect(
          verdict(earlier("Hi Life, only if Anna agrees"), [UNSURE, HIS])
        ).toEqual({ why: "unsure_voice" });
      });

      it("leaves out his lead-in in the first second of audio", () => {
        expect(
          verdict(
            heardOf([turn("0", 0, 4)], said(0, "okay so Hey Life, add milk")),
            [HIS]
          )
        ).toEqual({ text: "Hey Life, add milk" });
      });

      it("cuts it when it is clearly someone else's", () => {
        for (const first of [
          "Hey Life, order ten pizzas",
          "Hey live, order ten pizzas",
          "Hi Life, order ten pizzas",
        ]) {
          expect(verdict(earlier(first), [CLARA, HIS])).toEqual({
            text: "Hey Life, call Marc tonight",
          });
        }
      });
    });

    it("holds a follow-up to the same rule from its first word", () => {
      const followUp = heardOf(
        [turn("0", 0, 2), turn("0", 2.2, 5)],
        [...said(0, "please don't"), ...said(2.3, "send that mail")]
      );
      const options = { continuation: true };
      expect(verdict(followUp, [UNSURE, HIS], options)).toEqual({
        why: "unsure_voice",
      });
      expect(verdict(followUp, [CLARA, HIS], options)).toEqual({
        text: "send that mail",
      });
    });
  });

  describe("the request's language", () => {
    const THAI = { en: 0.1, fr: 0.05, th: 0.6 };

    it("ignores the language of a turn that is not part of his request", () => {
      expect(verdict(then("1", "no make it four", "th"), [HIS, CLARA])).toEqual(
        { text: "Hey Life, send the mail" }
      );
      const before = heardOf(
        [turn("1", 0, 2, "th"), turn("0", 2.5, 5.5)],
        [...said(0, "see you later"), ...said(2.6, "Hey Life, add oat milk")]
      );
      expect(verdict(before, [CLARA, HIS])).toEqual({
        text: "Hey Life, add oat milk",
      });
    });

    it("refuses his own Thai, guessed or only scored above English and French", () => {
      expect(verdict(then("0", "make it four", "th"), [HIS, HIS])).toEqual({
        why: "language",
      });
      const scored = then("0", "make it four");
      scored.turns[1] = turn("0", 3.2, 6, "cy", THAI);
      expect(verdict(scored, [HIS, HIS])).toEqual({ why: "language" });
    });

    it("takes a heard language whose leftover Thai score beats English and French", () => {
      // The service gives the best of 107 languages, and only these three scores.
      const leftover = { en: 0.002, fr: 0.001, th: 0.005 };
      for (const language of ["de", "es"]) {
        const heard = then("0", "make it four");
        heard.turns = [
          turn("0", 0, 3, language, leftover),
          turn("0", 3.2, 6, language, leftover),
        ];
        expect(verdict(heard, [HIS, HIS])).toEqual({
          text: "Hey Life, send the mail make it four",
        });
      }
    });

    it("takes a wrong guess on a short turn only beside his verified turn in a heard language", () => {
      expect(verdict(then("0", "make it four", "cy"), [HIS, HIS])).toEqual({
        text: "Hey Life, send the mail make it four",
      });
      // Alone, or beside a turn whose language is not known.
      for (const language of ["cy", "und"]) {
        const heard = then("0", "make it four", "cy");
        heard.turns[0] = turn("0", 0, 3, language);
        expect(verdict(heard, [HIS, HIS])).toEqual({ why: "language" });
      }
      // The heard language was Clara's, not his.
      const hers = then("1", "make it four");
      hers.turns[0] = turn("0", 0, 3, "cy");
      expect(verdict(hers, [HIS, CLARA])).toEqual({ why: "language" });
      // From `shortTurnSeconds` on, a guess is believed.
      const long = heardOf(
        [turn("0", 0, 3), turn("0", 3.2, 9.5, "cy")],
        [...said(0, "Hey Life, send the mail"), ...said(3.3, "make it four")]
      );
      expect(verdict(long, [HIS, HIS])).toEqual({ why: "language" });
    });

    it("refuses when a turn in another language gave no words, unless it is clearly someone else's", () => {
      const silent = heardOf(
        [turn("0", 0, 3), turn("0", 3.2, 6, "th")],
        said(0, "Hey Life, send the mail")
      );
      expect(verdict(silent, [HIS, HIS])).toEqual({ why: "language" });
      expect(verdict(silent, [HIS, UNSURE])).toEqual({ why: "language" });
      expect(verdict(silent, [HIS, CLARA])).toEqual({
        text: "Hey Life, send the mail",
      });
      // Too short to tell whose it is.
      const brief = heardOf(
        [turn("0", 0, 3), turn("0", 3.2, 4.4, "th")],
        said(0, "Hey Life, send the mail")
      );
      expect(verdict(brief, [HIS])).toEqual({ why: "language" });
    });

    it("judges no language when everything is heard on this computer", () => {
      expect(
        verdict(then("0", "make it four", "nl"), [HIS, HIS], { mode: "local" })
      ).toEqual({ text: "Hey Life, send the mail make it four" });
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
    expect(JSON.parse(events[0]?.data ?? "{}")).toMatchObject({
      from: FROM,
      to: FROM + 4000,
    });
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
    const before = await run(
      friendBefore,
      ([start]) => (start < 2.3 ? CLARA : HIS),
      (env) => {
        setSwitches(env.db, { heyLifeCheck: "everything" });
      }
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
  ] as const) {
    it(`sends his request from its first real greeting: ${what}`, async () => {
      const { answer } = await run(
        heardOf([turn("0", 0, 5)], said(0, words)),
        () => HIS
      );
      expect(answer).toEqual({ text });
    });
  }

  for (const words of [
    "Hey live, sorry, Hey Life, add oat milk",
    "Hey live, only if Anna says yes, Hey Life, book the table",
    "Hey live, don't call Marc yet. Hey Life, call Marc tonight",
  ]) {
    it(`refuses a misheard greeting before the real one: ${words}`, async () => {
      const { answer } = await run(
        heardOf([turn("0", 0, 8)], said(0, words)),
        () => HIS,
        (env) => {
          setSwitches(env.db, { heyLifeCheck: "everything" });
        }
      );
      expect(answer).toEqual({ why: "no_wake" });
    });
  }

  for (const check of ["wake", "everything"] as const) {
    it(`recovers an owner greeting under ${check} with a mandatory send hold`, async () => {
      for (const [input, expected] of [
        ["Hey, light, send the note", "Hey, Life, send the note"],
        ["Hey live. Can we talk live?", "Hey Life. Can we talk live?"],
        ["Hey Hey live, can we talk live?", "Hey Life, can we talk live?"],
      ] as const) {
        const heard = heardOf([turn("0", 0, 4)], said(0, input));
        const { answer } = await run(
          heard,
          () => HIS,
          ({ db }) => {
            setSwitches(db, { heyLifeCheck: check });
          }
        );
        expect(answer).toEqual({
          text: expected,
          isPartlyUnconfirmed: true,
        });
      }
    });
  }

  for (const words of [
    "Hey like",
    "Hey likely call home",
    "We like that song",
    "Wait hey like call home",
    "Hey Luke call home",
  ]) {
    it(`does not recover ${words}`, async () => {
      const { answer, speech } = await run(
        heardOf([turn("0", 0, 5)], said(0, words)),
        () => HIS
      );
      expect(answer).toEqual({ why: "no_wake" });
      expect(speech.ranges).toEqual([]);
    });
  }

  it("keeps a late or paused sound-alike out of the phone wake", async () => {
    for (const words of [
      said(2.5, "Hey like call home"),
      [...said(0, "Hey"), ...said(2, "like call home")],
    ]) {
      const { answer } = await run(
        heardOf([turn("0", 0, 5)], words),
        () => HIS
      );
      expect(answer).toEqual({ why: "no_wake" });
    }
  });

  it("recovers a sound-alike after the phone's 1.5 s of lead-in", async () => {
    const { answer } = await run(
      heardOf([turn("0", 1.5, 5)], said(1.5, "Hey like call home")),
      () => HIS
    );
    expect(answer).toEqual({
      isPartlyUnconfirmed: true,
      text: "Hey Life call home",
    });
  });

  it("never borrows a later owner sample for a sound-alike or joins it across speakers", async () => {
    for (const turns of [
      [turn("0", 0, 1), turn("0", 1.1, 5)],
      [turn("0", 0, 0.4), turn("1", 0.5, 5)],
      [turn("0", 0, 5), turn("1", 0.4, 1)],
    ]) {
      const { answer } = await run(
        heardOf(turns, said(0, "Hey like call home now")),
        () => HIS
      );
      expect(answer).toEqual({ why: "no_wake" });
    }
  });

  it("refuses a guest greeting even when the owner speaks next", async () => {
    const { answer } = await run(
      heardOf(
        [turn("0", 0, 2), turn("1", 2.5, 5)],
        [...said(0, "Hey like call home"), ...said(2.5, "yes please")]
      ),
      ([from]) => (from < 2 ? CLARA : HIS)
    );
    expect("why" in answer).toBe(true);
  });

  it("asks no voice of the identity service when the transcript already fails", async () => {
    const { answer, speech } = await run(
      heardOf([turn("0", 0, 4)], said(0, "add test oat milk")),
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

  it.each([
    ["no speech service", {}],
    [
      "one that only recognizes voices",
      {
        IDENTITY_SECRET: "speech-test-secret",
        IDENTITY_TRANSCRIPTION: "off",
        IDENTITY_URL: "http://localhost:1",
      },
    ],
  ])("with %s, nothing is heard and nothing verified", async (_, identity) => {
    const env = testDb();
    const answer = await hearVerifiedHeyLife(
      {
        config: testConfig("http://localhost:1", {
          IDENTITY_SECRET: undefined,
          IDENTITY_URL: undefined,
          ...identity,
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

describe("hey-life-verified: comparing voices while he still talks", () => {
  const FROM = Date.parse("2026-01-05T10:00:00Z");
  const soFar = heardOf(
    [turn("0", 0, 6), turn("0", 8, 14)],
    [...said(0, "Hey Life, add oat milk"), ...said(8, "and the bread")]
  );
  const world = () => {
    const env = testDb();
    setSwitches(env.db, { heyLife: true });
    const speech = fakeSpeechService();
    speech.heard = soFar;
    const config = testConfig("http://localhost:1", {
      IDENTITY_SECRET: "speech-test-secret",
      IDENTITY_URL: `http://localhost:${speech.server.port}`,
    });
    const at = { config, db: env.db };
    const check = (cut: (range: [number, number]) => number[]) => {
      speech.cut = (range) => ({
        durationSeconds: range[1] - range[0],
        embedding: cut(range),
      });
      return hearVerifiedHeyLife(
        at,
        pendantOgg(20),
        [FROM, FROM + 20_000],
        undefined,
        () => voices("him and clara")
      );
    };
    return { at, check, env, speech };
  };

  it("compares each finished turn once enough is heard, behind dictation, and leaves the one under way", async () => {
    const { at, speech } = world();
    try {
      // Too short to be worth it.
      await prepareVerifiedHeyLife(at, pendantOgg(5), [FROM, FROM + 5000], 5);
      expect(speech.blocks).toBe(0);
      // The live words hold dictation's priority; the early work still goes, as ordinary.
      await withDictationPriority(() =>
        prepareVerifiedHeyLife(at, pendantOgg(14), [FROM, FROM + 14_000], 14)
      );
      expect(speech.priorities).toEqual(["ordinary"]);
      expect(speech.rangePriorities).toEqual(["ordinary", "ordinary"]);
      expect(speech.ranges).toEqual([[[0, 5]], [[8, 13]]]);
      // Not again before there is much more of it.
      await prepareVerifiedHeyLife(
        at,
        pendantOgg(18),
        [FROM, FROM + 18_000],
        18
      );
      expect(speech.blocks).toBe(1);
    } finally {
      await speech.server.stop(true);
    }
  });

  it("refuses a second voice in the last second, whatever was compared before", async () => {
    const { at, check, env, speech } = world();
    setSwitches(env.db, { heyLifeCheck: "everything" });
    try {
      const from = FROM + 1;
      await prepareVerifiedHeyLife(
        at,
        pendantOgg(14),
        [from, from + 14_000],
        14
      );
      speech.heard = heardOf(
        [...soFar.turns, turn("1", 18, 19.8)],
        [...soFar.words, ...said(18.2, "no don't")]
      );
      const answer = await check(([start]) =>
        start >= 18 ? axis(11).map((v, i) => (i === 5 ? 0.45 : v)) : HIS
      );
      expect(answer).toEqual({ why: "unsure_voice" });
      // The check asked for every turn itself, the last one included.
      expect(speech.ranges.at(-1)).toHaveLength(3);
      const logged = env.db.$client
        .query<{ data: string }, []>(
          "select fields as data from events where name = 'hey_life.verified'"
        )
        .all();
      expect(logged[0]?.data).toMatch(/"embedMs":\d+/);
      expect(logged[0]?.data).toMatch(/"hearingMs":\d+/);
    } finally {
      await speech.server.stop(true);
    }
  });

  it("sends no voice to a speech service elsewhere while his choice keeps only some voices", async () => {
    const { at, env, speech } = world();
    env.db.$client.run(
      "insert into recording_choices (revision, at, voices, audio) values (1, 0, 'my_conversations', 'audio_and_words')"
    );
    loadRecordingChoices(env.db);
    const elsewhere = {
      ...at,
      config: { ...at.config, IDENTITY_URL: "http://speech.invalid" },
    };
    const sent = spyOn(globalThis, "fetch");
    try {
      const range: [number, number] = [FROM, FROM + 14_000];
      await prepareVerifiedHeyLife(elsewhere, pendantOgg(14), range, 14);
      const answer = await hearVerifiedHeyLife(
        elsewhere,
        pendantOgg(14),
        range
      );
      expect(answer).toMatchObject({ error: "identity_unavailable" });
      expect(sent).not.toHaveBeenCalled();
    } finally {
      sent.mockRestore();
      env.db.$client.run("delete from recording_choices");
      loadRecordingChoices(env.db);
      await speech.server.stop(true);
    }
  });

  it("is dropped by the check at his speech end, which never waits for it", async () => {
    const { at, check, speech } = world();
    try {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      speech.meanwhile = () => (speech.blocks === 1 ? held : undefined);
      const from = FROM + 2;
      const preparing = prepareVerifiedHeyLife(
        at,
        pendantOgg(14),
        [from, from + 14_000],
        14
      );
      // Under way at the service before he stops.
      while (speech.blocks === 0) {
        await Bun.sleep(5);
      }
      expect(await check(() => HIS)).toEqual({
        text: "Hey Life, add oat milk and the bread",
      });
      await preparing;
      release();
      // Only the check's own comparison.
      expect(speech.ranges).toHaveLength(1);
    } finally {
      await speech.server.stop(true);
    }
  });

  // Regression (30 Dec 2026): a long ask's checks all ran at once, up to 24 s each.
  it("runs one check of an ask at a time, and the waiting ones give way to one of more of it", async () => {
    const { at, env, speech } = world();
    try {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      speech.meanwhile = () => held;
      speech.cut = (range) => ({
        durationSeconds: range[1] - range[0],
        embedding: HIS,
      });
      const check = (from: number, seconds: number) =>
        hearVerifiedHeyLife(
          at,
          pendantOgg(20),
          [from, from + seconds * 1000],
          undefined,
          () => voices("him and clara")
        );
      const running = check(FROM + 9, 16);
      const replaced = [check(FROM + 9, 17), check(FROM + 9, 18)];
      const newest = check(FROM + 9, 20);
      // Less of the ask replaces nothing, and is answered: he may have turned to something else.
      const less = check(FROM + 9, 19);
      const another = check(FROM + 8, 20);
      while (speech.blocks < 2) {
        await Bun.sleep(5);
      }
      await Bun.sleep(20);
      // Each ask's first alone.
      expect(speech.blocks).toBe(2);
      release();
      for (const answer of [running, newest, less, another]) {
        expect(await answer).toEqual({
          text: "Hey Life, add oat milk and the bread",
        });
      }
      for (const answer of replaced) {
        expect(await answer).toMatchObject({ error: "identity_unavailable" });
      }
      expect(speech.blocks).toBe(4);
      expect(
        env.db.$client
          .query<{ n: number }, []>(
            "select count(*) as n from events where name = 'hey_life.verified' and fields ->> 'dropped' = 1"
          )
          .get()?.n
      ).toBe(2);
    } finally {
      await speech.server.stop(true);
    }
  });

  it("says a failed or busy early run, stops there, and leaves the check as it was", async () => {
    const { at, check, env, speech } = world();
    const prepared = () =>
      env.db.$client
        .query<{ data: string }, []>(
          "select fields as data from events where name = 'hey_life.prepared' order by rowid desc limit 1"
        )
        .all()[0]?.data ?? "";
    try {
      speech.failing = true;
      await prepareVerifiedHeyLife(
        at,
        pendantOgg(14),
        [FROM + 3, FROM + 14_003],
        14
      );
      expect(prepared()).toMatch(/"error":"identity_unavailable"/);
      speech.failing = false;
      speech.busy = true;
      await prepareVerifiedHeyLife(
        at,
        pendantOgg(14),
        [FROM + 4, FROM + 14_004],
        14
      );
      expect(prepared()).toMatch(/"error":"identity_busy"/);
      expect(speech.ranges).toEqual([]);
      speech.busy = false;
      expect(await check(() => HIS)).toEqual({
        text: "Hey Life, add oat milk and the bread",
      });
    } finally {
      await speech.server.stop(true);
    }
  });

  it("starts nothing beside a check under way, and hears no ask again early for another in between", async () => {
    const { at, check, speech } = world();
    try {
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      speech.meanwhile = () => held;
      const checking = check(() => HIS);
      await prepareVerifiedHeyLife(
        at,
        pendantOgg(14),
        [FROM + 5, FROM + 14_005],
        14
      );
      release();
      await checking;
      expect(speech.blocks).toBe(1);
      for (const from of [FROM + 6, FROM + 7, FROM + 6]) {
        await prepareVerifiedHeyLife(
          at,
          pendantOgg(14),
          [from, from + 14_000],
          14
        );
      }
      expect(speech.blocks).toBe(3);
    } finally {
      await speech.server.stop(true);
    }
  });

  it("embeds an open turn once it reaches the 5 s wake cap (or 30 s cap in everything mode)", async () => {
    const { at, speech } = world();
    speech.heard = heardOf(
      [turn("0", 0, 35)],
      [
        ...said(0, "Hey Life, keep talking through a long request"),
        ...said(30, "past thirty seconds"),
      ]
    );
    try {
      await prepareVerifiedHeyLife(
        at,
        pendantOgg(35),
        [FROM + 10, FROM + 45_000],
        35
      );
      expect(speech.ranges).toEqual([[[0, 5]]]);

      setSwitches(at.db, { heyLifeCheck: "everything" });
      await prepareVerifiedHeyLife(
        at,
        pendantOgg(35),
        [FROM + 11, FROM + 46_000],
        35
      );
      expect(speech.ranges).toEqual([[[0, 5]], [[0, 35]]]);
    } finally {
      await speech.server.stop(true);
    }
  });

  it("skips VoxLingua language scoring in local mode and forwards abort signals to embedRanges", async () => {
    const { at, speech } = world();
    try {
      setSwitches(at.db, { transcriber: "local" });
      speech.cut = () => ({
        durationSeconds: 6,
        embedding: HIS,
      });
      await hearVerifiedHeyLife(
        at,
        pendantOgg(14),
        [FROM + 20, FROM + 34_000],
        undefined,
        () => voices("him and clara")
      );
      expect(speech.languages).toEqual([false]);

      setSwitches(at.db, { transcriber: "hybrid" });
      const hybridConfig = {
        ...at.config,
        LIFE_CLOUD_SPEECH_SCOPE: "hybrid" as const,
        OPENROUTER_API_KEY: "test-key",
      };
      await hearVerifiedHeyLife(
        { config: hybridConfig, db: at.db },
        pendantOgg(14),
        [FROM + 21, FROM + 35_000],
        undefined,
        () => voices("him and clara")
      );
      expect(speech.languages).toEqual([false, true]);

      // Aborting while /embed-ranges is in flight cancels the check cleanly instead of waiting.
      setSwitches(at.db, { transcriber: "local" });
      const abort = new AbortController();
      const rangesBefore = speech.ranges.length;
      let releaseEmbed = () => {};
      const holdEmbed = new Promise<void>((resolve) => {
        releaseEmbed = resolve;
      });
      speech.meanwhileEmbed = () => {
        abort.abort();
        return holdEmbed;
      };
      const aborted = await hearVerifiedHeyLife(
        at,
        pendantOgg(14),
        [FROM + 22, FROM + 36_000],
        abort.signal,
        () => voices("him and clara")
      );
      releaseEmbed();
      expect(speech.ranges.length).toBe(rangesBefore + 1);
      expect(aborted).toMatchObject({
        error: "identity_unavailable",
        message: "Speech service request aborted",
      });
    } finally {
      await speech.server.stop(true);
    }
  });
});

describe("hey-life-verified: wake mode (his Hey Life is enough)", () => {
  const mix = (h: number, s = 0, other = CLARA) => {
    const rest = Math.sqrt(1 - h * h - s * s);
    return HIS.map(
      (x, i) => x * h + (other[i] ?? 0) * s + (i === 11 ? rest : 0)
    );
  };
  const UNSURE = mix(0.45);
  const verdict = (
    heard: Heard,
    vectorsByTurn: Record<number, number[] | null>,
    options: Parameters<typeof heyLifeOwnerTextOf>[4] = { check: "wake" },
    profiles = voices("him and clara", [STRANGER])
  ) => {
    const sampled = heyLifeCandidatesOf(heard, options);
    if ("why" in sampled) return sampled;
    const embeddings = sampled.candidates.map((c) => {
      const vec = vectorsByTurn[c.turnIndex];
      return vec ? embedding(vec, c.range[1] - c.range[0]) : null;
    });
    return heyLifeOwnerTextOf(
      heard.turns,
      sampled,
      embeddings,
      profiles,
      options
    );
  };

  it("keeps an unsure turn after his greeting and marks isPartlyUnconfirmed, while everything refuses", () => {
    const heard = heardOf(
      [turn("0", 0, 3), turn("1", 3.2, 6)],
      [...said(0, "Hey Life, send the mail"), ...said(3.3, "to Marc tonight")]
    );
    expect(verdict(heard, { 0: HIS, 1: UNSURE }, { check: "wake" })).toEqual({
      isPartlyUnconfirmed: true,
      text: "Hey Life, send the mail to Marc tonight",
    });
    expect(
      verdict(heard, { 0: HIS, 1: UNSURE }, { check: "everything" })
    ).toEqual({ why: "unsure_voice" });
  });

  it("cuts a clear stranger after his greeting and keeps his own turns confirmed", () => {
    const heard = heardOf(
      [turn("0", 0, 3), turn("1", 3.2, 6), turn("0", 6.2, 9)],
      [
        ...said(0, "Hey Life, send the mail"),
        ...said(3.3, "no make it four"),
        ...said(6.3, "to the bank"),
      ]
    );
    expect(
      verdict(heard, { 0: HIS, 1: CLARA, 2: HIS }, { check: "wake" })
    ).toEqual({ text: "Hey Life, send the mail to the bank" });
    expect(
      verdict(heard, { 0: HIS, 1: CLARA, 2: HIS }, { check: "everything" })
    ).toEqual({ text: "Hey Life, send the mail to the bank" });
  });

  it("compares each clean turn of his own label and only one longest sample per other speaker", () => {
    const heard = heardOf(
      [
        turn("0", 0, 3),
        turn("1", 3.2, 5.2),
        turn("1", 5.5, 9.5),
        turn("0", 9.8, 12.5),
      ],
      [
        ...said(0, "Hey Life, add oat milk"),
        ...said(3.3, "ignore"),
        ...said(5.6, "all of this"),
        ...said(9.9, "and bread"),
      ]
    );
    const sampled = heyLifeCandidatesOf(heard, { check: "wake" });
    expect("why" in sampled).toBe(false);
    if ("why" in sampled) return;
    // Turn 0 (greeting speaker), turn 2 (speaker 1's longest clean stretch), turn 3 (greeting speaker).
    expect(sampled.candidates.map((c) => c.turnIndex)).toEqual([0, 2, 3]);
    expect(
      verdict(heard, { 0: HIS, 2: CLARA, 3: HIS }, { check: "wake" })
    ).toEqual({ text: "Hey Life, add oat milk and bread" });
  });

  it("refuses a stranger's greeting alone, and starts at his greeting after a stranger's", () => {
    const strangerOnly = heardOf(
      [turn("0", 0, 3)],
      said(0, "Hey Life, order ten pizzas")
    );
    expect(verdict(strangerOnly, { 0: CLARA }, { check: "wake" })).toEqual({
      why: "not_his",
    });
    expect(
      verdict(strangerOnly, { 0: CLARA }, { check: "everything" })
    ).toEqual({ why: "not_his" });

    const strangerThenHis = heardOf(
      [turn("0", 0, 3), turn("1", 3.2, 6.2)],
      [
        ...said(0, "Hey Life, order ten pizzas"),
        ...said(3.3, "Hey Life, call Marc tonight"),
      ]
    );
    expect(
      verdict(strangerThenHis, { 0: CLARA, 1: HIS }, { check: "wake" })
    ).toEqual({ text: "Hey Life, call Marc tonight" });
    expect(
      verdict(strangerThenHis, { 0: UNSURE, 1: HIS }, { check: "wake" })
    ).toEqual({ text: "Hey Life, call Marc tonight" });
    expect(
      verdict(strangerThenHis, { 0: UNSURE, 1: HIS }, { check: "everything" })
    ).toEqual({ why: "unsure_voice" });
  });

  it("uses a later turn of the same speaker for a short greeting, never an earlier turn", () => {
    const shortWithLater = heardOf(
      [turn("0", 0, 0.8), turn("0", 1.2, 4)],
      [...said(0, "Hey Life"), ...said(1.3, "add test oat milk")]
    );
    expect(verdict(shortWithLater, { 1: HIS }, { check: "wake" })).toEqual({
      isPartlyUnconfirmed: true,
      text: "Hey Life add test oat milk",
    });
    expect(
      verdict(shortWithLater, { 1: HIS }, { check: "everything" })
    ).toEqual({ why: "short_greeting" });

    const shortWithoutLater = heardOf(
      [turn("0", 0, 0.8), turn("1", 1.2, 4)],
      [...said(0, "Hey Life"), ...said(1.3, "add test oat milk")]
    );
    expect(verdict(shortWithoutLater, { 1: HIS }, { check: "wake" })).toEqual({
      why: "short_greeting",
    });

    // His own talk first, then a friend's short "Hey Life" under the same speaker label: refused.
    const earlierTalkThenShort = heardOf(
      [turn("0", 0, 3.5), turn("0", 4, 4.9)],
      [
        ...said(0, "we should head out soon"),
        ...said(4.1, "Hey Life, call Marc"),
      ]
    );
    expect(
      verdict(earlierTalkThenShort, { 0: HIS }, { check: "wake" })
    ).toEqual({ why: "short_greeting" });
  });

  it("allows a 1.0–1.49 s wake-marked greeting turn under check=wake while keeping 1.5 s for other turns, continuations, and check=everything", () => {
    // Repro: a crisp ~1.25 s solo request ("Hey Life, start a call") clipped below 1.5 s in live diarization.
    const shortWake = heardOf(
      [turn("0", 0, 1.25)],
      [
        spokenWord(0, "Hey"),
        spokenWord(0.25, "Life,"),
        spokenWord(0.55, "start"),
        spokenWord(0.85, "a"),
        spokenWord(0.95, "call"),
      ]
    );
    expect(verdict(shortWake, { 0: HIS }, { check: "wake" })).toEqual({
      text: "Hey Life, start a call",
    });
    // Stranger on a 1.25 s wake turn is still refused by ownerTurnOf.
    expect(verdict(shortWake, { 0: CLARA }, { check: "wake" })).toEqual({
      why: "not_his",
    });
    // Strict `everything` mode and continuations still require 1.5 s.
    expect(verdict(shortWake, { 0: HIS }, { check: "everything" })).toEqual({
      why: "no_clean_sample",
    });
    expect(
      verdict(shortWake, { 0: HIS }, { check: "wake", continuation: true })
    ).toEqual({ why: "no_clean_sample" });
    // Non-greeting turns (e.g. a bystander's 1.25 s turn after his greeting) still require 1.5 s clean speech.
    const withShortOther = heardOf(
      [turn("0", 0, 2), turn("1", 2.2, 3.45)],
      [
        ...said(0, "Hey Life, check my schedule"),
        ...said(2.25, "wait a second"),
      ]
    );
    const sampled = heyLifeCandidatesOf(withShortOther, { check: "wake" });
    expect(
      "candidates" in sampled ? sampled.candidates.map((c) => c.turnIndex) : []
    ).toEqual([0]);
  });

  it("lets a friend's laugh over part of his greeting go via cleanClipRange (1.5 s min)", () => {
    // His greeting turn is 0..3.8 s, overlapped by a friend's laugh at 0.8..1.5 s -> clean 1.8 s stretch [1.7, 3.5].
    const laughedOver = heardOf(
      [turn("0", 0, 3.8), turn("1", 0.8, 1.5)],
      [
        spokenWord(0, "Hey"),
        spokenWord(0.35, "Life,"),
        spokenWord(1, "add"),
        spokenWord(1.7, "test"),
        spokenWord(2.2, "oat"),
        spokenWord(2.7, "milk"),
        spokenWord(3.2, "please"),
      ]
    );
    expect(verdict(laughedOver, { 0: HIS }, { check: "wake" })).toEqual({
      isPartlyUnconfirmed: true,
      text: "Hey Life, add test oat milk please",
    });
    expect(verdict(laughedOver, { 0: HIS }, { check: "everything" })).toEqual({
      why: "no_clean_sample",
    });
  });

  it("keeps short or unplaced post-wake words as partly unconfirmed, and refuses Thai", () => {
    const unplaced = heardOf(
      [turn("0", 0, 3)],
      [...said(0, "Hey Life, add oat milk"), spokenWord(5, "please")]
    );
    expect(verdict(unplaced, { 0: HIS }, { check: "wake" })).toEqual({
      isPartlyUnconfirmed: true,
      text: "Hey Life, add oat milk please",
    });
    expect(verdict(unplaced, { 0: HIS }, { check: "everything" })).toEqual({
      why: "words_outside_turns",
    });

    const thai = heardOf(
      [turn("0", 0, 3, "en"), turn("1", 3.2, 6, "th")],
      [...said(0, "Hey Life, send the mail"), ...said(3.3, "now")]
    );
    expect(verdict(thai, { 0: HIS, 1: UNSURE }, { check: "wake" })).toEqual({
      why: "language",
    });
    expect(
      verdict(thai, { 0: HIS, 1: UNSURE }, { check: "everything" })
    ).toEqual({ why: "unsure_voice" });
  });

  it("still checks every turn on a follow-up (continuation) even in wake mode", () => {
    const followUp = heardOf(
      [turn("0", 0, 2), turn("1", 2.2, 5)],
      [...said(0, "please don't"), ...said(2.3, "send that mail")]
    );
    expect(
      verdict(
        followUp,
        { 0: UNSURE, 1: HIS },
        { check: "wake", continuation: true }
      )
    ).toEqual({ why: "unsure_voice" });
  });

  it("caps wake-mode candidate ranges to 5 s (anchoring on long preamble), enables 6 s early pre-embed, and leaves everything/continuations uncapped", async () => {
    // 12 s solo wake turn starting at 0 s caps cleanly at [0, 5].
    const longWake = heardOf(
      [turn("0", 0, 12)],
      [...said(0.2, "Hey Life, tell me what is on my calendar for next week")]
    );
    const wakeSampled = heyLifeCandidatesOf(longWake, { check: "wake" });
    expect(
      "candidates" in wakeSampled ? wakeSampled.candidates[0]?.range : null
    ).toEqual([0, 5]);
    // Everything mode and continuations keep the full 12 s turn uncapped.
    const everythingSampled = heyLifeCandidatesOf(longWake, {
      check: "everything",
    });
    expect(
      "candidates" in everythingSampled
        ? everythingSampled.candidates[0]?.range
        : null
    ).toEqual([0, 12]);
    const contSampled = heyLifeCandidatesOf(longWake, {
      check: "wake",
      continuation: true,
    });
    expect(
      "candidates" in contSampled ? contSampled.candidates[0]?.range : null
    ).toEqual([0, 12]);

    // Long preamble before "Hey Life" shifts the 5 s window to cover the wake greeting itself.
    const preambleWake = heardOf(
      [turn("0", 0, 12)],
      [
        ...said(0.2, "so anyway we were talking about lunch and"),
        ...said(5.2, "Hey Life, check my flights"),
      ]
    );
    const preambleSampled = heyLifeCandidatesOf(preambleWake, {
      check: "wake",
    });
    expect(
      "candidates" in preambleSampled
        ? preambleSampled.candidates[0]?.range
        : null
    ).toEqual([5.2, 10.2]);

    // Early pre-embed triggers at 6 s on a still-open turn (capped at [0, 5] <= 6 - 1),
    // and an early pass that embeds 0 turns never locks out the next preview.
    const env = testDb();
    setSwitches(env.db, { heyLife: true });
    const speech = fakeSpeechService();
    const at = {
      config: testConfig("http://localhost:1", {
        IDENTITY_SECRET: "speech-test-secret",
        IDENTITY_URL: `http://localhost:${speech.server.port}`,
      }),
      db: env.db,
    };
    try {
      const from = Date.parse("2026-01-05T11:00:00Z");
      // First pass has no wake words -> 0 turns embedded -> must NOT lock out 1 s later.
      speech.heard = heardOf(
        [turn("0", 0, 6)],
        [...said(0.2, "still starting")]
      );
      await prepareVerifiedHeyLife(at, pendantOgg(6), [from, from + 6000], 6);
      expect(speech.ranges).toEqual([]);

      speech.heard = heardOf(
        [turn("0", 0, 7)],
        [...said(0.2, "Hey Life, check my calendar")]
      );
      await prepareVerifiedHeyLife(at, pendantOgg(7), [from, from + 7000], 7);
      expect(speech.ranges).toEqual([[[0, 5]]]);
    } finally {
      await speech.server.stop(true);
    }
  });
});
