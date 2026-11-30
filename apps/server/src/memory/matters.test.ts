import { expect, spyOn, test } from "bun:test";
import type { Episode } from "../records/episode";
import type { MatterBatch } from "../records/matter";
import type { MatterStepNow, MatterView } from "./matter-read";
import {
  callsOf,
  type MatterWork,
  matterLines,
  matters,
  mattersNow,
  mattersShownOf,
  pendingOf,
  placedOf,
  readMatterRecords,
  readMatters,
  readMatterWork,
  type ShownEpisode,
  shownEpisodesOf,
} from "./matters";
import type { People } from "./who";

/** The matters prompt the code reads: only its lines are the grouping. */
const PROMPT_NOW = "memory-matters.v2";

const people = {
  contacts: [],
  corrections: [],
  inferred: [],
  refOf: (r: string) => r,
  truth: {
    areas: [{ id: "family", name: "Family" }],
    me: { text: "A shop owner." },
    people: [],
    projects: [{ id: "shop-fit-out", name: "Shop fit-out" }],
  },
} as unknown as People;

const observation = (n: number, type: string, text: string) => ({
  id: `obs_${String(n).padStart(12, "0")}`,
  text,
  type,
});
const pad = (n: number) => String(n).padStart(12, "0");
const episode = (
  day: string,
  title: string,
  what: string,
  unit: number,
  observations: ShownEpisode["observations"] = []
): ShownEpisode => ({
  day,
  id: `ep_${pad(unit)}`,
  observations,
  people: [{ name: "Gran", role: "with" }],
  title,
  units: [`unit_${pad(unit)}`],
  what,
});
const [f1, f2, f3, f4, f5, f6] = [
  observation(1, "to_do", "Get Gran's watch repaired"),
  observation(2, "event", "Gran says the strap broke last week"),
  observation(3, "event", "His partner suggests the shop on Elm Street"),
  observation(4, "event", "The shopkeeper says the repair takes ten days"),
  observation(5, "promise", "He will call the shop on Monday"),
  observation(6, "event", "Birthday dinner on Saturday"),
];
const week1 = [
  episode(
    "2026-10-02",
    "Gran's watch",
    "Gran asks for her watch to be mended.",
    1,
    [f1, f2]
  ),
  episode("2026-10-03", "Chat with partner", "They pick a shop.", 2, [f3]),
  episode("2026-10-04", "Dinner plans", "A birthday dinner.", 6, [f6]),
];
const week2 = [
  episode("2026-10-09", "Shop mail", "The shopkeeper answers.", 3, [f4]),
  episode("2026-10-12", "Promise", "A promise to call.", 4, [f5]),
];
const week3 = [
  episode(
    "2026-10-16",
    "Call to the shop",
    "He and his partner phone the shopkeeper, in French, about Gran's watch.",
    5
  ),
];
const unitId = (n: number) => `unit_${pad(n)}`;
const unit1 = unitId(1);
const unit2 = unitId(2);
const unit5 = unitId(5);
const unit6 = unitId(6);
const MINTED = /^matter_[0-9a-f]{12}$/;
const span = (from: string, to: string) => ({ from, to });

/** A span's work as the step reads it: what was offered already is left out. */
const workOf = (
  episodes: ShownEpisode[],
  from: string,
  to: string,
  todoItems: MatterWork["todoItems"] = []
): MatterWork => ({
  ...pendingOf(episodes, todoItems, mattersNow(readMatters()).offered),
  span: span(from, to),
});

