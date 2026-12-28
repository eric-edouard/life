import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { clock, MIN } from "../../core/clock";
import * as models from "../../models/llm";
import * as corrections from "../corrections/corrections";
import type { PersonNowInput } from "./person-now-pass";
import {
  checkedPersonNow,
  PERSON_NOW_DIR,
  personNowHashOf,
  readPersonNow,
  writePersonNow,
} from "./person-now-pass";

// The pass's own rules, over made-up people and a stubbed model.

const ANA = "person:test-ana";
const BEN = "person:test-ben";
const UNDER = {
  addOns: [],
  hiddenSources: [],
  projects: [],
  situationPrompt: "memory-situation.v6",
};
const inputOf = (markdown: string): PersonNowInput => ({
  kind: "person",
  name: "Test Ana",
  shownUnder: UNDER,
  texts: [
    {
      label: "situation",
      passages: [{ cites: ["ep_111222333444"], markdown }],
    },
  ],
});
const TEXT = "Ana owes you €1,250 for the stall, due 12 March 2027.";
const said = (more: object = {}) => ({
  headline: "The stall is nearly yours",
  lately: [],
  rows: [],
  text: "She owes you €1,250.",
  ...more,
});
const fileOf = (ref: string) =>
  join(PERSON_NOW_DIR, `${ref.slice("person:".length)}.json`);

let shown = new Map<string, PersonNowInput | Error>();
let citesStand = (_ref: string, _cites: string[]) => true;
const readKept = (ref: string, input: PersonNowInput) =>
  readPersonNow(ref, input, citesStand);
let mayAsk = () => Promise.resolve(true);
let onRead = () => {};
const pass = (isEveryone = true) =>
  writePersonNow({
    citesStand: (ref, cites) => citesStand(ref, cites),
    isEveryone,
    mayAsk: () => mayAsk(),
    readInput: (ref) => {
      onRead();
      const input = shown.get(ref);
      return input instanceof Error
        ? Promise.reject(input)
        : Promise.resolve(input);
    },
    subjects: [...shown.keys()],
  });

let ask = spyOn(models, "askOnce");
beforeEach(() => {
  shown = new Map([[ANA, inputOf(TEXT)]]);
  citesStand = () => true;
  mayAsk = () => Promise.resolve(true);
  onRead = () => {};
  ask = spyOn(models, "askOnce").mockResolvedValue(said());
});
afterEach(() => {
  setSystemTime();
  ask.mockRestore();
  rmSync(PERSON_NOW_DIR, { force: true, recursive: true });
});

test("unchanged text asks nothing, and changed text is written again", async () => {
  expect((await pass()).written).toBe(1);
  await pass();
  expect(ask).toHaveBeenCalledTimes(1);

  const changed = inputOf(`${TEXT} You meet on 3 March.`);
  shown.set(ANA, changed);
  // News alone never empties the page: the last one stays until the next is written.
  expect(readKept(ANA, changed)?.headline).toBe("The stall is nearly yours");
  mayAsk = () => Promise.resolve(false);
  await pass();
  expect(readKept(ANA, changed)).toBeDefined();
  mayAsk = () => Promise.resolve(true);
  ask.mockResolvedValue(said({ headline: "You meet soon" }));
  await pass();
  await pass();
  expect(ask).toHaveBeenCalledTimes(2);
  expect(readKept(ANA, changed)?.headline).toBe("You meet soon");
});

test("once the text moved on, a deletion, a source no longer theirs or any changed rule takes the last one away at once", async () => {
  await pass();
  const moved = inputOf(`${TEXT} You meet on 3 March.`);
  // Text that did not move is still exactly what it was written from, whatever he switched.
  expect(
    readKept(ANA, {
      ...inputOf(TEXT),
      shownUnder: { ...UNDER, hiddenSources: ["telegram"] },
    })
  ).toBeDefined();
  for (const [why, input] of Object.entries({
    instructions: { ...moved, instructions: "Never mention the stall." },
    "an add-on": {
      ...moved,
      shownUnder: { ...UNDER, addOns: ["histories"] },
    },
    "a project gone": { ...moved, shownUnder: { ...UNDER, projects: ["x"] } },
    "what Life may keep": {
      ...moved,
      shownUnder: { ...UNDER, situationPrompt: "memory-situation.v6+keep" },
    },
    "a hidden source": {
      ...moved,
      shownUnder: { ...UNDER, hiddenSources: ["whatsapp"] },
    },
  })) {
    expect(readKept(ANA, input), why).toBeUndefined();
  }
  expect(readKept(ANA, moved)).toBeDefined();
  citesStand = (_, cites) => !cites.includes("ep_111222333444");
  expect(readKept(ANA, moved)).toBeUndefined();
  citesStand = () => true;
  const corrected = spyOn(corrections, "hasDeletedSince").mockReturnValue(true);
  try {
    expect(readKept(ANA, moved)).toBeUndefined();
    // The same text, read after the deletion: it stands.
    await pass();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(readKept(ANA, inputOf(TEXT))).toBeDefined();
    shown.set(ANA, moved);
    mayAsk = () => Promise.resolve(false);
    await pass();
    expect(existsSync(fileOf(ANA))).toBe(false);
  } finally {
    corrected.mockRestore();
  }
});

