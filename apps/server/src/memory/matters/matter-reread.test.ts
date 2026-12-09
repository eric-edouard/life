import { afterEach, expect, mock, spyOn, test } from "bun:test";
import type { Episode } from "../../records/episode";
import { MatterSource } from "../../records/matter-version";
import type { Correction } from "../../records/observation";
import { madeBy, unit } from "../../test-data/record-fixtures";
import { EPISODES_PROMPT } from "../episodes";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as findRefs from "../find-refs";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as memoryFiles from "../memory-files";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as messageById from "../message-by-id";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as unitWords from "../unit-words";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as who from "../who";
import {
  citeUnitLines,
  readSourceAgain,
  withoutLifeQuotes,
} from "./matter-reread";
import { verifySources } from "./matter-state";
import type { FreshRead } from "./matter-support";

afterEach(() => mock.restore());

const OBS = "obs_000000000077";
const EP = "ep_000000000077";
const U = "unit_000000000077";
const AT = "2026-11-21T01:08:00.000Z";

const indexed = (unitId: string | null, supersededBy: string | null = null) =>
  spyOn(findRefs, "findIndexedObservation").mockImplementation((id) =>
    unitId === null
      ? undefined
      : {
          channel: "voice",
          date: "2026-11-12",
          id,
          ref: "job7:1@2026-11-12T15:55:46.981Z",
          superseded_by: supersededBy,
          text: "Promised to pay for the dress",
          unit: unitId,
        }
  );

const recording = () => {
  spyOn(findRefs, "findUnit").mockImplementation(async () => ({
    found: true,
    kind: "unit",
    unit: unit({ id: U, source: "voice" }),
  }));
  spyOn(who, "readPeople").mockImplementation(async () => ({}) as never);
  spyOn(unitWords, "spokenLines").mockImplementation(
    async () =>
      new Map([
        [
          U,
          [
            {
              at: "2026-11-12T15:55:40.000Z",
              ref: "job7:0@2026-11-12T15:55:40.000Z",
              speaker: "person:ana",
              text: "Three days cost a thousand.",
            },
            {
              at: "2026-11-12T15:55:46.981Z",
              ref: "job7:1@2026-11-12T15:55:46.981Z",
              speaker: "person:me",
              text: "No, let me pay for it. Don't worry.",
            },
          ],
        ],
      ])
  );
};

const episode = (over: Partial<Episode> = {}): Episode => ({
  copies: [],
  day: "2026-11-21",
  end: null,
  id: EP,
  importance: 2,
  madeBy: { ...madeBy, prompt: EPISODES_PROMPT },
  people: [{ ref: "person:ana", role: "with" }],
  place: null,
  schemaVersion: 1,
  start: null,
  title: "Night out with Ana",
  units: [U],
  what: "Met Ana at the cafe.",
  within: null,
  ...over,
});

const onDays = (lines: Episode[], corrections: Correction[] = []) => {
  spyOn(memoryFiles, "readEpisodeFiles").mockImplementation(async () =>
    lines.map((line) => ({ day: line.day, line }))
  );
  spyOn(memoryFiles, "readCorrections").mockImplementation(() => corrections);
};

const checked = async (s: MatterSource) => {
  const fresh = await readSourceAgain(s);
  return verifySources([s], new Map(fresh ? [[s.sourceRef, fresh]] : [])).ok;
};

// observer-cites-what-it-searched: the model cites an observation it saw in a search. Read again through its unit's
// lines (a quote may run across them, a summary's cut "…" dropped), as text: a quote is needed, never its id alone.
test("an observation is read again through its unit's lines, as text its quote must be found in", async () => {
  indexed(U);
  recording();
  const quote = "Three days cost a thousand. No, let me pay for it…";
  expect(await checked({ at: AT, quote, sourceRef: OBS })).toBe(true);
  expect(await checked({ at: AT, sourceRef: OBS })).toBe(false);
  expect(await checked({ at: AT, quote: "Three…", sourceRef: OBS })).toBe(
    false
  );
  expect(await checked({ at: AT, quote: "…", sourceRef: OBS })).toBe(false);
  expect(
    await checked({ at: AT, quote: "Let me pay for the car", sourceRef: OBS })
  ).toBe(false);
});