test("an errand over three spans lands in one matter, the call's episode with no observation included", async () => {
  const models = await import("../models/llm");
  let minted = "";
  const shownOpen: string[][] = [];
  const replies = [
    // Span 1: a new matter; one step whose words are not in its record, one ref never shown, an area and a project not in his directory.
    () => ({
      matters: [
        {
          areas: ["nowhere"],
          id: "new-1",
          name: "Mend Gran's watch",
          projects: ["ghost", "shop-fit-out"],
          steps: [
            { quote: "get Gran's watch repaired", ref: f1.id },
            { quote: "strap broke last week", ref: f2.id },
            { quote: "the clock tower", ref: `ep_${pad(1)}` },
            { quote: "a shop", ref: "obs_ffffffffffff" },
            { quote: "shop on Elm Street", ref: f3.id },
          ],
        },
      ],
    }),
    (input: {
      shown: {
        areas: string[];
        id: string;
        openSteps: { text: string }[];
        projects: string[];
        status: string;
      }[];
    }) => {
      minted = input.shown[0]?.id ?? "";
      // The matter is shown with its own areas and projects, for the reply to keep, its status and its open steps.
      expect(input.shown[0]?.areas).toEqual([]);
      expect(input.shown[0]?.projects).toEqual(["shop-fit-out"]);
      expect(input.shown[0]?.status).toBe("open");
      return {
        matters: [
          {
            areas: ["family"],
            id: minted,
            name: "Mend Gran's watch",
            projects: ["shop-fit-out"],
            steps: [
              { quote: "repair takes ten days", ref: f4.id },
              { quote: "call the shop on Monday", ref: f5.id },
            ],
          },
        ],
      };
    },
    (input: { shown: { id: string; latest: { day: string }[] }[] }) => {
      // The third span sees the matter and the day of its newest step.
      expect(input.shown.map((m) => [m.id, m.latest.at(-1)?.day])).toEqual([
        [minted, "2026-10-12"],
      ]);
      return {
        matters: [
          {
            areas: ["family"],
            id: minted,
            name: "Mend Gran's watch for Gran",
            projects: ["shop-fit-out"],
            // The call is placed as its episode, and stored as the episode's unit.
            steps: [{ quote: "phone the shopkeeper", ref: `ep_${pad(5)}` }],
          },
        ],
      };
    },
    // A span ending 20 days after the matter's newest step still shows it (dormant, but inside `SHOWN_DAYS`).
    (input: { shown: { id: string }[] }) => {
      shownOpen.push(input.shown.map((m) => m.id));
      return { matters: [] };
    },
    // One ending 50 days after does not.
    (input: { shown: { id: string }[] }) => {
      shownOpen.push(input.shown.map((m) => m.id));
      return { matters: [] };
    },
  ];
  const DAYS = [
    "2026-10-02",
    "2026-10-02",
    "2026-10-03",
    "2026-10-09",
    "2026-10-12",
  ];
  // The records the matters read back: the observations placed, as they stand today.
  const who = await import("./who");
  const now = spyOn(who, "observationsNow").mockResolvedValue({
    all: [],
    observations: [f1, f2, f3, f4, f5].map((f, i) => ({
      area: null,
      at: `${DAYS[i]}T10:00:00.000Z`,
      date: DAYS[i],
      importance: 2,
      quote: f.text,
      source: { channel: "imessage" },
      speaker: "person:me",
      subjects: [],
      unit: unitId(i + 1),
      when: null,
      ...f,
    })),
    statusInputs: { retired: new Map() },
  } as never);
  const ask = spyOn(models, "askOnce").mockImplementation(((o: {
    input: never;
  }) => Promise.resolve(replies.shift()?.(o.input))) as never);
  try {
    await matters(
      workOf(week1, "2026-10-01", "2026-10-07"),
      people,
      await readMatterRecords(people)
    );
    const first = mattersNow(readMatters());
    expect(first.matters).toHaveLength(1);
    const [m1] = first.matters;
    // The id is minted by code; what is not in his directory, not shown or not found in its record is dropped.
    expect(m1?.id).toMatch(MINTED);
    expect(m1?.areas).toEqual([]);
    expect(m1?.projects).toEqual(["shop-fit-out"]);
    expect(m1?.steps.map((m) => m.ref)).toEqual([f1.id, f2.id, f3.id]);
    // Everything offered is known as asked, the unplaced dinner and the dropped unit included.
    expect([...first.offered].sort()).toEqual(
      [f1.id, f2.id, f3.id, f6.id, unit1, unit2, unit6].sort()
    );

    await matters(
      workOf(week2, "2026-10-08", "2026-10-14"),
      people,
      await readMatterRecords(people)
    );
    await matters(
      workOf(week3, "2026-10-15", "2026-10-21"),
      people,
      await readMatterRecords(people)
    );
    expect(ask).toHaveBeenCalledTimes(3);
    const [matter, ...rest] = mattersNow(readMatters()).matters;
    expect(rest).toEqual([]);
    expect(matter?.id).toBe(minted);
    expect(matter?.name).toBe("Mend Gran's watch for Gran");
    expect(matter?.areas).toEqual(["family"]);
    expect(matter?.steps.map((m) => m.ref)).toEqual([
      f1.id,
      f2.id,
      f3.id,
      f4.id,
      f5.id,
      unit5,
    ]);
    expect(matterLines()).toEqual([
      "Mend Gran's watch for Gran · areas family · projects shop-fit-out · 6 steps · newest 2026-10-16",
    ]);

    // A second run over the same spans asks nothing: the ones placed nowhere were asked once.
    const again = [
      workOf(week1, "2026-10-01", "2026-10-07"),
      workOf(week2, "2026-10-08", "2026-10-14"),
      workOf(week3, "2026-10-15", "2026-10-21"),
    ];
    expect(again.map((w) => callsOf(w))).toEqual([[], [], []]);
    await matters(
      again[0] as MatterWork,
      people,
      await readMatterRecords(people)
    );
    expect(ask).toHaveBeenCalledTimes(3);

    // The matter's newest step is 2026-10-16: an open matter stays offered for 45 days, however dormant.
    await matters(
      workOf(
        [episode("2026-11-04", "Later", "Something else.", 7)],
        "2026-10-29",
        "2026-11-05"
      ),
      people,
      await readMatterRecords(people)
    );
    await matters(
      workOf(
        [episode("2026-12-04", "Much later", "Something else.", 8)],
        "2026-11-29",
        "2026-12-05"
      ),
      people,
      await readMatterRecords(people)
    );
    expect(ask).toHaveBeenCalledTimes(5);
    expect(shownOpen).toEqual([[minted], []]);
  } finally {
    now.mockRestore();
    ask.mockRestore();
  }
});