test("a switch that took nothing of it is taken in by the next pass, so the news after it keeps it up", async () => {
  await pass();
  const switched = { ...UNDER, hiddenSources: ["telegram"] };
  shown.set(ANA, { ...inputOf(TEXT), shownUnder: switched });
  await pass();
  expect(ask).toHaveBeenCalledTimes(1);
  expect(
    readKept(ANA, { ...inputOf("Ana is well."), shownUnder: switched })
  ).toBeDefined();
});

test("any text, whose it is, the name, the kind and his instructions are all in the key; the clock is not", async () => {
  const base = inputOf(TEXT);
  const keys = [
    base,
    { ...base, name: "Ana B" },
    { ...base, kind: "organization" as const },
    { ...base, instructions: "Never mention the stall." },
    { ...base, texts: base.texts.map((t) => ({ ...t, name: "Garden" })) },
  ].map(personNowHashOf);
  expect(new Set(keys).size).toBe(keys.length);

  await pass();
  setSystemTime(new Date(clock().getTime() + 40 * 24 * 60 * MIN));
  await pass();
  expect(ask).toHaveBeenCalledTimes(1);
});

test("words deleted before the call are never sent, and words deleted during it are never kept", async () => {
  // Two are written at once: the third waits, and loses its text meanwhile.
  const late = "person:test-late";
  const inputs = new Map([
    [ANA, inputOf(TEXT)],
    [BEN, inputOf("Ben is moving.")],
    [late, inputOf("The secret beacon.")],
  ]);
  let deletedOnce = false;
  ask.mockResolvedValue(said({ text: "All is well." }));
  await writePersonNow({
    citesStand: (ref, cites) => citesStand(ref, cites),
    isEveryone: true,
    mayAsk: () => Promise.resolve(true),
    readInput: (ref) => {
      // The first read once a call is out: what he deleted while it ran.
      if (!deletedOnce && ask.mock.calls.length > 0) {
        deletedOnce = true;
        inputs.delete(late);
        inputs.set(ANA, inputOf("Ana is well."));
      }
      return Promise.resolve(inputs.get(ref));
    },
    subjects: [...inputs.keys()],
  });
  expect(JSON.stringify(ask.mock.calls)).not.toContain("beacon");
  expect(existsSync(fileOf(late))).toBe(false);
  expect(existsSync(fileOf(ANA))).toBe(false);
  expect(existsSync(fileOf(BEN))).toBe(true);
});

test("a deletion during the call stops the write even when the text still reads the same, and counts no try", async () => {
  const deleted = spyOn(corrections, "hasDeletedSince").mockReturnValue(true);
  try {
    expect(await pass()).toEqual({ failed: 0, written: 0 });
    expect(existsSync(fileOf(ANA))).toBe(false);
  } finally {
    deleted.mockRestore();
  }
  expect((await pass()).written).toBe(1);
});

test("a long number its texts don't hold is refused in any words, a ref's digits back nothing, and dates are no claim", () => {
  const input = inputOf(`${TEXT} [The talk](life:ep_777888999000)`);
  const check = (more: object) => () =>
    checkedPersonNow(said(more), input, "2026-05-02");
  const row = { date: null, kind: "open", text: "", title: "The stall" };
  const day = { date: "2026-04-30", text: "You met.", title: "The stall" };
  expect(
    check({
      lately: [day],
      rows: [{ ...row, date: "2026-05-09", kind: "coming" }],
      text: "€1 250 by 12 March 2027.",
    })
  ).not.toThrow();
  for (const more of [
    { headline: "€1,350 to pay" },
    { text: "Since 777." },
    { text: "See 111222333444." },
    { rows: [{ ...row, title: "Pay €1,350" }] },
    { rows: [{ ...row, text: "Since 2019" }] },
    { lately: [{ ...day, title: "€1,350" }] },
    { lately: [{ ...day, text: "She paid €1,350." }] },
  ]) {
    expect(check(more), JSON.stringify(more)).toThrow("a number");
  }
});