// observer-cites-a-unit: a matter carried from the old store quotes an observation's own words; read as it stands, like
// an episode, they hold the quote; a retired one is read only through its unit's lines.
test("an observation that stands is read with its own words; a retired or outdated one without; a wrong one not at all", async () => {
  recording();
  const said = { at: AT, schemaVersion: 1 as const };
  const own = {
    at: AT,
    quote: "Promised to pay for the dress",
    sourceRef: OBS,
  };
  const line = { at: AT, quote: "No, let me pay for it.", sourceRef: OBS };
  onDays([]);
  indexed(U);
  expect(await checked(own)).toBe(true);
  indexed(U, "obs_000000000078");
  expect(await checked(own)).toBe(false);
  expect(await checked(line)).toBe(true);

  // His corrections apply at once, before the index is rebuilt.
  indexed(U);
  onDays([], [{ ...said, kind: "outdated", observations: [OBS] }]);
  expect(await checked(own)).toBe(false);
  expect(await checked(line)).toBe(true);
  onDays([], [{ ...said, kind: "wrong", observations: [OBS] }]);
  expect(await readSourceAgain(line)).toBeUndefined();
});

test("an observation he deleted, or with no unit, is not read", async () => {
  indexed(null);
  expect(await readSourceAgain({ at: AT, sourceRef: OBS })).toBeUndefined();
});

test("a recording the voice server can't serve now is unread, never a failed look", async () => {
  indexed(U);
  recording();
  spyOn(unitWords, "spokenLines").mockImplementation(() =>
    Promise.reject(new Error("voice server: 503"))
  );
  expect(await readSourceAgain({ at: AT, sourceRef: OBS })).toBeUndefined();
});

// Case mail-source-read-as-voice-turn: a mail's message id holds "@" (`<id@host>`), so a mail ref has both ":" and
// "@"; read as a voice turn it was never found, and every close citing mail was refused as unverified.
test("mail-source-read-as-voice-turn: a mail message is read from its source, never as a voice turn", async () => {
  const ref = "msg:gmail|gmail:a/CAN0x+fake@mail.gmail.com";
  const found = spyOn(messageById, "findMessage").mockImplementation(
    () =>
      ({
        event: { text: "Payment received, thanks" },
        found: true,
        kind: "message",
      }) as never
  );
  expect(await readSourceAgain({ at: AT, sourceRef: ref })).toEqual({
    text: "Payment received, thanks",
  });
  expect(found).toHaveBeenCalledTimes(1);
});

// An episode as it stands (`episodesNow`): its latest day's line, verified by its id; gone when he deleted it, every
// unit of it, or said it is wrong.
test("an episode is read as it stands now, its latest line, gone with his deletions and corrections", async () => {
  const later = episode({ day: "2026-11-22", what: "Met Ana, agreed a plan." });
  onDays([episode(), later]);
  expect(await readSourceAgain({ at: AT, sourceRef: EP })).toEqual({
    record: "derived" as const,
    summary: "Night out with Ana. Met Ana, agreed a plan.",
  });
  expect(await checked({ at: AT, sourceRef: EP })).toBe(true);

  const said = { at: AT, schemaVersion: 1 as const };
  onDays(
    [episode()],
    [
      {
        ...said,
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: [U],
        said: "delete that",
        shown: [],
        withSources: false,
      },
    ]
  );
  expect(await readSourceAgain({ at: AT, sourceRef: EP })).toBeUndefined();
  onDays([episode()], [{ ...said, kind: "wrong", observations: [EP] }]);
  expect(await readSourceAgain({ at: AT, sourceRef: EP })).toBeUndefined();
});

test("a card link's life: prefix never enters a stored source", () => {
  expect(
    MatterSource.parse({ at: AT, sourceRef: `life:${EP}` }).sourceRef
  ).toBe(EP);
});

