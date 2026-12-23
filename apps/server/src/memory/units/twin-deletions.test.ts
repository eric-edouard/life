import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { SECOND } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { settings, setSettings } from "../../core/settings";
import { Correction } from "../../records/correction";
import { Observation } from "../../records/observation";
import { unit } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore, WATCH } from "../../voice-server/voice-store";
import { turnsBetween } from "../../voice-server/voice-turns";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import { cutOf, deletionsOf, isDeleted } from "../corrections/deletions";
import { deleteFromMemory } from "../delete-from-memory";
import { loadTruth } from "../identity/read-truth";
import { isVoiceTurnDeleted } from "../index/voice-deletion-scope";
import { shownClipsOf } from "../needs-owner/voice-owner-requests";
import { shownVoiceHitsOf } from "../search/search";
import { CORRECTIONS, OBSERVATIONS, UNITS } from "../store/memory-paths";
import { voiceUnits } from "./gather";
import { readUnitDays } from "./read-units";
import { turnsWithDeletedTwin } from "./twin-deletions";
import { voiceUnitId } from "./unit-ids";
import { readRequiredTranscript, spokenLines } from "./unit-words";
import { writeUnits } from "./unit-writer";

// A call the computer and the Pendant both heard (made up): what he deleted of one copy never comes back with the other.

const DAY = "2026-10-23";
const iso = (s: number) =>
  new Date(Date.parse(`${DAY}T10:00:00.000Z`) + s * SECOND).toISOString();
const SECRET = "The code of the door is blue heron.";
const before = settings().sources;

const heard = (
  source: string,
  job: string,
  c: string,
  turns: [number, number][],
  isOwner: boolean
) => {
  const store = openStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation(c, { endAt: iso(60), startAt: iso(0) })],
      jobs: [
        {
          captureEnd: iso(60),
          captureStart: iso(0),
          endedOnSilence: true,
          firstPage: 0,
          id: job,
          lastPage: 59,
          sourceId: source,
          state: "completed",
        },
      ],
      turns: turns.map(([from, to], i) => ({
        ...turnFixture(i, iso(from), null, null, c, isOwner),
        endAt: iso(to),
        jobId: job,
      })),
    }),
    iso(62)
  );
  voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
  store.close();
};
const pendantHeard = () => {
  heard("pendant-1", "jp", "pendant", [[11, 16]], true);
};
/** The same words a second earlier, by a voice nobody recognized yet; then others, long after. */
const computerHeard = () => {
  heard(
    "computer:desk",
    "jm",
    "mac",
    [
      [10, 15],
      [40, 45],
    ],
    false
  );
};

