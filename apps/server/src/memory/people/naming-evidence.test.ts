import { describe, expect, test } from "bun:test";

import type { SourceEvent } from "../../records/source";
import type { DetailLine } from "./details";
import type { Known, NamingInput } from "./naming-evidence";
import {
  checkedVoices,
  corroboratedSoundOf,
  evidenceOf,
  isPlaceMatch,
  mediaAppsDuringOf,
} from "./naming-evidence";
import type { SpokenPart } from "./spoken-conversations";

const NOTHING_KNOWN: Known = {
  evidence: new Map(),
  members: new Map(),
  noOne: new Set(),
};

describe("corroboratedSoundOf", () => {
  const refOf = (id: string) => `person:${id}`;

  test("floors absent top2 at 0.50 (requires >= 0.58 solo)", () => {
    expect(
      corroboratedSoundOf([[{ personId: "ana", score: 0.57 }]], refOf)
    ).toBeNull();
    expect(
      corroboratedSoundOf([[{ personId: "ana", score: 0.58 }]], refOf)
    ).toBe("person:ana");
  });

  test("requires >= 0.08 margin over top2", () => {
    expect(
      corroboratedSoundOf(
        [
          [
            { personId: "ana", score: 0.62 },
            { personId: "ben", score: 0.55 },
          ],
        ],
        refOf
      )
    ).toBeNull();
    expect(
      corroboratedSoundOf(
        [
          [
            { personId: "ana", score: 0.62 },
            { personId: "ben", score: 0.54 },
          ],
        ],
        refOf
      )
    ).toBe("person:ana");
  });
});

describe("isPlaceMatch", () => {
  const detail = (kind: DetailLine["kind"], text: string): DetailLine => ({
    from: "contacts",
    kind,
    text,
  });

  test("never matches generic city/country names alone", () => {
    expect(
      isPlaceMatch(
        "Bangkok, Thailand",
        [detail("home", "Bangkok, Thailand")],
        []
      )
    ).toBe(false);
    expect(isPlaceMatch("Paris", [detail("home", "Paris, France")], [])).toBe(
      false
    );
  });

  test("matches specific street address or workplace", () => {
    expect(
      isPlaceMatch(
        "42 Rue de Rivoli, Paris",
        [detail("home", "42 Rue de Rivoli, Paris, France")],
        []
      )
    ).toBe(true);
    expect(
      isPlaceMatch(
        "Acme Studio, Bangkok",
        [detail("work", "Designer at Acme Studio")],
        []
      )
    ).toBe(true);
    // Generic work title never matches
    expect(isPlaceMatch("Office", [detail("work", "Office")], [])).toBe(false);
  });

  test("never fires on owner home unless that person lives there too", () => {
    const ownerHome = [detail("home", "123 Sukhumvit Rd, Bangkok, Thailand")];
    expect(
      isPlaceMatch(
        "123 Sukhumvit Rd, Bangkok",
        [detail("home", "456 Silom Rd, Bangkok, Thailand")],
        ownerHome
      )
    ).toBe(false);
    expect(
      isPlaceMatch(
        "123 Sukhumvit Rd, Bangkok",
        [detail("work", "123 Sukhumvit Rd")],
        ownerHome
      )
    ).toBe(false);
    expect(
      isPlaceMatch(
        "123 Sukhumvit Rd, Bangkok",
        [detail("home", "123 Sukhumvit Rd, Bangkok, Thailand")],
        ownerHome
      )
    ).toBe(true);
  });
});

describe("mediaAppsDuringOf", () => {
  const stint = (at: string, until: string, text: string): SourceEvent => ({
    at,
    chat: "mac",
    fromMe: true,
    id: `screen:${at}:${text}`,
    sender: "me",
    source: "screen",
    text,
    until,
  });

  test("extracts overlapping media bundles and web domains", () => {
    const events = [
      stint(
        "2026-10-10T10:00:00.000Z",
        "2026-10-10T10:30:00.000Z",
        "com.google.ios.youtube"
      ),
      stint(
        "2026-10-10T10:05:00.000Z",
        "2026-10-10T10:15:00.000Z",
        "web: www.netflix.com"
      ),
      stint(
        "2026-10-10T10:05:00.000Z",
        "2026-10-10T10:15:00.000Z",
        "com.apple.Safari"
      ),
      stint(
        "2026-10-10T11:00:00.000Z",
        "2026-10-10T11:30:00.000Z",
        "com.spotify.client"
      ),
    ];
    expect(
      mediaAppsDuringOf(
        events,
        "2026-10-10T10:10:00.000Z",
        "2026-10-10T10:20:00.000Z"
      )
    ).toEqual(["Netflix", "YouTube"]);
  });
});

