import { afterAll, describe, expect, it, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { setSettings, settings } from "../../core/settings";
import { unit as makeUnit } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
} from "../../test-data/store-fixtures";
import { apply } from "../../voice-server/voice-server-feed";
import type { NamingQueueItem } from "../../voice-server/voice-server-speakers";
import { readConversations } from "../../voice-server/voice-turns";
import { readFetch } from "../lookups/words";
import { READ_REPLIES } from "../store/memory-paths";
import { voiceUnitId } from "../units/unit-ids";
import { voiceLines, voiceText } from "../units/unit-words";
import { unnamedTurnKey, voiceUnitsOf } from "../units/voice-units";
import { READS } from "./read-replies";
import { storeReply } from "./store-reply";
import {
  conversationOf,
  NON_PERSON,
  voiceGroupConsensusOf,
  voiceGuessesNow,
  voiceIdOf,
  voiceSuggestionOf,
  withGuessesShown,
  withVoiceGuesses,
} from "./voice-guesses";

// Made-up people and recordings. Stored guesses are written as lines of a trial folder, as the voice naming writes them.

const where = mkdtempSync(join(tmpdir(), "voice-guesses-"));
afterAll(() => rmSync(where, { force: true, recursive: true }));
const NAMES = new Map([["person:dana", "Dana"]]);
const people = {
  nameOf: (r: string) => NAMES.get(r) ?? r,
  names: NAMES,
  refOf: (r: string) => r,
};
const at = (m: number) => `2026-10-10T10:${String(m).padStart(2, "0")}:00.000Z`;
const ref = (n: number) => `job-1:${n}@${at(n)}`;
const key = (n: number, label: string) => unnamedTurnKey(ref(n), label);
// Line 0 is his (named key), 1 and 3 are voice speaker_1 (V1), 2 is speaker_2 (V2).
const MESSAGES = [
  `${ref(0)} me`,
  key(1, "speaker_1"),
  key(2, "speaker_2"),
  key(3, "speaker_1"),
];
const entry = (o: Record<string, unknown> = {}) => ({
  confidence: "sure",
  lines: [1, 3],
  person: "person:dana",
  voice: "V1",
  ...o,
});
let made = 0;
const line = (
  voices: unknown[],
  when: string,
  folder = where,
  firstAt = at(0),
  prompt = READS.voice_naming.prompt
) => {
  made += 1;
  storeReply(
    {
      at: when,
      madeBy: {
        engine: "codex",
        model: "test",
        prompt,
        run: `r${made}`,
      },
      messages: MESSAGES,
      promptDigest: "0123456789abcdef",
      read: "voice_naming",
      reply: { voices },
      schemaVersion: 1,
      starts: [0],
    },
    firstAt,
    folder
  );
};
const guessOf = (k: string) =>
  voiceGuessesNow(people, where).get(k)?.person ?? null;

test("a guess is kept for each turn of its voice, the newest wins, and an entry that no longer checks is dropped", () => {
  line(
    [entry(), entry({ lines: [2], person: "person:dana", voice: "V2" })],
    "2026-10-11T00:00:00.000Z"
  );
  const [, msg1 = "", msg2 = "", msg3 = ""] = MESSAGES;
  expect(guessOf(msg1)).toBe("person:dana");
  expect(guessOf(msg3)).toBe("person:dana");
  expect(guessOf(msg2)).toBe("person:dana");
  // A newer line that is a guess of `me` wins, even for one turn only...
  line([entry({ person: "me" })], "2026-10-12T00:00:00.000Z");
  expect(guessOf(msg1)).toBe("me");
  expect(guessOf(msg2)).toBe("person:dana");
  // ...but a newer entry that is dropped never overrides it: a cited line absent, one of another voice (line 2 is V2),
  // or one that is not an unnamed turn (line 0 is his).
  for (const bad of [
    entry({ lines: [1, 9] }),
    entry({ lines: [1, 2] }),
    entry({ lines: [0] }),
  ]) {
    line([bad], "2026-10-13T00:00:00.000Z");
    expect(guessOf(msg1)).toBe("me");
  }
});

