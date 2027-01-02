import { expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Unit } from "../../records/unit";
import {
  inputs,
  line,
  nameRow,
  stepsOf,
} from "../../test-data/owner-requests-test-inputs";
import * as voiceSpeakers from "../../voice-server/voice-server-speakers";
import { cutOf } from "../corrections/deletions";
import { holdsName } from "../identity/unit-names";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import { CORRECTIONS, EPISODES, UNITS } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import * as words from "../units/unit-lines";
import * as unitWords from "../units/unit-words";
import { requestsForOwnerOf } from "./owner-request-model";
import type { NameRow } from "./owner-request-sentences";
import { nameGroupsOf, readNameContexts } from "./owner-request-sentences";

const basePeople = await readPeople();
const people: People = {
  ...basePeople,
  nameOf: (r: string) => r.replace("unknown:", ""),
  resolve: () => null,
  truth: {
    areas: [],
    chats: [],
    me: { text: "" },
    organizations: [],
    people: [],
    projects: [],
  },
};

const unit = (over: Partial<Unit> = {}): Unit => ({
  date: "2026-11-01",
  end: "2026-11-01T10:00:00.000Z",
  hash: "h1",
  id: "unit_000000000001",
  key: "chat-1",
  people: [],
  refs: [],
  schemaVersion: 1,
  source: "whatsapp",
  start: "2026-11-01T09:00:00.000Z",
  stats: { chars: 0, fromMe: 0, items: 0 },
  title: "Kitchen crew",
  ...over,
});

const turnOf = (i: number, speaker: string, text: string) => ({
  at: `2026-11-01T09:0${i}:00.000Z`,
  ref: `m${i}`,
  speaker,
  text,
});
const chat = [
  turnOf(0, "unknown:Dana", "one"),
  turnOf(1, "unknown:Dana", "two"),
  turnOf(2, "unknown:Dana", "three"),
  turnOf(3, "unknown:Dana", "four"),
  turnOf(4, "unknown:Dana", "Bastien comes Thursday, are you in?"),
  turnOf(5, "person:me", "Yes."),
  turnOf(6, "unknown:Dana", "six"),
  turnOf(7, "unknown:Dana", "seven"),
  turnOf(8, "unknown:Dana", "eight"),
  turnOf(9, "unknown:Dana", "nine"),
];
const wanted = [
  {
    key: "bastien",
    line: {
      id: "obs_000000000001",
      quote: "Bastien comes Thursday, are you in?",
      unit: "unit_000000000001",
    },
    names: ["Bastien"],
  },
];

test("a name matches whole words, ignoring case and accents", () => {
  expect(holdsName("Bastien comes", ["bastien"])).toBe(true);
  expect(holdsName("Sébastien comes", ["Bastien"])).toBe(false);
  expect(holdsName("Chez Odile ce soir", ["odile"])).toBe(true);
});

test("a name's sentence is the unit's own line holding it, who said it and where; a repeat read of an unchanged unit reads nothing", async () => {
  let held = [unit()];
  const read = spyOn(words, "unitLines").mockReturnValue({
    built: { messages: [], text: "", unit: unit() },
    lines: chat,
  });
  try {
    const [context] = [
      ...(await readNameContexts(wanted, people, held)).values(),
    ];
    expect(context?.said).toEqual({
      at: "2026-11-01T09:04:00.000Z",
      by: "Dana",
      channel: "whatsapp",
      text: "Bastien comes Thursday, are you in?",
      to: "Kitchen crew",
    });
    expect(context?.clips).toEqual([]);
    await readNameContexts(wanted, people, held);
    expect(read).toHaveBeenCalledTimes(1);
    // The unit changed (a new hash): read again.
    held = [unit({ hash: "h2" })];
    await readNameContexts(wanted, people, held);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    read.mockRestore();
  }
});