test("a source that failed gives no work: a span is never placed from half a read", async () => {
  expect(
    await readMatterWork(span("2026-10-01", "2026-10-07"), people, ["mail"])
  ).toBeNull();
});

test("a matter is its latest name and the union of its steps, a later placement of a record winning", () => {
  const line = (
    at: string,
    id: string,
    name: string,
    refs: [string, string][],
    offered: string[] = []
  ): MatterBatch => ({
    at,
    madeBy: { engine: "claude", model: "m", prompt: PROMPT_NOW, run: "r" },
    matters: [
      {
        areas: [],
        id,
        name,
        projects: [],
        steps: refs.map(([ref, day]) => ({ day, quote: "q", ref })),
      },
    ],
    offered,
    schemaVersion: 1,
  });
  const a = "matter_aaaaaaaaaaaa";
  const b = "matter_bbbbbbbbbbbb";
  const now = mattersNow([
    line(
      "2026-10-05T10:00:00.000Z",
      a,
      "Old name",
      [
        ["r1", "2026-10-01"],
        ["r2", "2026-10-02"],
      ],
      ["r1", "r2", "r3"]
    ),
    line("2026-10-12T10:00:00.000Z", a, "New name", [["r4", "2026-10-11"]]),
    line("2026-10-13T10:00:00.000Z", b, "Other", [["r2", "2026-10-02"]]),
  ]);
  expect(
    now.matters.map((m) => [m.id, m.name, m.steps.map((x) => x.ref)])
  ).toEqual([
    [a, "New name", ["r1", "r4"]],
    [b, "Other", ["r2"]],
  ]);
  expect([...now.offered].sort()).toEqual(["r1", "r2", "r3"]);
  // A matter he deleted is no matter any more; its records stay as they were (a step deleted is not a matter deleted).
  const deleted = mattersNow(
    [
      line("2026-10-12T10:00:00.000Z", a, "New name", [["r4", "2026-10-11"]]),
      line("2026-10-13T10:00:00.000Z", b, "Other", [["r2", "2026-10-02"]]),
    ],
    new Set([a])
  );
  expect(deleted.matters.map((m) => m.id)).toEqual([b]);
});

test("the errand's small steps are shown: an observation rated 1, and a mail no episode holds as an episode of its own", () => {
  const ep = (
    id: number,
    day: string,
    units: string[],
    copies: string[] = []
  ) =>
    ({
      copies,
      day,
      end: null,
      id: `ep_${pad(id)}`,
      people: [],
      start: null,
      title: `Episode ${id}`,
      units,
      what: "",
    }) as unknown as Episode;
  const observationNow = (
    n: number,
    unit: number,
    date: string,
    importance: number
  ) => ({
    date,
    id: `obs_${pad(n)}`,
    importance,
    text: `observation ${n}`,
    type: "news",
    unit: unitId(unit),
  });
  const shown = shownEpisodesOf(
    span("2026-10-08", "2026-10-14"),
    [
      ep(1, "2026-10-09", [unitId(1), unitId(2)], [unitId(2)]),
      ep(2, "2026-10-20", [unitId(3)]),
    ],
    [
      observationNow(1, 1, "2026-10-09", 1), // the address, rated 1: shown
      observationNow(2, 1, "2026-10-09", 0), // rated 0: not shown
      observationNow(3, 9, "2026-10-11", 1), // the photos by mail, in no episode: an episode of its own
      observationNow(4, 8, "2026-10-30", 2), // in no episode, outside the span
    ],
    { nameOf: (r) => r, refOf: (r) => r }
  );
  expect(
    shown.map((e) => [e.id, e.title, e.units, e.observations.map((f) => f.id)])
  ).toEqual([
    [`ep_${pad(1)}`, "Episode 1", [unitId(1)], [`obs_${pad(1)}`]],
    [unitId(9), "", [unitId(9)], [`obs_${pad(3)}`]],
  ]);
});

