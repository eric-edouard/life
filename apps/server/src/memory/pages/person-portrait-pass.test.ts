import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { clock, MIN } from "../../core/clock";
import { readSettings, setSettings } from "../../core/settings";
import * as models from "../../models/llm";
import * as corrections from "../corrections/corrections";
import type { ExchangeCounts } from "../people/exchange-counts";
import type {
  PersonPortraitInput,
  PortraitMaterial,
  PortraitStanding,
} from "./person-portrait-pass";
import {
  checkedPersonPortrait,
  PERSON_PORTRAIT_DIR,
  personPortraitHashOf,
  portraitInputOf,
  readPersonPortrait,
  writePersonPortrait,
} from "./person-portrait-pass";

// The portrait's own rules, over made-up people and a stubbed model; the loop's are `person-now-pass.test.ts`'s.

const ANA = "person:test-ana";
const THEIRS = "we are rich in eel and poor in sleep";
const HIS = "never again the eel in my bag";
const month = (at: string, summary: string) => ({
  month: at,
  parts: [
    {
      quotes: [
        {
          at: `${at}-08T12:00:00.000Z`,
          text: `So. ${THEIRS}, truly`,
          writer: "them" as const,
        },
        {
          at: `${at}-09T12:00:00.000Z`,
          text: HIS,
          writer: "owner" as const,
        },
      ],
      summary,
    },
  ],
});
const MATERIAL: PortraitMaterial = {
  addOns: ["one", "two"],
  months: [
    month("2024-06", "You sold 1,250 jars at the fish fair."),
    month("2025-03", "Ana found a copper pan."),
  ],
  persona: {
    gist: "Ana plans by doing.",
    lines: [{ facet: "offers", text: "She lends her van." }],
  },
  story: "You met at a market.",
};
const exchange = (...days: string[]): ExchangeCounts => ({
  days,
  got: 1,
  gotDeleted: 0,
  heOpened: false,
  hisAnswerHours: [],
  hisWaits: [],
  sent: 1,
  sentDeleted: 0,
  start: `${days[0]}T12:00:00.000Z`,
  theirWaits: [],
});
const COUNTED = [exchange("2024-06-08", "2024-06-09"), exchange("2025-03-08")];
const inputOf = (
  over: Partial<PortraitMaterial> = {},
  rows = COUNTED,
  instructions?: string
): PersonPortraitInput => {
  const input = portraitInputOf({ ...MATERIAL, ...over }, rows, {
    ...(instructions === undefined ? {} : { instructions }),
    name: "Test Ana",
  });
  if (!input) {
    throw new Error("no month");
  }
  return input;
};
const said = (more: object = {}) => ({
  about: {
    lines: [{ text: "Without being asked.", title: "Lends her van" }],
    quote: { at: "1999-01-01", by: "Someone", text: THEIRS },
    title: "Turns up with the pan",
  },
  picture: {
    caption: "Higher is later",
    html: "<style>.a{fill:var(--fg)}</style><svg><text>2024</text></svg>",
    title: "Where you sold jam",
  },
  years: [
    { from: 2024, text: "The fish fair.", to: 2024 },
    { from: 2025, text: "The copper pan.", to: 2025 },
  ],
  ...more,
});
const check =
  (more: object, input = inputOf()) =>
  () =>
    checkedPersonPortrait(said(more), input);

let input: PersonPortraitInput | Error | undefined;
let standing: PortraitStanding;
let onRead = () => {};
const pass = () =>
  writePersonPortrait({
    isEveryone: true,
    mayAsk: () => Promise.resolve(true),
    readInput: () => {
      onRead();
      return input instanceof Error
        ? Promise.reject(input)
        : Promise.resolve(input);
    },
    standingOf: () => Promise.resolve(standing),
    subjects: [ANA],
  });
const shownNow = () => readPersonPortrait(ANA, standing);
const isKept = () => existsSync(join(PERSON_PORTRAIT_DIR, "test-ana.json"));