test("a guess an older prompt made stays one until a newer line replaces it", () => {
  const folder = `${where}-older`;
  line(
    [entry()],
    "2026-10-11T00:00:00.000Z",
    folder,
    at(0),
    "memory-voice-naming.v1"
  );
  const msg1 = MESSAGES[1] ?? "";
  expect(voiceGuessesNow(people, folder).get(msg1)?.person).toBe("person:dana");
  line([entry({ person: "me" })], "2026-10-12T00:00:00.000Z", folder);
  expect(voiceGuessesNow(people, folder).get(msg1)?.person).toBe("me");
});

test("when the newest guess names a person not known now the key has none, never an older guess", () => {
  const other = mkdtempSync(join(tmpdir(), "voice-guesses-ghost-"));
  try {
    line([entry()], "2026-10-11T00:00:00.000Z", other);
    line(
      [entry({ person: "person:ghost" })],
      "2026-10-12T00:00:00.000Z",
      other
    );
    const now = voiceGuessesNow(people, other);
    expect(now.get(MESSAGES[1] ?? "")).toBeUndefined();
  } finally {
    rmSync(other, { force: true, recursive: true });
  }
});

const turn = (n: number, label: string, from?: string) => ({
  from,
  ref: ref(n),
  speaker:
    typeof from === "string" && from !== ""
      ? "unknown:Plumber"
      : `unknown:${label}`,
  text: `words ${n}`,
  voice: label,
});

test("with the setting off nothing is shown; on, a sure or likely guess follows an unnamed speaker, and only a turn still unnamed", () => {
  const lines = [
    turn(1, "speaker_1"),
    turn(2, "speaker_2"),
    turn(3, "speaker_1", "p1"),
    { ...turn(0, "speaker_0"), speaker: "me" },
  ];
  const shown = () =>
    withGuessesShown(lines, people, where).map((l) => l.speaker);
  const before = settings().voiceGuessesShown;
  try {
    setSettings({ voiceGuessesShown: null });
    expect(shown()).toEqual(lines.map((l) => l.speaker));
    setSettings({ voiceGuessesShown: true });
    // Turn 1 is `me` (the newest line), turn 2 is Dana; turn 3 was named since (it has an author): its old key is never looked up.
    expect(shown()).toEqual([
      "unknown:speaker_1 (probably me)",
      "unknown:speaker_2 (probably Dana)",
      "unknown:Plumber",
      "me",
    ]);
    line(
      [
        entry({ confidence: "weak", person: "person:dana" }),
        entry({
          confidence: "likely",
          lines: [2],
          person: "unknown",
          voice: "V2",
        }),
      ],
      "2026-10-14T00:00:00.000Z"
    );
    expect(shown().slice(0, 2)).toEqual([
      "unknown:speaker_1",
      "unknown:speaker_2",
    ]);
  } finally {
    setSettings({ voiceGuessesShown: before ?? null });
  }
});