// observer-cites-a-unit: the model closed on a unit by the unit's id, one it opened, saw in a search, or its matter
// carried from the old store with the unit's episode's words; a unit is no stored source (units are rebuilt), so the
// guard refused a closure its quote proved. Such a source is cited as the unit's line its quote is in (an opened unit
// from the run's reads, any other read once), else the unit's episode whose words hold it; with neither it stays as
// given and is refused.
test("a source citing a unit is cited as the unit's line or episode its quote is in", async () => {
  const lines = {
    "msg:line|7": { text: "Posted the signed forms by EMS today" },
    "msg:line|8": { text: "Thanks!" },
  };
  const opened = [
    {
      fresh: lines,
      request: { kind: "unit" as const, unitId: U },
      status: "ok" as const,
    },
  ];
  let unitReads = 0;
  const readUnit = (request: { kind: "unit"; unitId: string }) => {
    unitReads += 1;
    return Promise.resolve({ fresh: lines, request, status: "ok" as const });
  };
  onDays([episode({ what: "Met Ana and sent her the signed set by EMS." })]);
  const closing = (quote: string, sourceRef = U) => ({
    resolves: [
      {
        ending: "done" as const,
        id: "matter_000000000001",
        sources: [
          { at: AT, quote, sourceRef },
          { at: AT, quote, sourceRef },
        ],
      },
    ],
    upserts: [],
  });
  const citedOf = async (
    turn: ReturnType<typeof closing>,
    reads: typeof opened | [],
    readInRun = new Map<string, FreshRead>()
  ) => {
    const cited = await citeUnitLines(turn, reads, readUnit, readInRun);
    const [write] = cited.resolves;
    const { sources } = write as (typeof turn.resolves)[number];
    return {
      readInRun,
      refs: sources.map((x) => x.sourceRef),
      verified: verifySources(sources, readInRun).ok,
    };
  };

  const fromRun = await citedOf(
    closing("Posted the signed forms by EMS"),
    opened
  );
  expect(fromRun).toMatchObject({
    refs: ["msg:line|7", "msg:line|7"],
    verified: true,
  });
  expect(unitReads).toBe(0);

  // Seen only in a search (a card link's life: is gone once parsed): read once.
  const searched = await citedOf(closing("Posted the signed forms by EMS"), []);
  expect(searched.refs).toEqual(["msg:line|7", "msg:line|7"]);
  expect(unitReads).toBe(1);

  // Its episode's words: cited as the episode.
  const carried = await citedOf(
    closing("sent her the signed set by EMS"),
    opened
  );
  expect(carried).toMatchObject({ refs: [EP, EP], verified: true });

  const kept = await citedOf(
    closing("The forms are still on the desk"),
    opened
  );
  expect(kept).toMatchObject({ refs: [U, U], verified: false });

  // An item it was handed by its unit stays as given.
  const handed = await citedOf(
    closing("Posted the signed forms by EMS"),
    opened,
    new Map([[U, { text: "the item" }]])
  );
  expect(handed.refs).toEqual([U, U]);

  // A handed unit is never read again.
  const readsBefore = unitReads;
  await citedOf(
    closing("Posted the signed forms by EMS"),
    [],
    new Map([[U, { text: "the item" }]])
  );
  expect(unitReads).toBe(readsBefore);
});

// Regression case observer-quotes-their-words: a closure quoted an episode's summary, stored as if someone had said it.
// A quote found only in Life's summary (an episode's, an observation's text) still proves the read, then is dropped: the
// source rests on its record by id; a quote in someone's own words is kept.
test("a quote found only in Life's summary is dropped, its source resting on the record; their own words are kept", () => {
  const readInRun = new Map<string, FreshRead>([
    [
      EP,
      {
        record: "derived" as const,
        summary: "Night out with Ana. Met Ana, agreed a plan.",
      },
    ],
    [
      OBS,
      {
        summary: "Promised to pay for the dress",
        text: "No, let me pay for it.",
      },
    ],
  ]);
  const sources = [
    { at: AT, quote: "Met Ana, agreed a plan", sourceRef: EP },
    { at: AT, quote: "Promised to pay for the dress", sourceRef: OBS },
  ];
  expect(verifySources(sources, readInRun).ok).toBe(true);
  const writes = withoutLifeQuotes(
    {
      resolves: [{ ending: "done", id: "matter_000000000001", sources }],
      upserts: [],
    },
    readInRun
  );
  const [kept] = writes.resolves;
  expect(kept?.sources).toEqual([
    { at: AT, sourceRef: EP },
    { at: AT, sourceRef: OBS },
  ]);
  expect(verifySources(kept?.sources ?? [], readInRun).ok).toBe(true);
  const own = { at: AT, quote: "No, let me pay for it.", sourceRef: OBS };
  expect(
    withoutLifeQuotes(
      {
        resolves: [
          { ending: "done", id: "matter_000000000001", sources: [own] },
        ],
        upserts: [],
      },
      readInRun
    ).resolves[0]?.sources
  ).toEqual([own]);
});