test("a spoken sentence carries its clip; a clip the voice server cannot give leaves the sentence, and a unit that cannot be read leaves no context", async () => {
  let held = [
    unit({ hash: "h3", key: "conv-1", source: "voice", title: "conv-1" }),
  ];
  const spoken = spyOn(unitWords, "spokenLines").mockResolvedValue(
    new Map([
      [
        "unit_000000000001",
        [turnOf(0, "unknown:speaker", "ask Bastien about the tiles")],
      ],
    ])
  );
  const clip = {
    at: "2026-11-01T09:00:00.000Z",
    audio: { end: 4, jobId: "job-1", start: 1 },
    text: "ask Bastien about the tiles",
    until: null,
    words: [[0, 300, 3]],
  };
  const clipRead = spyOn(voiceSpeakers, "readTurnClip");
  try {
    clipRead.mockResolvedValue(clip);
    spoken.mockResolvedValue(
      new Map([
        [
          "unit_000000000001",
          [
            {
              ...turnOf(0, "unknown:speaker", "ask Bastien about the tiles"),
              ref: "job-1:0@2026-11-01T09:00:00.000Z",
            },
          ],
        ],
      ])
    );
    const [withClip] = [
      ...(await readNameContexts(wanted, people, held)).values(),
    ];
    expect(withClip?.clips).toEqual([clip]);
    expect(withClip?.said.to).toBeNull();
    clipRead.mockRejectedValue(new Error("down"));
    held = [
      unit({ hash: "h4", key: "conv-1", source: "voice", title: "conv-1" }),
    ];
    const [noClip] = [
      ...(await readNameContexts(wanted, people, held)).values(),
    ];
    expect(noClip).toMatchObject({
      clips: [],
      said: { text: "ask Bastien about the tiles" },
    });
    spoken.mockRejectedValue(new Error("lifelog down"));
    held = [
      unit({ hash: "h5", key: "conv-1", source: "voice", title: "conv-1" }),
    ];
    expect((await readNameContexts(wanted, people, held)).size).toBe(0);
  } finally {
    spoken.mockRestore();
    clipRead.mockRestore();
  }
});

test("a spoken name-card clip strips internal ids from before and omits it when the preceding turn is deleted or cut", async () => {
  let held = [
    unit({
      hash: "h-before-1",
      key: "conv-b1",
      source: "voice",
      title: "conv-b1",
    }),
  ];
  const spoken = spyOn(unitWords, "spokenLines").mockResolvedValue(
    new Map([
      [
        "unit_000000000001",
        [
          {
            ...turnOf(1, "unknown:speaker", "ask Bastien about the tiles"),
            ref: "job-b1:1@2026-11-01T09:00:00.000Z",
          },
        ],
      ],
    ])
  );
  const clipRead = spyOn(voiceSpeakers, "readTurnClip").mockResolvedValue({
    at: "2026-11-01T09:00:05.000Z",
    audio: { end: 4, jobId: "job-b1", start: 1 },
    before: {
      at: "2026-11-01T09:00:00.000Z",
      jobId: "job-b1",
      personId: "vs-paul",
      text: "Paul says Bastien is coming",
      turnIndex: 0,
    },
    text: "ask Bastien about the tiles",
    until: null,
    words: [[0, 300, 3]],
  });
  const voiceNamesRead = spyOn(
    voiceSpeakers,
    "readVoiceNames"
  ).mockResolvedValue({ "vs-paul": "Paul" });
  try {
    const [kept] = [...(await readNameContexts(wanted, people, held)).values()];
    expect(kept?.clips[0]?.before).toEqual({
      by: "Paul",
      text: "Paul says Bastien is coming",
    });

    const deleteRow = (refs: string[], said: string) =>
      `${JSON.stringify({
        at: "2026-11-02T00:00:00Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs,
        said,
        schemaVersion: 1,
        shown: [],
        withSources: false,
      })}\n`;

    writeFileSync(
      CORRECTIONS,
      deleteRow(["job-b1:0"], "remove preceding turn")
    );
    held = [
      unit({
        hash: "h-before-2",
        key: "conv-b1",
        source: "voice",
        title: "conv-b1",
      }),
    ];
    const [omitted] = [
      ...(await readNameContexts(wanted, people, held)).values(),
    ];
    expect(omitted?.clips).toHaveLength(1);
    expect(omitted?.clips[0]?.before).toBeUndefined();

    // Deleting a frozen chapter unit covering `before` omits `before` while keeping the name-card clip,
    // and deleting an episode covering the clip's unit hides the clip itself.
    const day = localDate("2026-11-01T09:00:05.000Z");
    const unitFile = join(UNITS, `${day}.jsonl`);
    const episodeFile = join(EPISODES, `${day}.jsonl`);
    const chBeforeId = "unit_0000000000b1";
    const chClipId = "unit_0000000000b2";
    const epClipId = "ep_0000000000b2";
    mkdirSync(UNITS, { recursive: true });
    mkdirSync(EPISODES, { recursive: true });
    try {
      writeFileSync(
        unitFile,
        `${[
          JSON.stringify({
            date: day,
            end: "2026-11-01T09:00:02.000Z",
            hash: "aaaaaaaaaaaaaaaa",
            id: chBeforeId,
            key: "conv-b1",
            people: [],
            refs: ["job-b0:0@2026-11-01T08:59:00.000Z"],
            schemaVersion: 1,
            source: "voice",
            start: "2026-11-01T08:59:00.000Z",
            stats: { chars: 30, fromMe: 0, items: 1 },
            summary: "Before chapter",
            title: "Before chapter",
          }),
          JSON.stringify({
            date: day,
            end: "2026-11-01T09:05:00.000Z",
            hash: "bbbbbbbbbbbbbbbb",
            id: chClipId,
            key: "conv-b1",
            people: [],
            refs: ["job-b0:9@2026-11-01T09:00:03.000Z"],
            schemaVersion: 1,
            source: "voice",
            start: "2026-11-01T09:00:03.000Z",
            stats: { chars: 30, fromMe: 0, items: 1 },
            summary: "Clip chapter",
            title: "Clip chapter",
          }),
        ].join("\n")}\n`
      );
      writeFileSync(
        episodeFile,
        `${JSON.stringify({
          copies: [],
          day,
          end: null,
          id: epClipId,
          importance: 2,
          madeBy: {
            model: "test",
            prompt: "test.v1",
            run: "2026-11-01T23-00-00Z",
          },
          people: [],
          place: null,
          schemaVersion: 1,
          start: null,
          title: "Clip episode",
          units: [chClipId],
          what: "Clip episode summary",
          within: null,
        })}\n`
      );

      rmSync(CORRECTIONS, { force: true });
      writeFileSync(
        CORRECTIONS,
        deleteRow([chBeforeId], "delete chapter covering before")
      );
      held = [
        unit({
          hash: "h-before-3",
          key: "conv-b1",
          source: "voice",
          title: "conv-b1",
        }),
      ];
      const [chapterDeleted] = [
        ...(await readNameContexts(wanted, people, held)).values(),
      ];
      expect(chapterDeleted?.clips).toHaveLength(1);
      expect(chapterDeleted?.clips[0]?.before).toBeUndefined();

      rmSync(CORRECTIONS, { force: true });
      writeFileSync(
        CORRECTIONS,
        deleteRow([epClipId], "delete episode covering clip")
      );
      held = [
        unit({
          hash: "h-before-4",
          key: "conv-b1",
          source: "voice",
          title: "conv-b1",
        }),
      ];
      const [episodeDeleted] = [
        ...(await readNameContexts(wanted, people, held)).values(),
      ];
      expect(episodeDeleted?.clips).toEqual([]);
    } finally {
      rmSync(unitFile, { force: true });
      rmSync(episodeFile, { force: true });
    }
  } finally {
    rmSync(CORRECTIONS, { force: true });
    spoken.mockRestore();
    clipRead.mockRestore();
    voiceNamesRead.mockRestore();
  }
});