// The guarantee: with the setting on and a stored guess, only `fetch`'s display shows it; the lines extraction and the
// episodes read stay `unknown:` with no guess in their words.
test("a guess shows in fetch only: the lines the other steps read never carry it", async () => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: ["Allo", "Salut"].map((text) => ({
        speakerId: "speaker_0",
        text,
      })),
    }),
  });
  const open = () => {
    const store = voiceStore();
    apply(
      store,
      pageFixture({
        conversations: [conversation("c1")],
        turns: [
          turnFixture(0, at(0), null, null),
          turnFixture(1, at(1), null, null),
        ],
      })
    );
    return store;
  };
  const before = settings().voiceGuessesShown;
  try {
    setSettings({ voiceGuessesShown: true });
    // The default store of guesses is his data's copy of the tests: one guess for turn 0 only.
    storeReply(
      {
        at: "2026-10-11T00:00:00.000Z",
        madeBy: {
          engine: "codex",
          model: "test",
          prompt: READS.voice_naming.prompt,
          run: "r",
        },
        messages: [key(0, "speaker_0")],
        promptDigest: "0123456789abcdef",
        read: "voice_naming",
        reply: {
          voices: [
            { confidence: "sure", lines: [0], person: "me", voice: "V1" },
          ],
        },
        schemaVersion: 1,
        starts: [0],
      },
      at(0)
    );
    // A read a model's prose may be made from shows none.
    expect(await readFetch("c1", 0, 10, open)).not.toContain("probably");
    const shown = await readFetch("c1", 0, 10, open, { withLifeNames: true });
    expect(shown).toContain("unknown:speaker_0 (probably me): Allo");
    expect(shown).toContain("unknown:speaker_0: Salut");
    const read = voiceLines(
      [
        {
          at: at(0),
          basis: null,
          end: null,
          jobId: "job-1",
          name: null,
          owner: false,
          personId: null,
          seen: null,
          turnIndex: 0,
        },
      ],
      new Map([["job-1", [{ speakerId: "speaker_0", text: "Allo" }]]]),
      () => null
    );
    expect(read[0]?.speaker).toBe("unknown:speaker_0");
    expect(read[0]?.speakerName).toBeUndefined();
    expect(JSON.stringify(read)).not.toContain("probably");
    // The episodes' read of the same conversation: his unnamed voice, no guess in its words.
    const [day] = voiceUnitsOf(
      readConversations(open(), new Date(0)),
      new Set()
    );
    if (!day) {
      throw new Error("expected voice unit");
    }
    const [episode] = await voiceText([day], () => null, { people: [] }, open);
    expect(episode?.text).toContain("speaker_0: Allo");
    expect(episode?.text).not.toContain("probably");
  } finally {
    setSettings({ voiceGuessesShown: before ?? null });
    rmSync(READ_REPLIES, { force: true, recursive: true });
    server.close();
  }
});