let ask = spyOn(models, "askOnce");
beforeEach(() => {
  input = inputOf();
  onRead = () => {};
  standing = { addOnsOn: ["one", "two", "three"] };
  ask = spyOn(models, "askOnce").mockResolvedValue(said());
});
afterEach(() => {
  setSystemTime();
  ask.mockRestore();
  rmSync(PERSON_PORTRAIT_DIR, { force: true, recursive: true });
});

test("unchanged material asks nothing, and changed material is drawn again", async () => {
  expect((await pass()).written).toBe(1);
  expect((await pass()).written).toBe(0);
  setSystemTime(new Date(clock().getTime() + 40 * 24 * 60 * MIN));
  await pass();
  expect(ask).toHaveBeenCalledTimes(1);

  input = inputOf({
    months: [...MATERIAL.months, month("2025-04", "Pear jam.")],
  });
  await pass();
  expect(ask).toHaveBeenCalledTimes(2);
});

test("every input is in the key; the days counted after the newest month are not", () => {
  const keys = [
    inputOf(),
    inputOf({ story: "You met at a fair." }),
    inputOf({ persona: undefined }),
    inputOf({ months: MATERIAL.months.slice(1) }),
    inputOf({ addOns: ["one"] }),
    inputOf({}, [...COUNTED, exchange("2025-03-20")]),
    inputOf({}, COUNTED, "Never mention the van."),
    { ...inputOf(), name: "Ana B" },
  ].map(personPortraitHashOf);
  expect(new Set(keys).size).toBe(keys.length);
  expect(
    personPortraitHashOf(
      inputOf({}, [...COUNTED, exchange("2025-04-02"), exchange("2026-01-02")])
    )
  ).toBe(personPortraitHashOf(inputOf()));
});

test("the call is shown who wrote each quote and never which add-ons it rests on", async () => {
  await pass();
  const sent = ask.mock.calls[0]?.[0];
  expect(Object.keys(sent?.input ?? {}).toSorted()).toEqual([
    "material",
    "name",
    "today",
  ]);
  expect(JSON.stringify(sent?.input)).toContain('"writer":"owner"');
  expect(sent?.timeoutMs).toBe(10 * MIN);
  // A timeout is not asked again with the words it was first given.
  expect(sent?.ephemeral).toBe(true);
});

test("months before their first counted message are left out, with the story told from them", () => {
  const late = inputOf({}, [exchange("2025-03-08")]);
  expect(late.material.months.map((m) => m.month)).toEqual(["2025-03"]);
  expect(late.material.story).toBeUndefined();
  expect(inputOf().material.story).toBe("You met at a market.");
  // Never counted (they only ever met): their months are all there is.
  expect(inputOf({}, []).material.months).toHaveLength(2);
  const about = { name: "Test Ana" };
  expect(
    portraitInputOf(MATERIAL, [exchange("2026-01-02")], about)
  ).toBeUndefined();
  expect(
    portraitInputOf({ ...MATERIAL, months: [] }, COUNTED, about)
  ).toBeUndefined();
});

test("the quote is theirs, word for word, with the writer and day of the record; the owner's own or a made-up one is dropped", () => {
  const quoteOf = (text: string) =>
    check({ about: { ...said().about, quote: { text } } })().about.quote;
  expect(quoteOf("We are rich in eel and poor in sleep")).toEqual({
    at: "2024-06-08",
    by: "Test Ana",
    text: THEIRS,
  });
  expect(quoteOf(HIS)).toBeNull();
  expect(quoteOf("the ribbon stays up until it rots")).toBeNull();
  // Two messages joined are no quote of either.
  expect(quoteOf(`${THEIRS}, truly ${HIS}`)).toBeNull();
  expect(
    check({ about: { ...said().about, quote: null } })().about.quote
  ).toBeNull();
});

