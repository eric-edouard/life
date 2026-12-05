import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { AttentionSource } from "../records/attention";
import type { Episode } from "../records/episode";
import type { Correction } from "../records/observation";
import { citeUnitLines, readSourceAgain } from "./attention-reread";
import { type FreshRead, verifySources } from "./attention-state";
import { EPISODES_PROMPT } from "./episodes";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as findRefs from "./find-refs";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as memoryFiles from "./memory-files";
import { madeBy, unit } from "./record-fixtures";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as who from "./who";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as words from "./words";

afterEach(() => mock.restore());

const OBS = "obs_000000000077";
const EP = "ep_000000000077";
const U = "unit_000000000077";
const AT = "2026-11-21T01:08:00.000Z";

const indexed = (unitId: string | null) =>
  spyOn(findRefs, "findIndexedObservation").mockImplementation((id) =>
    unitId === null
      ? undefined
      : {
          channel: "voice",
          date: "2026-11-12",
          id,
          ref: "job7:1@2026-11-12T15:55:46.981Z",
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
  spyOn(words, "spokenLines").mockImplementation(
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

const checked = async (s: AttentionSource) => {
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

test("an observation he deleted, or with no unit, is not read", async () => {
  indexed(null);
  expect(await readSourceAgain({ at: AT, sourceRef: OBS })).toBeUndefined();
});

test("a recording the voice server can't serve now is unread, never a failed look", async () => {
  indexed(U);
  recording();
  spyOn(words, "spokenLines").mockImplementation(() =>
    Promise.reject(new Error("voice server: 503"))
  );
  expect(await readSourceAgain({ at: AT, sourceRef: OBS })).toBeUndefined();
});

// An episode as it stands (`episodesNow`): its latest day's line, verified by its id; gone when he deleted it, every
// unit of it, or said it is wrong.
test("an episode is read as it stands now, its latest line, gone with his deletions and corrections", async () => {
  const later = episode({ day: "2026-11-22", what: "Met Ana, agreed a plan." });
  onDays([episode(), later]);
  expect(await readSourceAgain({ at: AT, sourceRef: EP })).toEqual({
    text: "Night out with Ana. Met Ana, agreed a plan.",
    verifiedRecord: true,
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
    AttentionSource.parse({ at: AT, sourceRef: `life:${EP}` }).sourceRef
  ).toBe(EP);
});

// observer-cites-a-unit: the model opened a unit and closed on it by the unit's id; a unit is no stored source (units
// are rebuilt), so the guard refused a closure its quote proved. Such a source is cited as the unit's line its quote is
// in, that line read; with no such line it stays as given and is refused.
test("a source citing a unit it opened is cited as the unit's line its quote is in", async () => {
  const readUnit = async (req: { kind: "unit"; unitId: string }) => ({
    fresh: {
      "msg:line|7": { text: "Posted the signed forms by EMS today" },
      "msg:line|8": { text: "Thanks!" },
    },
    payload: "",
    request: req,
    status: "ok" as const,
  });
  const closing = (quote: string) => ({
    resolves: [
      {
        id: "matter_000000000001",
        sources: [{ at: AT, quote, sourceRef: U }],
      },
    ],
  });
  const readInRun = new Map<string, FreshRead>();
  const cited = await citeUnitLines(
    closing("Posted the signed forms by EMS"),
    readUnit,
    readInRun
  );
  const [write] = cited?.resolves ?? [];
  const [source] = (write as { sources: AttentionSource[] }).sources;
  expect(source?.sourceRef).toBe("msg:line|7");
  expect(verifySources([source as AttentionSource], readInRun).ok).toBe(true);

  const none = new Map<string, FreshRead>();
  const kept = await citeUnitLines(
    closing("The forms are still on the desk"),
    readUnit,
    none
  );
  expect(kept).toEqual(closing("The forms are still on the desk"));
  expect(none.size).toBe(0);

  // An item it was handed by its unit stays as given.
  const handed = new Map<string, FreshRead>([[U, { text: "the item" }]]);
  expect(
    await citeUnitLines(
      closing("Posted the signed forms by EMS"),
      readUnit,
      handed
    )
  ).toEqual(closing("Posted the signed forms by EMS"));
});