describe("checkedVoices with excerpted lines and non-person classifications", () => {
  const excerptedInput: NamingInput = {
    calls: [],
    day: "2026-10-10",
    lines: [
      "[0] 10:00 me: hi",
      "[42] 10:05 V1: hello there",
      "[108] 10:10 V2: welcome back to the podcast",
    ],
    mediaApps: ["YouTube"],
    messages: [],
    people: [{ brief: "", name: "Ana", ref: "person:ana" }],
    voices: [
      { likeness: [], voice: "V1" },
      { likeness: [], voice: "V2" },
    ],
  };

  test("validates cited lines by original [n] index, not array position, and resolves known.noOne from known.members", () => {
    const known: Known = {
      evidence: new Map([
        ["V1 person:ana", { elsewhere: false, why: "Their name is said" }],
      ]),
      members: new Map([
        ["V1", new Map([["V1", [42]]])],
        ["V2", new Map([["V2", [108]]])],
      ]),
      noOne: new Set(["V2"]),
    };
    const res = checkedVoices(
      {
        voices: [
          {
            confidence: "sure",
            lines: [42],
            person: "person:ana",
            voice: "V1",
          },
          // Array index 1 is NOT valid because line [1] does not exist.
          { confidence: "sure", lines: [1], person: "person:ana", voice: "V1" },
        ],
      },
      excerptedInput,
      known
    );
    expect(res.voices).toEqual([
      {
        confidence: "sure",
        lines: [42],
        person: "person:ana",
        voice: "V1",
        why: "Their name is said",
      },
      {
        confidence: "weak",
        lines: [108],
        person: "unknown",
        voice: "V2",
      },
    ]);
  });

  test("scores media and stranger explicitly, boosting media with mediaApps and downgrading on strongSound", () => {
    const boosted = checkedVoices(
      {
        voices: [
          { confidence: "likely", lines: [108], person: "media", voice: "V2" },
          { confidence: "sure", lines: [42], person: "stranger", voice: "V1" },
        ],
      },
      excerptedInput,
      NOTHING_KNOWN
    );
    expect(boosted.voices).toEqual([
      {
        confidence: "sure",
        lines: [108],
        person: "media",
        voice: "V2",
        why: "Media playing: YouTube",
      },
      {
        confidence: "sure",
        lines: [42],
        person: "stranger",
        voice: "V1",
        why: undefined,
      },
    ]);

    const vetoed = checkedVoices(
      {
        voices: [
          { confidence: "sure", lines: [108], person: "media", voice: "V2" },
        ],
      },
      excerptedInput,
      { ...NOTHING_KNOWN, strongSound: new Set(["V2"]) }
    );
    expect(vetoed.voices[0]?.confidence).toBe("weak");
  });

  test("keeps the model's confidence unless the sound contradicts it, carries code why, expands groups, and drops invalid entries", () => {
    const basic: NamingInput = {
      calls: [],
      day: "2026-10-10",
      lines: ["[0] 10:00 me: hi", "[1] 10:01 V1: hello", "[2] 10:02 V2: yes"],
      messages: [],
      people: [{ brief: "", name: "Dana", ref: "person:dana" }],
      voices: [],
    };
    const entry = (o: Record<string, unknown>) => ({
      confidence: "sure",
      lines: [1],
      person: "person:dana",
      voice: "V1",
      ...o,
    });
    const stored = (confidence: string, elsewhere = false, mixed = false) =>
      checkedVoices({ voices: [entry({ confidence })] }, basic, {
        ...NOTHING_KNOWN,
        evidence: new Map([
          ["V1 person:dana", { elsewhere, why: "Planned that day: lunch" }],
        ]),
        mixed: new Set(mixed ? ["V1"] : []),
      }).voices[0];
    expect(stored("sure")?.confidence).toBe("sure");
    const sure = stored("sure");
    expect(sure && "why" in sure ? sure.why : undefined).toBe(
      "Planned that day: lunch"
    );
    expect(stored("sure", true)?.confidence).toBe("likely");
    expect(stored("sure", false, true)?.confidence).toBe("likely");
    expect(stored("likely")?.confidence).toBe("likely");
    expect(
      checkedVoices({ voices: [entry({ person: "me" })] }, basic, NOTHING_KNOWN)
        .voices[0]?.confidence
    ).toBe("sure");
    // Him too: a voice that mixes people is never surely one of them.
    expect(
      checkedVoices({ voices: [entry({ person: "me" })] }, basic, {
        ...NOTHING_KNOWN,
        mixed: new Set(["V1"]),
      }).voices[0]?.confidence
    ).toBe("likely");
    expect(
      checkedVoices(
        { voices: [entry({ person: "person:ghost" })] },
        basic,
        NOTHING_KNOWN
      ).voices
    ).toHaveLength(0);
    expect(() => checkedVoices({}, basic, NOTHING_KNOWN)).toThrow();
    const grouped = {
      ...basic,
      lines: [...basic.lines.slice(0, 2), "[2] 10:02 V1: yes"],
    };
    const { voices } = checkedVoices(
      { voices: [entry({ confidence: "weak", lines: [1] })] },
      grouped,
      {
        ...NOTHING_KNOWN,
        members: new Map([
          [
            "V1",
            new Map([
              ["V1", [1]],
              ["V2", [2]],
            ]),
          ],
        ]),
      }
    );
    expect(voices as unknown[]).toEqual([
      entry({ confidence: "weak", lines: [1], voice: "V1" }),
      entry({ confidence: "weak", lines: [2], voice: "V2" }),
    ]);
  });
});