test("a long number its material doesn't hold is refused in any words he sees; styles and tags are no claim", () => {
  const picture = said().picture;
  expect(
    check({
      picture: {
        ...picture,
        html: '<style>.a{width:350px;color:rgb(144,255,120)}</style><svg viewBox="0 0 350 420"><text>1250 jars</text><text>2024</text></svg>',
      },
    })
  ).not.toThrow();
  for (const more of [
    { picture: { ...picture, html: "<p>1,350 jars</p>" } },
    { picture: { ...picture, title: "1,350 jars" } },
    { picture: { ...picture, caption: "Since 2019" } },
    {
      picture: {
        ...picture,
        html: "<style>p::after{content:'1350 jars'}</style><p>Jam</p>",
      },
    },
    { about: { ...said().about, title: "Sold 1,350 jars" } },
    {
      about: {
        ...said().about,
        lines: [{ text: "1,350 jars.", title: "Jam" }],
      },
    },
    { years: [{ from: 2024, text: "1,350 jars.", to: 2024 }] },
  ]) {
    expect(check(more), JSON.stringify(more)).toThrow("a number");
  }
});

test("a picture draws what stands in it alone: no code, link, reused shape or outside address", () => {
  const drawn = (html: string) =>
    check({ picture: { ...said().picture, html } });
  for (const html of [
    '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>',
    "<style>.a:checked~.b{opacity:1}</style><input type=radio class=a><label>Jam on toast</label>",
    "<details><summary>Fair</summary>Jam, based on pears</details>",
  ]) {
    expect(drawn(html), html).not.toThrow();
  }
  for (const html of [
    "<script>1</script>",
    "<SCRIPT src=x></SCRIPT>",
    '<svg><defs><g id="a"/></defs><use href="#a"/></svg>',
    "<svg><use/></svg>",
    "<svg/onload=x>",
    '<p onclick="x">Jam</p>',
    '<a href="life:person:x">Jam</a>',
    '<img src="x">',
    '<svg><image href="x"/></svg>',
    "<style>p{background:url(x)}</style>",
    "<style>@import 'x';</style>",
    "<p>https://example.com</p>",
    "<iframe></iframe>",
    `<p>${"a".repeat(64_001)}</p>`,
    " ",
  ]) {
    expect(drawn(html), html.slice(0, 60)).toThrow();
  }
  expect(check({ picture: null })().picture).toBeNull();
});

test("its years are real, apart and newest first, and about holds three lines at most", () => {
  const years = (...list: [number, number][]) =>
    check({ years: list.map(([from, to]) => ({ from, text: "Jam.", to })) });
  expect(years([2024, 2024], [2025, 2025])().years.map((y) => y.from)).toEqual([
    2025, 2024,
  ]);
  // Its material ends in March 2025: a later year is refused, one left out in between is not.
  expect(years([2024, 2024], [2026, 2026])).toThrow();
  expect(years([2025, 2026])).toThrow();
  const later = inputOf({
    months: [...MATERIAL.months, month("2026-02", "Pear jam.")],
  });
  const gap = [2026, 2024].map((year) => ({
    from: year,
    text: "Jam.",
    to: year,
  }));
  expect(check({ years: gap }, later)).not.toThrow();
  for (const list of [
    [[2023, 2024]],
    [[2025, 2024]],
    [
      [2024, 2025],
      [2025, 2025],
    ],
    [],
  ] as [number, number][][]) {
    expect(years(...list), JSON.stringify(list)).toThrow();
  }
  const line = { text: "Jam.", title: "Jam" };
  expect(
    check({
      about: { ...said().about, lines: [line, line, line, line] },
    })().about.lines
  ).toHaveLength(3);
});