test("matters v2: only the lines of the current prompt are the grouping; an older one's matters and offers count for nothing", () => {
  const batch = (prompt: string, id: string, ref: string): MatterBatch => ({
    at: "2026-10-05T10:00:00.000Z",
    madeBy: { engine: "claude", model: "m", prompt, run: "r" },
    matters: [
      {
        areas: [],
        id,
        name: id,
        projects: [],
        steps: [{ day: "2026-10-01", quote: "q", ref }],
      },
    ],
    offered: [ref],
    schemaVersion: 1,
  });
  const now = mattersNow([
    batch("memory-matters.v1", "matter_aaaaaaaaaaaa", "r1"),
    batch(PROMPT_NOW, "matter_bbbbbbbbbbbb", "r2"),
  ]);
  expect(now.matters.map((m) => m.id)).toEqual(["matter_bbbbbbbbbbbb"]);
  // What v1 was offered is due again for v2.
  expect([...now.offered]).toEqual(["r2"]);
});

test("matters v2: a call is shown open, done and full matters of the last 45 days; a full one takes no step", () => {
  const step = (day: string, text: string) =>
    ({
      at: `${day}T10:00:00Z`,
      day,
      kind: "to_do",
      quote: text,
      ref: text,
      text,
    }) as MatterStepNow;
  const view = (id: string, over: Partial<MatterView>) =>
    ({
      areas: [],
      id,
      lone: false,
      name: id,
      open: true,
      openSteps: [],
      owedTo: [],
      projects: [],
      status: "moving",
      steps: [step("2026-10-10", `${id} step`)],
      waitingOn: [],
      with: [],
      ...over,
    }) as MatterView;
  const big = Array.from({ length: 40 }, (_, i) => step("2026-10-10", `s${i}`));
  const shown = mattersShownOf(
    [
      view("open", { openSteps: [step("2026-10-10", "Send the plans")] }),
      view("done", { open: false, status: "done" }),
      view("big", { steps: big }),
      view("wide", { areas: ["a", "b", "c", "d"] }),
      view("edge", { areas: ["a", "b", "c"], steps: big.slice(1) }),
      view("old", { steps: [step("2026-08-01", "old")] }),
      view("lone", { lone: true }),
    ],
    "2026-10-20"
  );
  expect(shown.map((m) => [m.id, m.status])).toEqual([
    ["open", "open"],
    ["done", "done"],
    ["big", "full"],
    ["wide", "full"],
    ["edge", "open"],
  ]);
  expect(shown[0]?.openSteps).toEqual([
    { day: "2026-10-10", text: "Send the plans" },
  ]);
  expect(shown[2]?.latest).toHaveLength(2);
  // A reply into a matter it may not join (full, so left out of the joinable ones) is refused whole.
  const known = new Map([
    [
      "obs_000000000001",
      {
        day: "2026-10-12",
        refs: ["obs_000000000001"],
        texts: ["Book the inspection"],
      },
    ],
  ]);
  const { kept, refusedSteps } = placedOf(
    {
      matters: [
        {
          id: "big",
          name: "big",
          steps: [{ quote: "Book the inspection", ref: "obs_000000000001" }],
        },
      ],
    },
    known,
    new Map([["open", "open"]]),
    { areas: new Set(), projects: new Set() },
    () => "matter_cccccccccccc"
  );
  expect([kept, refusedSteps]).toEqual([[], 1]);
});

test("explicit follow-up closure has its own latest instant and is lifted by Reopen", async () => {
  const { id } = f1;
  const first = {
    at: "2026-11-01T10:00:00.000Z",
    kind: "outdated",
    observations: [id],
    schemaVersion: 1,
  };
  const close = {
    ...first,
    at: "2026-11-02T10:00:00.000Z",
    followupsClosed: [id],
    outcome: "dropped",
  };
  const reopen = {
    at: "2026-11-03T10:00:00.000Z",
    kind: "matter-reopened",
    matter: "matter_aaaaaaaaaaaa",
    schemaVersion: 1,
    steps: [id],
  };
  const read = async (corrections: unknown[]) =>
    (
      await readMatterRecords({
        ...people,
        corrections,
        truth: { ...people.truth, organizations: [] },
      } as People)
    ).followupsClosed.get(id);
  expect(await read([first])).toBeUndefined();
  expect(await read([first, close])).toEqual({ at: close.at, dropped: true });
  expect(await read([first, close, reopen])).toBeUndefined();
});