test("a day of Lately is private unless the reply says it is not", () => {
  const day = { date: "2026-04-30", text: "You met.", title: "The stall" };
  const isPrivate = (more: object) =>
    checkedPersonNow(
      said({ lately: [{ ...day, ...more }] }),
      inputOf(TEXT),
      "2026-05-02"
    ).lately[0]?.isPrivate;
  expect(isPrivate({ isPrivate: false })).toBe(false);
  expect(isPrivate({ isPrivate: true })).toBe(true);
  expect(isPrivate({})).toBe(true);
});

test("dates are real, Lately is never ahead, and what is coming may have no day", () => {
  const check = (more: object) => () =>
    checkedPersonNow(said(more), inputOf(TEXT), "2026-05-02");
  const day = (date: string) => ({ date, text: "", title: "The stall" });
  const row = (kind: string, date: string | null) => ({
    ...day(""),
    date,
    kind,
  });
  for (const more of [
    { lately: [day("2026-02-30")] },
    { lately: [day("2026-05-03")] },
    { rows: [row("todo", "soon")] },
    { rows: [row("later", null)] },
    { headline: " " },
  ]) {
    expect(check(more), JSON.stringify(more)).toThrow();
  }
  // One row told by its month alone cost a whole page its text (23 Dec 2026).
  expect(check({ rows: [row("coming", null)] })().rows).toEqual([
    { date: null, kind: "coming", text: "", title: "The stall" },
  ]);
  const kept = check({
    lately: [day("2026-04-28"), day("2026-05-02"), day("2026-04-30")],
    rows: [
      row("coming", "2026-05-09"),
      ...Array.from({ length: 4 }, () => row("open", null)),
    ],
  })();
  expect(kept.lately.map((d) => d.date)).toEqual([
    "2026-05-02",
    "2026-04-30",
    "2026-04-28",
  ]);
  expect(kept.rows).toHaveLength(3);
});

test("an invented number is a failed try: asked twice, five minutes apart, then left as text", async () => {
  shown.set(ANA, inputOf(`${TEXT} Twice.`));
  ask.mockResolvedValue(said({ text: "She owes you €9,999." }));
  const start = clock().getTime();
  expect((await pass()).failed).toBe(1);
  await pass();
  expect(ask).toHaveBeenCalledTimes(1);
  for (const minutes of [6, 12, 60]) {
    setSystemTime(new Date(start + minutes * MIN));
    await pass();
  }
  expect(ask).toHaveBeenCalledTimes(2);
  expect(existsSync(fileOf(ANA))).toBe(false);
});

test("signed out or over the reserve asks nothing, stops the pass and leaves no failed try behind", async () => {
  shown = new Map(
    Array.from({ length: 6 }, (_, i) => [
      `person:test-${i}`,
      inputOf(`Person ${i} is out.`),
    ])
  );
  mayAsk = () => Promise.resolve(false);
  expect(await pass()).toEqual({ failed: 0, written: 0 });
  expect(ask).not.toHaveBeenCalled();

  // Signed out while the first calls run: those fail, no later one starts, none is a try used.
  let isSignedIn = true;
  mayAsk = () => Promise.resolve(isSignedIn);
  ask.mockImplementation((): Promise<never> => {
    isSignedIn = false;
    return Promise.reject(new Error("signed out"));
  });
  expect(await pass()).toEqual({ failed: 0, written: 0 });
  expect(ask.mock.calls.length).toBeLessThanOrEqual(2);

  // Back in, everyone is written at once: no wait of a failed try.
  isSignedIn = true;
  ask.mockResolvedValue(said({ text: "All is well." }));
  expect(await pass()).toEqual({ failed: 0, written: 6 });
});

test("the engine is read once for five minutes of calls, however many pages there are, and again after that", async () => {
  shown = new Map(
    Array.from({ length: 6 }, (_, i) => [
      `person:test-${i}`,
      inputOf(`Person ${i} is home.`),
    ])
  );
  let reads = 0;
  mayAsk = () => {
    reads += 1;
    return Promise.resolve(true);
  };
  ask.mockResolvedValue(said({ text: "All is well." }));
  expect((await pass()).written).toBe(6);
  expect(reads).toBe(1);

  shown = new Map([
    [ANA, inputOf("Ana is home.")],
    [BEN, inputOf("Ben is home.")],
    ["person:test-late", inputOf("Late is home.")],
  ]);
  reads = 0;
  const later = new Date(clock().getTime() + 6 * MIN);
  let inputs = 0;
  // The first three reads find the pages due; the fourth is right before the first call.
  onRead = () => {
    inputs += 1;
    if (inputs > 3) {
      setSystemTime(later);
    }
  };
  expect((await pass()).written).toBe(3);
  expect(reads).toBe(2);
});