test("a deletion hides it at once, then it is back with no call, unless its material changed", async () => {
  await pass();
  const shownSince = shownNow()?.shownSince;
  expect(shownSince).toBeDefined();
  setSystemTime(new Date(clock().getTime() + MIN));
  const deletedAt = clock().getTime();
  const deleted = spyOn(corrections, "hasDeletedSince").mockImplementation(
    (since) => deletedAt >= since.getTime()
  );
  try {
    expect(shownNow()).toBeUndefined();
    setSystemTime(new Date(deletedAt + MIN));
    await pass();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(shownNow()?.shownSince).toBe(shownSince ?? "");

    // The deletion took one of its months: its file goes before any call, and an open page drops the old one.
    rmSync(PERSON_PORTRAIT_DIR, { force: true, recursive: true });
    deleted.mockReturnValue(false);
    await pass();
    deleted.mockReturnValue(true);
    input = inputOf({ months: MATERIAL.months.slice(1) });
    ask.mockRejectedValue(new Error("no answer"));
    await pass();
    expect(isKept()).toBe(false);
  } finally {
    deleted.mockRestore();
  }
});

test("a deletion or a changed input during the call keeps nothing", async () => {
  const deleted = spyOn(corrections, "hasDeletedSince").mockReturnValue(true);
  expect(await pass()).toEqual({ failed: 0, written: 0 });
  deleted.mockRestore();
  expect(isKept()).toBe(false);
  const asked = ask.mock.calls.length;
  onRead = () => {
    if (ask.mock.calls.length > asked) {
      input = inputOf({ story: "You met at a fair." });
    }
  };
  expect(await pass()).toEqual({ failed: 0, written: 0 });
  expect(isKept()).toBe(false);
});

test("an add-on switched off or a new line asking for care hides it; one it never used, or an older line, does not", async () => {
  await pass();
  standing = { addOnsOn: ["one", "two"], sensitiveAt: clock().getTime() - MIN };
  expect(shownNow()).toBeDefined();
  standing = { addOnsOn: ["one", "three"] };
  expect(shownNow()).toBeUndefined();
  standing = {
    addOnsOn: ["one", "two"],
    sensitiveAt: clock().getTime() + MIN,
  };
  expect(shownNow()).toBeUndefined();
});

test("a portrait that already follows a line asking for care is back at the next pass with no call; a shown one is not written again", async () => {
  await pass();
  const file = join(PERSON_PORTRAIT_DIR, "test-ana.json");
  const kept = readFileSync(file, "utf8");
  setSystemTime(new Date(clock().getTime() + MIN));
  await pass();
  expect(readFileSync(file, "utf8")).toBe(kept);

  standing = { ...standing, sensitiveAt: clock().getTime() };
  expect(shownNow()).toBeUndefined();
  setSystemTime(new Date(clock().getTime() + MIN));
  await pass();
  expect(shownNow()).toBeDefined();
  expect(ask).toHaveBeenCalledTimes(1);
});

test("a redrawn one takes the place of a shown one, which shows meanwhile until its tries are spent", async () => {
  await pass();
  const since = shownNow()?.shownSince ?? "";
  setSystemTime(new Date(clock().getTime() + MIN));
  input = inputOf({ story: "You met at the pier." });
  ask.mockResolvedValue(said({ picture: null }));
  await pass();
  expect(shownNow()).toMatchObject({ picture: null, shownSince: since });

  input = inputOf({ story: "You met on the ferry." });
  ask.mockRejectedValue(new Error("no answer"));
  expect((await pass()).failed).toBe(1);
  await pass();
  expect(shownNow()).toBeDefined();
  setSystemTime(new Date(clock().getTime() + 6 * MIN));
  expect((await pass()).failed).toBe(1);
  // Out of tries: what was told from the old material no longer stands.
  await pass();
  expect(isKept()).toBe(false);
});

test("it is drawn on Claude's strongest model whatever memory's level and engine are", async () => {
  const { engine, memoryTier } = readSettings();
  try {
    setSettings({ engine: "openrouter", memoryTier: null });
    await pass();
    expect(ask.mock.calls[0]?.[0].llm).toMatchObject({
      engine: "claude",
      model: "opus",
    });
  } finally {
    setSettings({ engine: engine ?? null, memoryTier: memoryTier ?? null });
  }
});