test("a voice card asks about the one person the group's sure or likely guesses name and lifelog's suggestion does not contradict, known to Voice or not", async () => {
  const folder = mkdtempSync(join(tmpdir(), "voice-card-guesses-"));
  try {
    line([entry({ confidence: "likely" })], "2026-10-11T00:00:00.000Z", folder);
    // speaker_2's part is filed in an earlier month, as its recording's conversation began then: still read.
    line(
      [
        entry({
          confidence: "likely",
          lines: [2],
          person: "person:kofi",
          voice: "V2",
        }),
      ],
      "2026-10-11T00:00:00.000Z",
      folder,
      "2026-08-01T00:00:00.000Z"
    );
    const item: NamingQueueItem = {
      clips: [],
      conversations: 1,
      evidence: [],
      id: "group-1",
      isLikely: false,
      kind: "new_person",
      likely: ["lf-dana", "lf-kofi"],
      name: null,
      personId: null,
      voices: [
        { conversationId: "c1", jobId: "job-1", speakerLabel: "speaker_1" },
        { conversationId: "c1", jobId: "job-1", speakerLabel: "speaker_2" },
      ],
      words: 100,
    };
    const months = () => Promise.resolve(["2026-08", "2026-10"]);
    const voiceNames = { "lf-dana": "Dana", "lf-new": "Dana" };
    const [guessed] = await withVoiceGuesses([item], folder, months, () =>
      Promise.resolve(voiceNames)
    );
    // 1-vs-1 likely tie stays conflict (no single person guessed).
    expect(guessed?.consensus).toEqual({ kind: "conflict" });
    expect(guessed?.guessed).toEqual([]);
    // Each item keeps the names of its own ids only.
    expect(guessed?.names).toEqual({ "lf-dana": "Dana" });
    // Only the months its recordings can be filed under are read.
    const [one] = await withVoiceGuesses([item], folder, () =>
      Promise.resolve(["2026-10"])
    );
    expect(one?.guessed).toEqual(["person:dana"]);
    // Majority vote: sure beats likely-only, and >= 2x voice count beats an outlier (never promoted on disagreement).
    expect(
      voiceGroupConsensusOf(
        [
          { confidence: "sure", person: "person:dana", voice: "j1 speaker_1" },
          {
            confidence: "likely",
            person: "person:kofi",
            voice: "j1 speaker_2",
          },
        ],
        [
          { conversationId: "c1", jobId: "j1", speakerLabel: "speaker_1" },
          { conversationId: "c1", jobId: "j1", speakerLabel: "speaker_2" },
        ]
      )
    ).toEqual({ confidence: "sure", kind: "person", person: "person:dana" });
    expect(
      voiceGroupConsensusOf(
        [
          {
            confidence: "likely",
            person: "person:dana",
            voice: "j1 speaker_1",
          },
          {
            confidence: "likely",
            person: "person:dana",
            voice: "j2 speaker_1",
          },
          {
            confidence: "likely",
            person: "person:kofi",
            voice: "j3 speaker_1",
          },
        ],
        [
          { conversationId: "c1", jobId: "j1", speakerLabel: "speaker_1" },
          { conversationId: "c2", jobId: "j2", speakerLabel: "speaker_1" },
          { conversationId: "c3", jobId: "j3", speakerLabel: "speaker_1" },
        ]
      )
    ).toEqual({ confidence: "likely", kind: "person", person: "person:dana" });
    // Multi-conversation promotion: >= 2 distinct conversationIds with zero disagreement and zero contradicting soundRef -> sure.
    expect(
      voiceGroupConsensusOf(
        [
          {
            confidence: "likely",
            person: "person:dana",
            voice: "j1 speaker_1",
          },
          {
            confidence: "likely",
            person: "person:dana",
            voice: "j2 speaker_1",
          },
        ],
        [
          { conversationId: "c1", jobId: "j1", speakerLabel: "speaker_1" },
          { conversationId: "c2", jobId: "j2", speakerLabel: "speaker_1" },
        ]
      )
    ).toEqual({ confidence: "sure", kind: "person", person: "person:dana" });
    // Same conversationId twice does NOT promote to sure.
    expect(
      voiceGroupConsensusOf(
        [
          {
            confidence: "likely",
            person: "person:dana",
            voice: "j1 speaker_1",
          },
          {
            confidence: "likely",
            person: "person:dana",
            voice: "j2 speaker_1",
          },
        ],
        [
          { conversationId: "c1", jobId: "j1", speakerLabel: "speaker_1" },
          { conversationId: "c1", jobId: "j2", speakerLabel: "speaker_1" },
        ]
      )
    ).toEqual({ confidence: "likely", kind: "person", person: "person:dana" });
    // Contradicting soundRef turns consensus into conflict.
    expect(
      voiceGroupConsensusOf(
        [
          {
            confidence: "likely",
            person: "person:dana",
            voice: "j1 speaker_1",
          },
          {
            confidence: "likely",
            person: "person:dana",
            voice: "j2 speaker_1",
          },
        ],
        [
          { conversationId: "c1", jobId: "j1", speakerLabel: "speaker_1" },
          { conversationId: "c2", jobId: "j2", speakerLabel: "speaker_1" },
        ],
        "person:kofi"
      )
    ).toEqual({ kind: "conflict" });
    // "me" guesses normalize to OWNER (`person:me`).
    expect(
      voiceGroupConsensusOf(
        [{ confidence: "sure", person: "me", voice: "j1 speaker_1" }],
        [{ conversationId: "c1", jobId: "j1", speakerLabel: "speaker_1" }]
      )
    ).toEqual({ confidence: "sure", kind: "person", person: "person:me" });
    // NON_PERSON media/stranger consensus: promoted across >= 2 conversations, blocked by contradicting soundRef.
    expect(
      voiceGroupConsensusOf(
        [
          { confidence: "likely", person: "media", voice: "j1 speaker_1" },
          { confidence: "likely", person: "media", voice: "j2 speaker_1" },
        ],
        [
          { conversationId: "c1", jobId: "j1", speakerLabel: "speaker_1" },
          { conversationId: "c2", jobId: "j2", speakerLabel: "speaker_1" },
        ]
      )
    ).toEqual({ confidence: "sure", kind: "media" });
    expect(
      voiceGroupConsensusOf(
        [{ confidence: "sure", person: "stranger", voice: "j1 speaker_1" }],
        [{ conversationId: "c1", jobId: "j1", speakerLabel: "speaker_1" }],
        "person:dana"
      )
    ).toEqual({ kind: "conflict" });
    expect(NON_PERSON.has("media") && NON_PERSON.has("stranger")).toBe(true);
    const ids: Record<string, string> = {
      Dana: "person:dana",
      Kofi: "person:kofi",
      "lf-dana": "person:dana",
      "lf-kofi": "person:kofi",
    };
    const who = {
      names: new Map([...NAMES, ["person:kofi", "Kofi"]]),
      refOf: (r: string) => r,
      resolve: (s: string) => ids[s] ?? null,
    };
    const card = (o: Record<string, unknown>) =>
      voiceSuggestionOf(who, { ...item, guessed: ["person:dana"], ...o });
    // Two people guessed: no one.
    if (!guessed) {
      throw new Error("expected guessed item");
    }
    expect(voiceSuggestionOf(who, guessed)).toBeNull();
    expect(card({})).toBe("person:dana");
    // Unverified transcript name (`name`) never vetoes a Life-context AI guess,
    // while a strong sound match (`isLikely && personId`) for someone else does.
    expect(card({ kind: "new_person", name: "Dana" })).toBe("person:dana");
    expect(card({ name: "Kofi" })).toBe("person:dana");
    expect(card({ isLikely: true, personId: "lf-kofi" })).toBeNull();
    expect(card({ isLikely: true, personId: "lf-dana" })).toBe("person:dana");
    // A guess of someone not known today counts for nothing; `me` (`person:me`) is always known.
    expect(card({ guessed: ["person:dana", "person:zed"] })).toBe(
      "person:dana"
    );
    expect(card({ guessed: ["person:me"] })).toBe("person:me");
    // With no AI guess: a strong sound match (`isLikely && personId`) falls back to that person,
    // while weak `personId` or an unverified heard `name` alone still asks "Who is this?".
    expect(card({ guessed: [], kind: "new_person", name: "Dana" })).toBeNull();
    expect(
      card({ guessed: [], isLikely: false, personId: "lf-dana" })
    ).toBeNull();
    expect(card({ guessed: [], isLikely: true, personId: "lf-dana" })).toBe(
      "person:dana"
    );
    // A sure media/stranger consensus or conflict blocks fallback to acoustic sound.
    expect(
      card({
        consensus: { confidence: "sure", kind: "media" },
        guessed: [],
        isLikely: true,
        personId: "lf-dana",
      })
    ).toBeNull();
    expect(
      card({
        consensus: { confidence: "sure", kind: "stranger" },
        guessed: [],
        isLikely: true,
        personId: "lf-dana",
      })
    ).toBeNull();
    expect(
      card({
        consensus: { kind: "conflict" },
        guessed: [],
        isLikely: true,
        personId: "lf-dana",
      })
    ).toBeNull();
    // Someone the voice server knows by no id is still asked (his yes of 22 Nov 2026): "Yes" names them to Voice by their name.
    expect(card({ likely: [] })).toBe("person:dana");
    // An id his directory does not know is who the voice server names it (life#963): "Yes" assigns that id, not a new name.
    expect(card({ likely: ["lf-new"] })).toBe("person:dana");
    expect(
      voiceIdOf(who, { likely: ["lf-new"], personId: null }, "person:dana")
    ).toBeUndefined();
    expect(
      voiceIdOf(
        who,
        { likely: ["lf-new"], names: voiceNames, personId: null },
        "person:dana"
      )
    ).toBe("lf-new");
    expect(card({ name: null, names: voiceNames, personId: "lf-new" })).toBe(
      "person:dana"
    );
    // A month file torn mid-line: the read throws (the open requests keeps the voice server's suggestion, an answer refuses).
    appendFileSync(join(folder, "2026-08.jsonl"), "{not json\n");
    await expect(withVoiceGuesses([item], folder, months)).rejects.toThrow();
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
});

// His ask of 22 Nov: a voice's clip names the conversation it was heard in (the test zones: Lagos, UTC+1).
test("a clip's conversation is the narrowest episode holding its recording's unit and its time, none before the night reads it", () => {
  const voices = [{ conversationId: "c1", jobId: "job-1" }];
  const clip = (jobId: string, when = "2026-10-30T12:00:00.000Z") => ({
    at: when,
    audio: { jobId },
  });
  const unit = voiceUnitId("c1", "2026-10-30");
  const episode = (
    title: string,
    start: string,
    end: string,
    units = [unit]
  ) => ({
    end,
    start,
    title,
    units,
  });
  const episodes = [
    episode("Day in town", "2026-10-30 08:00", "2026-10-30 23:00"),
    episode("Lunch with Ana", "2026-10-30 12:30", "2026-10-30 14:00"),
    episode("Messages with Kofi", "2026-10-30 12:50", "2026-10-30 13:10", [
      "unit_other",
    ]),
  ];
  expect(conversationOf(episodes, voices, clip("job-1"))).toBe(
    "Lunch with Ana"
  );
  expect(
    conversationOf(episodes, voices, clip("job-1", "2026-10-30T20:00:00.000Z"))
  ).toBe("Day in town");
  expect(conversationOf(episodes, voices, clip("job-2"))).toBeNull();
  expect(conversationOf([], voices, clip("job-1"))).toBeNull();
});

test("a clip in the other occurrence of the same wall minute cannot take the conversation title", () => {
  const day = "2025-10-26";
  const voices = [{ conversationId: "fold", jobId: "job-1" }];
  const id = voiceUnitId("fold", day);
  const episode = {
    day,
    end: `${day} 01:12`,
    start: `${day} 01:10`,
    title: "Station",
    units: [id],
  };
  const units = new Map([
    [id, makeUnit({ end: `${day}T01:12:44Z`, id, start: `${day}T01:10:12Z` })],
  ]);
  const clip = (hm: string) => ({
    at: `${day}T${hm}:59Z`,
    audio: { jobId: "job-1" },
  });
  expect(conversationOf([episode], voices, clip("00:12"), units)).toBeNull();
  expect(conversationOf([episode], voices, clip("01:12"), units)).toBe(
    "Station"
  );
  expect(conversationOf([episode], voices, clip("01:12"))).toBeNull();
});

const SCOPED_DIGEST_LEN = 16;
const SCOPED_WORDS = 10;

const seedScopedVoices = (folder: string): NamingQueueItem => {
  storeReply(
    {
      at: "2026-10-11T00:00:00.000Z",
      madeBy: {
        engine: "codex",
        model: "test",
        prompt: READS.mentions.prompt,
        run: "r-other-read",
      },
      messages: ["whatsapp|1"],
      promptDigest: "0".repeat(SCOPED_DIGEST_LEN),
      read: "mentions",
      reply: { exchanges: [] },
      schemaVersion: 1,
      starts: [0],
    },
    at(0),
    folder
  );
  line(
    [
      entry({
        lines: [1, 3],
        person: "person:dana",
        voice: "V1",
        why: "intro",
      }),
      entry({ lines: [2], person: "person:other", voice: "V2", why: "other" }),
    ],
    "2026-10-11T01:00:00.000Z",
    folder
  );
  return {
    clips: [],
    conversations: 1,
    evidence: [],
    id: "g1",
    isLikely: false,
    kind: "new_person",
    likely: [],
    name: "Dana",
    personId: "lf-dana",
    voices: [
      { conversationId: "c1", jobId: "job-1", speakerLabel: "speaker_1" },
    ],
    words: SCOPED_WORDS,
  };
};

describe("voice-guesses-ignores-unrelated-reads", () => {
  it("ignores unrelated read kinds and other voices in the same month", async () => {
    const folder = await mkdtemp(join(tmpdir(), "vg-scoped-"));
    try {
      const item = seedScopedVoices(folder);
      const [out] = await withVoiceGuesses(
        [item],
        folder,
        () => Promise.resolve(["2026-10"]),
        () => Promise.resolve({}),
        people
      );
      expect([out?.consensus, out?.guessed, out?.whys]).toStrictEqual([
        { confidence: "sure", kind: "person", person: "person:dana" },
        ["person:dana"],
        { "person:dana": "intro" },
      ]);
    } finally {
      await rm(folder, { force: true, recursive: true });
    }
  });
});