afterEach(() => {
  setSettings({ sources: before });
  rmSync(CORRECTIONS, { force: true });
  for (const dir of [WATCH, UNITS, OBSERVATIONS]) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const timed = (text: string) => ({
  captureTiming: { at: iso(10), text, words: [[0, 900, text.length]] },
  speakerId: null,
  text,
});
const server = () =>
  voiceServer({
    "/transcription-jobs/jm/transcript": () => ({
      turns: [timed(SECRET), timed("See you on Friday.")],
    }),
    "/transcription-jobs/jp/transcript": () => ({ turns: [timed(SECRET)] }),
  });
const deleted = (what: Record<string, unknown>) => {
  appendJsonl(CORRECTIONS, Correction, [
    Correction.parse({
      at: iso(120),
      kind: "deleted",
      said: "delete it",
      schemaVersion: 1,
      withSources: false,
      ...what,
    }),
  ]);
};

for (const [name, what] of [
  ["the turn", { refs: ["jp:0"] }],
  ["words inside it", { cuts: [cutOf("jp:0", SECRET, 24, 34)] }],
  ["its unit", { refs: [voiceUnitId("pendant", DAY)] }],
] as const) {
  test(`the Pendant first, he deletes ${name}, then the computer: the words stay gone, the rest of the call is read`, async () => {
    const voice = server();
    setSettings({ sources: ["voice"] });
    try {
      pendantHeard();
      deleted(what);
      computerHeard();
      const call = unit({
        date: DAY,
        end: iso(60),
        id: "unit_0000000000cc",
        key: "mac",
        start: iso(0),
      });
      const truth = await loadTruth();
      // What the unit's text and extraction are made of.
      const lines = await spokenLines([call], () => null, truth);
      expect(lines.get(call.id)?.map((l) => l.text)).toEqual([
        expect.stringContaining("See you on Friday."),
      ]);
      const [first] = await readRequiredTranscript("jm", true);
      expect(first?.text).toBe("");
      expect(first?.captureTiming?.text).toBe("");
      // The voice server's passages hold the words as they were.
      const hits = [0, 1].map((i) => ({
        firstTurn: i,
        jobId: "jm",
        lastTurn: i,
      }));
      expect(
        shownVoiceHitsOf(hits, deletionsNow()).map((h) => h.firstTurn)
      ).toEqual([1]);
    } finally {
      voice.close();
    }
  });
}

test("he deletes the computer's copy: the Pendant's goes with it; nothing deleted, nothing blanked", async () => {
  const voice = server();
  try {
    pendantHeard();
    computerHeard();
    expect((await readRequiredTranscript("jp"))[0]?.text).toBe(SECRET);
    deleted({ refs: ["jm:0"] });
    expect((await readRequiredTranscript("jp"))[0]?.text).toBe("");
  } finally {
    voice.close();
  }
});

test("a voice card neither shows nor plays the computer's copy of what he deleted, though its voice is unknown", () => {
  const clip = (turnIndex: number) => ({
    at: iso(turnIndex === 0 ? 10 : 40),
    audio: { end: 15, jobId: "jm", start: 10 },
    conversationId: "mac",
    jobId: "jm",
    text: SECRET,
    turnIndex,
    until: null,
    words: [],
  });
  const card: Parameters<typeof shownClipsOf>[0] = {
    clips: [clip(0), { ...clip(0), audio: null }],
    evidence: [{ at: iso(10), conversationId: "mac", text: SECRET }],
    voices: [{ conversationId: "mac", jobId: "jm", speakerLabel: "A" }],
  };
  pendantHeard();
  computerHeard();
  const shown = () => {
    const { clips, evidence } = shownClipsOf(card);
    return [clips.length, evidence.length];
  };
  expect(shown()).toEqual([2, 1]);
  deleted({ refs: ["jp:0"] });
  expect(shown()).toEqual([0, 0]);
  // A clip asked about alone, and one whose recording came after the last answer.
  const d = deletionsNow();
  const isGoneNow = (jobId: string) =>
    isVoiceTurnDeleted({ jobId, turnIndex: 0 }, d);
  expect([isGoneNow("jm"), isGoneNow("late")]).toEqual([true, false]);
  heard("computer:laptop", "late", "late", [[12, 14]], false);
  expect(isGoneNow("late")).toBe(true);
});

test("a turn only near the deleted one goes when nothing of its recording overlaps it, stays when something does", () => {
  heard("pendant-1", "jp", "pendant", [[11, 16]], true);
  heard("computer:desk", "jm", "mac", [[17, 20]], false);
  deleted({ refs: ["jp:0"] });
  const gone = () => [...turnsWithDeletedTwin(["jm"], deletionsNow()).keys()];
  expect(gone()).toEqual(["jm:0"]);
  heard(
    "computer:desk",
    "jm",
    "mac",
    [
      [17, 20],
      [12, 16],
    ],
    false
  );
  expect(gone()).toEqual(["jm:1"]);
});

const host = { addOnShownDerivedOf: () => Promise.resolve([]) };
const builtHash = async (id: string) => {
  const truth = await loadTruth();
  const store = openStore();
  try {
    const { built } = await voiceUnits(store, new Date(0), truth);
    return built.find((b) => b.unit.id === id)?.unit.hash;
  } finally {
    store.close();
  }
};
const fact = (
  id: string,
  of: string,
  ref: string,
  unitHash = "cccccccccccccccc"
) =>
  Observation.parse({
    area: null,
    at: iso(10),
    confidence: 1,
    date: DAY,
    id,
    importance: 2,
    // By default read before the unit's last hash: only its own id can hide it.
    madeBy: { engine: "claude", model: "m", prompt: "p", run: "r", unitHash },
    quote: "blue heron",
    schemaVersion: 1,
    source: { channel: "voice", ref },
    speaker: "person:me",
    subjects: [],
    text: "The door's code is blue heron.",
    type: "to_do",
    tz: "Europe/Berlin",
    unit: of,
    validFrom: null,
    validTo: null,
    when: null,
  });
const isFactDeleted = (o: Observation) =>
  isDeleted(
    {
      channel: "voice",
      id: o.id,
      ref: o.source.ref,
      unit: o.unit,
      unitHash: o.madeBy.unitHash,
    },
    deletionsOf(readCorrections())
  );

for (const [name, refs] of [
  ["a turn", [`jp:0@${iso(11)}`]],
  ["a whole conversation", [voiceUnitId("pendant", DAY)]],
] as const) {
  test(`he deletes ${name}: what was read from the other copy goes too, counted in the preview, its day read again`, async () => {
    const voice = server();
    setSettings({ sources: ["voice"] });
    try {
      pendantHeard();
      computerHeard();
      const mac = voiceUnitId("mac", DAY);
      const hashBefore = await builtHash(mac);
      const at = {
        date: DAY,
        end: iso(60),
        source: "voice" as const,
        start: iso(0),
      };
      await writeUnits(
        [DAY],
        [
          unit({
            ...at,
            hash: "aaaaaaaaaaaaaaaa",
            id: voiceUnitId("pendant", DAY),
            key: "pendant",
            refs: [`jp:0@${iso(11)}`],
          }),
          unit({
            ...at,
            hash: hashBefore ?? "",
            id: mac,
            key: "mac",
            refs: [`jm:0@${iso(10)}`, `jm:1@${iso(40)}`],
          }),
        ]
      );
      const facts = [
        fact("obs_00000000000a", mac, `jm:0@${iso(10)}`),
        fact("obs_00000000000b", mac, `jm:1@${iso(40)}`),
      ];
      mkdirSync(OBSERVATIONS, { recursive: true });
      appendJsonl(join(OBSERVATIONS, "2026-10.jsonl"), Observation, facts);
      const ask = { refs: [...refs], said: "that goes" };
      const preview = await deleteFromMemory(ask, host);
      if (!("askAgain" in preview)) {
        throw new Error("expected a preview");
      }
      expect(preview.reaches.facts).toContain("obs_00000000000a");
      expect(preview.reaches.units).toContain(mac);
      await deleteFromMemory({ ...ask, confirm: preview.confirm }, host);
      const line = readCorrections().find((c) => c.kind === "deleted");
      // The copy's turn is never named: its times would reach a third recording's.
      expect(line).toMatchObject({ refs: [...refs, "obs_00000000000a"] });
      const d = deletionsOf(readCorrections());
      expect(facts.map(isFactDeleted)).toEqual([true, false]);
      // Read again under a hash of its own, so what is read from the rest of the call shows.
      expect(d.oldHashes.has(hashBefore ?? "")).toBe(true);
      const now = readUnitDays([DAY]).find((u) => u.id === mac)?.hash ?? "";
      expect(now).toBe((await builtHash(mac)) ?? "none");
      expect(d.oldHashes.has(now)).toBe(false);
    } finally {
      voice.close();
    }
  });
}

for (const [name, named] of [
  ["the computer's line, whose copy was hidden already", `jm:0@${iso(10)}`],
  ["the hidden line itself", `jp:0@${iso(11)}`],
] as const) {
  test(`he deletes ${name}: the other facts of its unit, which stays as it is, stay`, async () => {
    const voice = server();
    setSettings({ sources: ["voice"] });
    try {
      heard(
        "pendant-1",
        "jp",
        "pendant",
        [
          [11, 16],
          [50, 55],
        ],
        false
      );
      computerHeard();
      const id = voiceUnitId("pendant", DAY);
      const hash = (await builtHash(id)) ?? "";
      await writeUnits(
        [DAY],
        [
          unit({
            date: DAY,
            end: iso(60),
            hash,
            id,
            key: "pendant",
            // Its ends as an earlier reading left them: the copy itself is one.
            refs: [`jp:0@${iso(11)}`, `jp:1@${iso(50)}`],
            source: "voice",
            start: iso(0),
          }),
        ]
      );
      const facts = [
        fact("obs_00000000000a", id, `jp:0@${iso(11)}`, hash),
        fact("obs_00000000000b", id, `jp:1@${iso(50)}`, hash),
      ];
      mkdirSync(OBSERVATIONS, { recursive: true });
      appendJsonl(join(OBSERVATIONS, "2026-10.jsonl"), Observation, facts);
      const ask = { refs: [named], said: "that goes" };
      const preview = await deleteFromMemory(ask, host);
      if (!("askAgain" in preview)) {
        throw new Error("expected a preview");
      }
      expect(preview.reaches.facts).toEqual(["obs_00000000000a"]);
      await deleteFromMemory({ ...ask, confirm: preview.confirm }, host);
      expect(await builtHash(id)).toBe(hash);
      expect(facts.map(isFactDeleted)).toEqual([true, false]);
    } finally {
      voice.close();
    }
  });
}

test("he cuts words twice in one turn: what was read of the copy's unit after the first cut stays", async () => {
  const voice = server();
  setSettings({ sources: ["voice"] });
  try {
    pendantHeard();
    computerHeard();
    const at = {
      date: DAY,
      end: iso(60),
      source: "voice" as const,
      start: iso(0),
    };
    const mac = voiceUnitId("mac", DAY);
    await writeUnits(
      [DAY],
      [
        unit({
          ...at,
          hash: (await builtHash(voiceUnitId("pendant", DAY))) ?? "",
          id: voiceUnitId("pendant", DAY),
          key: "pendant",
          refs: [`jp:0@${iso(11)}`],
        }),
        unit({
          ...at,
          hash: (await builtHash(mac)) ?? "",
          id: mac,
          key: "mac",
          refs: [`jm:0@${iso(10)}`, `jm:1@${iso(40)}`],
        }),
      ]
    );
    const cut = async (quote: string) => {
      const ask = {
        cuts: [{ quote, ref: `jp:0@${iso(11)}` }],
        refs: [],
        said: "those words go",
      };
      const preview = await deleteFromMemory(ask, host);
      if (!("askAgain" in preview)) {
        throw new Error("expected a preview");
      }
      await deleteFromMemory({ ...ask, confirm: preview.confirm }, host);
    };
    const old = (await builtHash(mac)) ?? "";
    await cut("blue heron");
    const hash = readUnitDays([DAY]).find((u) => u.id === mac)?.hash ?? "";
    expect(deletionsOf(readCorrections()).oldHashes.has(old)).toBe(true);
    const friday = fact("obs_00000000000b", mac, `jm:1@${iso(40)}`, hash);
    mkdirSync(OBSERVATIONS, { recursive: true });
    appendJsonl(join(OBSERVATIONS, "2026-10.jsonl"), Observation, [friday]);
    await cut("The code of");
    expect(await builtHash(mac)).toBe(hash);
    expect(isFactDeleted(friday)).toBe(false);
  } finally {
    voice.close();
  }
});

test("a split-second touch is not the copy: the words said right after are", () => {
  heard("pendant-1", "jp", "pendant", [[10, 11]], true);
  heard(
    "computer:desk",
    "jm",
    "mac",
    [
      [9.5, 10.2],
      [11.2, 12.2],
      [20, 21],
    ],
    false
  );
  deleted({ refs: ["jp:0"] });
  const gone = () => [...turnsWithDeletedTwin(["jm"], deletionsNow()).keys()];
  // Nothing shares half with it, so neither near turn can be told from the copy: both go, and nothing further.
  expect(gone().sort()).toEqual(["jm:0", "jm:1"]);
});

test("a merged line holding seconds of the deleted one goes too, though it shares less than half; hiding is as before", () => {
  heard(
    "computer:desk",
    "jm",
    "mac",
    [
      [0, 10],
      [10.5, 13],
      [13.5, 16],
    ],
    false
  );
  heard(
    "pendant-1",
    "jp",
    "pendant",
    [
      [0, 6],
      [6, 16],
    ],
    false
  );
  const store = openStore();
  try {
    expect(turnsBetween(store, "pendant").map((t) => t.turnIndex)).toEqual([1]);
  } finally {
    store.close();
  }
  deleted({ refs: ["jm:0"] });
  expect(
    [...turnsWithDeletedTwin(["jp"], deletionsNow()).keys()].sort()
  ).toEqual(["jp:0", "jp:1"]);
});
