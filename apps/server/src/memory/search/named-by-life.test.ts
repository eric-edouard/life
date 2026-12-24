import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { setSettings, settings } from "../../core/settings";
import type { Episode } from "../../records/episode";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore, storeFiles } from "../../voice-server/voice-store";
import { TRUTH } from "../identity/read-truth";
import { readFetch } from "../lookups/words";
import { READS } from "../people/read-replies";
import { storeReply } from "../people/store-reply";
import { readDayParts } from "../reads/read-day";
import { READ_REPLIES } from "../store/memory-paths";
import { readIndex } from "../store/read-index";
import { localDate } from "../time/zone-store";
import { unnamedTurnKey } from "../units/voice-units";
import { episodeLine, unitLine } from "./index-rows";
import { reindex } from "./index-writer";
import { lifeNamesOfTurns, namedByLife } from "./named-by-life";

// Made-up people and a made-up recording of three unnamed turns: turn 0 guessed `sure`, turn 1 too but answered "no
// one I know", turn 2 the same voice, uncited.

const at = (m: number) => `2026-10-10T10:0${m}:00.000Z`;
const ref = (n: number) => `job-1:${n}@${at(n)}`;
const unnamed = (n: number, isNoOne = false) => {
  const turn = turnFixture(n, at(n), null, null);
  return { ...turn, speaker: { ...turn.speaker, isNoOne, label: "speaker_0" } };
};
let run = 0;
const guess = (confidence: string, lines: number[], when: string) => {
  run += 1;
  storeReply(
    {
      at: when,
      madeBy: {
        engine: "codex",
        model: "test",
        prompt: READS.voice_naming.prompt,
        run: `named-${run}`,
      },
      messages: [0, 1, 2].map((n) => unnamedTurnKey(ref(n), "speaker_0")),
      promptDigest: "0123456789abcdef",
      read: "voice_naming",
      reply: {
        voices: [{ confidence, lines, person: "person:test-ana", voice: "V1" }],
      },
      schemaVersion: 1,
      starts: [0],
    },
    at(0)
  );
};
const rows = () =>
  readIndex((db) =>
    db
      .query<{ ref: string; person: string; by_life: number }, []>(
        "select ref, person, by_life from life_named_turns order by ref"
      )
      .all()
  );

const PEOPLE = join(TRUTH, "people.yaml");
let peopleBefore: string | undefined;
let server: ReturnType<typeof voiceServer>;
const shownBefore = settings().voiceGuessesShown;

beforeAll(() => {
  mkdirSync(dirname(PEOPLE), { recursive: true });
  try {
    peopleBefore = readFileSync(PEOPLE, "utf8");
  } catch {
    peopleBefore = undefined;
  }
  writeFileSync(
    PEOPLE,
    "schemaVersion: 1\npeople:\n  - id: me\n    name: Test Owner\n  - id: test-ana\n    name: Test Ana\n"
  );
  server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: ["Allo", "Salut", "Oui"].map((text) => ({
        speakerId: "speaker_0",
        text,
      })),
    }),
  });
  const store = openStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1")],
      turns: [unnamed(0), unnamed(1, true), unnamed(2)],
    })
  );
  voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
  setSettings({ voiceGuessesShown: true });
});

afterAll(() => {
  setSettings({ voiceGuessesShown: shownBefore ?? null });
  if (peopleBefore !== undefined) {
    writeFileSync(PEOPLE, peopleBefore);
  }
  rmSync(READ_REPLIES, { force: true, recursive: true });
  // Other test files expect no voice store.
  const { cursor, file } = storeFiles();
  for (const path of [cursor, file, `${file}-wal`, `${file}-shm`]) {
    rmSync(path, { force: true });
  }
  server.close();
});

test("a sure voice name is kept for its turn, marked, and shows only where a door asks", async () => {
  guess("sure", [0, 1], "2026-10-11T00:00:00.000Z");
  await reindex();
  // Never the turn he answered "no one I know".
  expect(rows()).toEqual([
    { by_life: 1, person: "person:test-ana", ref: ref(0) },
    { by_life: 1, person: "person:test-ana", ref: ref(2) },
  ]);
  const seen = await readFetch("c1", 0, 10, undefined, { withLifeNames: true });
  expect(seen).toContain("Test Ana (named by Life): Allo");
  expect(seen).toContain("unknown:speaker_0: Salut");
  // A model's read: no name, no guess.
  const plain = await readFetch("c1", 0, 10);
  expect(plain).not.toContain("named by Life");
  const day = JSON.stringify(await readDayParts(localDate(at(0))));
  expect(day).not.toContain("named by Life");
  expect(
    readIndex((db) => namedByLife(db, "person:test-ana").units)
  ).toHaveLength(1);
});

test("his answer wins in `fetch` before the next index pass", async () => {
  let page = 1;
  const answered = (turn: ReturnType<typeof unnamed>) => {
    page += 1;
    const store = openStore();
    apply(store, pageFixture({ cursor: String(page), turns: [turn] }));
  };
  const read = () => readFetch("c1", 0, 10, undefined, { withLifeNames: true });
  answered(unnamed(0, true));
  expect(await read()).toContain("unknown:speaker_0: Allo");
  const paul = unnamed(2);
  answered({
    ...paul,
    speaker: { ...paul.speaker, personName: "Test Paul" },
  });
  expect(await read()).toContain("Test Paul: Oui");
  // Back to nobody, for the next test.
  answered(unnamed(0));
  answered(unnamed(2));
});

test("hidden voice and a day with no door show no name", async () => {
  const before = settings().memory;
  try {
    setSettings({ memory: { hiddenSources: ["voice"] } });
    expect(readIndex((db) => lifeNamesOfTurns(db, [ref(0)]).size)).toBe(0);
  } finally {
    setSettings({ memory: before ?? null });
  }
  expect(readIndex((db) => lifeNamesOfTurns(db, [ref(0)]).size)).toBe(1);
  // A unit's and an episode's line, named.
  const unit =
    readIndex((db) => namedByLife(db, "person:test-ana").units[0]) ?? "";
  const named = new Map([
    [unit, [{ byLife: true, person: "person:test-ana" }]],
  ]);
  const row = {
    date: "2026-10-10",
    id: unit,
    source: "voice",
    title: "Talk",
    topics: "",
  } as const;
  expect(unitLine(row, named)).toContain("(with test-ana (named by Life))");
  const episode: Episode = {
    copies: [],
    day: "2026-10-10",
    end: null,
    id: unit,
    importance: 1,
    madeBy: { engine: "codex", model: "test", prompt: "test", run: "episode" },
    people: [],
    place: null,
    schemaVersion: 1,
    start: null,
    title: "Talk",
    units: [unit],
    what: "",
    within: null,
  };
  expect(episodeLine(episode, named)).toContain(
    "(with test-ana (named by Life))"
  );
  // Idle: nothing moved, nothing written again.
  expect(await reindex()).toBe(false);
});

test("a newer guess that is not sure takes the name back", async () => {
  guess("likely", [0], "2026-10-12T00:00:00.000Z");
  await reindex();
  expect(rows()).toEqual([]);
  expect(readIndex((db) => lifeNamesOfTurns(db, [ref(0)]).size)).toBe(0);
});