test("words deleted while the engine is being read are never sent", async () => {
  shown.set(ANA, inputOf("The secret beacon."));
  ask.mockResolvedValue(said({ text: "All is well." }));
  let reads = 0;
  mayAsk = () => {
    reads += 1;
    if (reads === 1) {
      setSystemTime(new Date(clock().getTime() + 6 * MIN));
    } else {
      shown.set(ANA, inputOf("Ana is well."));
    }
    return Promise.resolve(true);
  };
  const { written } = await pass();
  expect(reads).toBe(2);
  const sent = JSON.stringify(ask.mock.calls);
  expect(sent).not.toContain("beacon");
  expect(sent).toContain("Ana is well.");
  expect(written).toBe(1);
});

test("an engine that can't say whether it is signed in is asked", async () => {
  mayAsk = () => Promise.reject(new Error("no answer"));
  expect((await pass()).written).toBe(1);
});

test("one failure stops no one else; three in a row end the pass, and every call has its time limit", async () => {
  shown = new Map([
    [ANA, inputOf("Ana is away for now.")],
    [BEN, inputOf("Ben is moving.")],
  ]);
  ask.mockRejectedValueOnce(new Error("no answer"));
  ask.mockResolvedValue(said({ text: "All is well." }));
  expect(await pass()).toEqual({ failed: 1, written: 1 });
  expect(ask.mock.calls[0]?.[0].timeoutMs).toBe(3 * MIN);
  // A timeout is not asked again with the words it was first given.
  expect(ask.mock.calls[0]?.[0].ephemeral).toBe(true);

  shown = new Map(
    Array.from({ length: 8 }, (_, i) => [
      `person:test-${i}`,
      inputOf(`Person ${i} is away.`),
    ])
  );
  ask.mockRejectedValue(new Error("no answer"));
  // Two run at once, so one more may already be under way.
  expect((await pass()).failed).toBeLessThanOrEqual(4);
});

test("a page with nothing to show, or no longer there, loses its file; one that can't be read keeps it", async () => {
  shown.set(BEN, inputOf("Ben is moving."));
  ask.mockResolvedValue(said({ text: "All is well." }));
  await pass();
  shown.set(ANA, new Error("a history in a shape this version does not know"));
  shown.delete(BEN);
  await pass();
  expect(existsSync(fileOf(BEN))).toBe(false);
  expect(readKept(ANA, inputOf(TEXT))?.text).toBe("All is well.");
  // Writing one alone removes no one else's.
  shown = new Map([[BEN, inputOf("Ben has moved.")]]);
  await pass(false);
  expect(existsSync(fileOf(ANA))).toBe(true);
});

test("person-now accepts harmless JSON omissions/blanks and today's year, while still rejecting invented numbers", () => {
  const input: PersonNowInput = {
    ...inputOf("Ana booked the stall for 12 May."),
    instructions: "Reference budget 450 when relevant.",
  };
  const parsed = checkedPersonNow(
    {
      headline: "Stall booked in May 2026",
      lately: [
        { date: "2026-05-01", isPrivate: null, text: null, title: "Booking" },
      ],
      rows: [{ date: "", kind: "open", title: "Confirm 450 budget" }],
      text: "Booked for 12 May 2026.",
    },
    input,
    "2026-05-02"
  );
  expect(parsed.rows).toEqual([
    { date: null, kind: "open", text: "", title: "Confirm 450 budget" },
  ]);
  expect(parsed.lately).toEqual([
    { date: "2026-05-01", isPrivate: true, text: "", title: "Booking" },
  ]);
  expect(
    checkedPersonNow(
      { headline: "All quiet", text: "No news." },
      input,
      "2026-05-02"
    )
  ).toEqual({
    headline: "All quiet",
    lately: [],
    rows: [],
    text: "No news.",
  });
});

test("a model pause leaves the original work due without spending a try", async () => {
  const paused = Object.assign(new Error("waiting"), { name: "model_paused" });
  ask.mockRejectedValue(paused);
  for (let i = 0; i < 5; i += 1) expect((await pass()).failed).toBe(0);
  ask.mockResolvedValue(said({ text: "All is well." }));
  expect((await pass()).written).toBe(1);
});