test("a name's card shows a line that holds the name, never the newest line when it does not; who it could be, the matters it rides on, its sentence's lines", () => {
  const held = line({
    date: "2026-10-01",
    id: "obs_000000000091",
    quote: "Bastien said he comes Thursday",
    speaker: "person:dana",
  });
  const newer = line({
    date: "2026-10-05",
    id: "obs_000000000092",
    quote: "The quote is ready",
  });
  const rows = [nameRow("Bastien", held.id), nameRow("bastien", newer.id)];
  const matter = {
    id: "matter_aaaaaaaaaaaa",
    lifecycle: "open" as const,
    name: "Kitchen quote",
    owedTo: [],
    projects: [] as string[],
    status: "moving" as const,
    steps: stepsOf(held.id),
    waitingOn: [],
    with: [],
  };
  const said = {
    at: "2026-10-01T09:00:00.000Z",
    by: "Dana",
    channel: "whatsapp" as const,
    text: "Bastien said he comes Thursday, are you in?",
    to: "Kitchen crew",
  };
  const base = inputs([held, newer], {
    matters: [matter],
    unresolved: rows,
  });
  // Without the unit read: the quote of the newest line that holds the name, not the newest line.
  const [plain] = requestsForOwnerOf(base);
  expect(plain).toMatchObject({
    question: 'Who is "Bastien / bastien"?',
    said: { by: "Dana", text: "Bastien said he comes Thursday" },
  });
  expect(plain?.context).toContain("> Bastien said he comes Thursday\n");
  expect(plain?.onMatters).toEqual([
    { id: "matter_aaaaaaaaaaaa", name: "Kitchen quote" },
  ]);
  // With it: the unit's own line, its neighbours, the clip, the people it could be with one line each.
  const clip = {
    at: said.at,
    audio: { end: 3, jobId: "job-9", start: 1 },
    text: said.text,
    until: null,
    words: [[0, 300, 7]],
  };
  const [read] = requestsForOwnerOf({
    ...base,
    nameContexts: new Map([
      [
        "bastien",
        {
          after: [{ ...said, by: "You", text: "Yes." }],
          before: [{ ...said, text: "Morning." }],
          clips: [clip],
          said,
        },
      ],
    ]),
    people: {
      ...base.people,
      candidatesFor: () => ["person:bastien"],
    },
  });
  expect(read).toMatchObject({
    clips: [clip],
    likelyPeople: [{ ref: "person:bastien" }],
    said,
  });
});