/** What code knows of voice `V1` against a calendar guest: `more` is what the sound gives. */
const evidenceOnGuest = (more: object) => {
  const part: SpokenPart = {
    at: "2026-10-10T10:00:00.000Z",
    chars: 5,
    day: "2026-10-10",
    keys: ["job-1@2026-10-10T10:00:00.000Z"],
    lines: ["[0] 10:00 V1: hello"],
    people: [],
    ref: "job-1:0@2026-10-10T10:00:00.000Z",
    units: [],
    until: "2026-10-10T10:01:00.000Z",
    voices: [
      {
        from: null,
        label: "speaker_1",
        name: null,
        owner: false,
        text: "hello",
        time: "2026-10-10T10:00:00.000Z",
      },
    ],
  };
  return evidenceOf(
    part,
    { lineTokens: ["V1"], members: new Map([["V1", new Map([["v", [0]]])]]) },
    {
      calendar: new Map([["person:ana", "Lunch"]]),
      chats: new Map(),
      company: new Map(),
      detailsFor: () => [],
      names: new Map(),
      onCall: [],
      people: {
        nameOf: () => "Ana",
        resolve: (id: string) => (id === "p2" ? "person:bob" : null),
      },
      possible: ["person:ana"],
      queue: new Map(),
      rows: new Map(),
      scheduled: new Map([["2026-10-10", new Map([["person:ana", "lunch"]])]]),
      ...more,
    }
  ).evidence.get("V1 person:ana");
};

test("a calendar guest who sounds like no one else is why a voice may be theirs, and nothing contradicts it", () => {
  const found = evidenceOnGuest({});
  expect(found?.elsewhere).toBe(false);
  expect(found?.why).toContain("Lunch");
});

test("case naming-queued-voice-sounds-like-someone-else: a queued voice with no likely name still contradicts a guess its own sound gives to another", () => {
  expect(
    evidenceOnGuest({
      queue: new Map([["v", { isLikely: false }]]),
      rows: new Map([["v", { likeness: [{ personId: "p2", score: 0.9 }] }]]),
    })?.elsewhere
  ).toBe(true);
});