test("a name shows the observation's own sentence, not an earlier line that also names the person", async () => {
  const held = [unit({ hash: "h6" })];
  const read = spyOn(words, "unitLines").mockReturnValue({
    built: { messages: [], text: "", unit: unit({ hash: "h6" }) },
    lines: [
      turnOf(0, "unknown:Dana", "Bastien called earlier."),
      ...chat.slice(1),
    ],
  });
  try {
    const [context] = [
      ...(await readNameContexts(wanted, people, held)).values(),
    ];
    expect(context?.said.text).toBe("Bastien comes Thursday, are you in?");
  } finally {
    read.mockRestore();
  }
});

test("a name is asked only while the person matters: an exchange or 3 days; never a description (life#724)", () => {
  const seen = line({ quote: "Bastien passes by" });
  const groups = (rows: NameRow[], over: { spokeWithHim?: boolean } = {}) =>
    nameGroupsOf({
      hisUnitsOf: (units) => new Set(over.spokeWithHim === true ? units : []),
      kept: new Set([seen.id]),
      lines: [seen],
      people: { resolve: () => null },
      unresolved: rows,
    }).map((g: { key: string }) => g.key);
  const onDays = (
    name: string,
    days: string[],
    via: NameRow["via"] = "model"
  ) => days.map((date) => nameRow(name, seen.id, { date, via }));
  // Mentioned on 2 days: a name in passing; on 3: asked.
  expect(groups(onDays("Bastien", ["2026-10-01", "2026-10-02"]))).toEqual([]);
  expect(
    groups(onDays("Bastien", ["2026-10-01", "2026-10-02", "2026-10-05"]))
  ).toEqual(["bastien"]);
  // Once, but they wrote in a chat where he wrote too: asked; where he did not: not.
  const once = onDays("Bastien", ["2026-10-01"], "speaker");
  expect(groups(once, { spokeWithHim: true })).toEqual(["bastien"]);
  expect(groups(once)).toEqual([]);
  // A mention is never an exchange, even in a unit holding his words.
  expect(
    groups(onDays("Bastien", ["2026-10-01"]), { spokeWithHim: true })
  ).toEqual([]);
  // A description, however often: never asked.
  expect(
    groups(onDays("la nounou", ["2026-10-01", "2026-10-02", "2026-10-05"]))
  ).toEqual([]);
  // A lowercase handle that wrote to him is a name, not a description.
  expect(
    groups(onDays("bastien", ["2026-10-01"], "speaker"), {
      spokeWithHim: true,
    })
  ).toEqual(["bastien"]);
});

test("a spoken sentence whose turn he cut words in keeps its line and no clip: the clip would play the words as they were", async () => {
  const at = "2026-11-01T09:00:00.000Z";
  const said = {
    ...turnOf(0, "unknown:speaker", "ask Bastien about the tiles"),
    ref: `job-1:0@${at}`,
  };
  const spoken = spyOn(unitWords, "spokenLines").mockResolvedValue(
    new Map([["unit_000000000001", [said]]])
  );
  const clipRead = spyOn(voiceSpeakers, "readTurnClip");
  const clip = {
    at,
    audio: { end: 4, jobId: "job-1", start: 1 },
    text: "ask Bastien about the tiles",
    until: null,
    words: [[0, 300, 3]],
  };
  const correction = {
    at: "2026-11-24T09:00:00.000Z",
    cuts: [cutOf("job-1:0", said.text, 0, 3)],
    kind: "deleted",
    refs: [],
    said: "that goes",
    schemaVersion: 1,
    withSources: false,
  };
  const held = [unit({ hash: "h6", key: "conv-1", source: "voice" })];
  try {
    clipRead.mockResolvedValue(clip);
    writeFileSync(CORRECTIONS, `${JSON.stringify(correction)}\n`, {
      flag: "a",
    });
    const [cut] = [...(await readNameContexts(wanted, people, held)).values()];
    // Its line keeps the words it can show; its clip would play them all, so none is shown.
    expect(cut?.clips).toEqual([]);
    expect(clipRead).not.toHaveBeenCalled();
  } finally {
    spoken.mockRestore();
    clipRead.mockRestore();
    rmSync(CORRECTIONS, { force: true });
  }
});
