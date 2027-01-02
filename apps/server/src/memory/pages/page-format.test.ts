import { expect, test } from "bun:test";

import type { Observation } from "../../records/observation";
import type {
  Key,
  Known,
  PageLine,
  ReplyLimits,
  Sections,
} from "./page-format";
import {
  assemble,
  bodyOf,
  changes,
  checkReply,
  fit,
  generated,
  homePageOf,
  layoutOf,
  lineHash,
  liveLines,
  newOn,
  oftenLine,
  ownerEdits,
  parsePage,
  perSection,
  placed,
  readLine,
  renderLine,
  renderPage,
  settle,
} from "./page-format";

const A = "obs_aaaaaaaaaaaa";
const B = "obs_bbbbbbbbbbbb";
const C = "obs_cccccccccccc";
const D = "obs_dddddddddddd";
const TODAY = "2026-10-20";
/** Every add-on on: his install. */
const ON = () => true;
const PLAIN = layoutOf("person:hans", false, ON);
const OWNED = layoutOf("person:me", false, ON);

const obs = (
  id: string,
  date: string,
  over: Partial<Observation> = {}
): Observation => ({
  area: null,
  at: `${date}T10:00:00.000Z`,
  confidence: 0.9,
  date,
  id,
  importance: 2,
  madeBy: {
    engine: "claude",
    model: "m",
    prompt: "p",
    run: "r",
    unitHash: "h",
  },
  quote: "q",
  schemaVersion: 1,
  source: { channel: "whatsapp", ref: "r" },
  speaker: "person:dad",
  subjects: [],
  text: "t",
  type: "news",
  tz: "UTC",
  unit: "unit_000000000001",
  validFrom: null,
  validTo: null,
  when: null,
  ...over,
});

const mustLine = (l: PageLine | undefined): PageLine => {
  if (!l) {
    throw new Error("missing page line");
  }
  return l;
};

const known = (list: Observation[], retired: string[] = []): Known => ({
  byId: new Map(list.map((o) => [o.id, o])),
  retired: new Set(retired),
});

const KNOWN = known([
  obs(A, "2026-10-01"),
  obs(B, "2026-10-12"),
  obs(C, "2026-10-18"),
  obs(D, "2026-10-19"),
]);

/** A page's sections, the ones not given empty. */
const of = (given: Partial<Sections>): Sections => ({
  ...perSection<PageLine>(),
  ...given,
});

const sections = (): Sections =>
  of({
    earlier: [{ cites: [A], date: "2026-10-01", text: "Plan sent." }],
    now: [
      { cites: [B], text: "The handover is expected around 17 Oct." },
      { cites: [C], text: "Steel supports need Jean's OK." },
    ],
  });

const page = (s = sections(), owner: { section: Key; text: string }[] = []) =>
  renderPage({
    hold: "> **Hans** · builder",
    layout: PLAIN,
    meta: {
      built: "2026-10-11T02:00:00.000Z",
      madeBy: {
        engine: "codex",
        model: "m",
        prompt: "memory-pages.v2",
        run: "r1",
      },
      name: "Hans",
      page: "person:hans",
      schemaVersion: 1,
      seen: "2026-10-11T00-00-00.000Z",
    },
    often: ["- construction (12), money (4)"],
    owner,
    sections: s,
    title: "Hans",
  });

const check = (over: Partial<ReplyLimits> = {}): ReplyLimits => {
  const s = sections();
  return {
    changed: new Set(),
    covered: new Set(s.now.concat(s.earlier).flatMap((l) => l.cites)),
    current: liveLines(s, PLAIN),
    fresh: new Set([D]),
    known: KNOWN,
    layout: PLAIN,
    owner: [],
    ...over,
  };
};

test("a page reads back as written: frontmatter, Now and Earlier lines with cites, Often talk about left alone", () => {
  const text = page();
  expect(text).toContain(
    "## Often talk about\n\n- construction (12), money (4)"
  );
  const parsed = parsePage(text);
  expect(parsed?.meta.page).toBe("person:hans");
  expect(parsed && generated(parsed)).toEqual(sections());
  const l = mustLine(sections().earlier[0]);
  expect(readLine("earlier", renderLine("earlier", l))).toEqual(l);
  expect(parsed && ownerEdits(parsed)).toEqual({ lines: [], removed: [] });
});

test("the owner's edits: a rewritten line is his, a deleted one is remembered by its cites", () => {
  const text = page()
    .replace(
      "- The handover is expected around 17 Oct. [obs_bbbbbbbbbbbb]",
      "- The handover moved to 25 Oct (Hans told me on the phone)."
    )
    .replace("- 2026-10-01 · Plan sent. [obs_aaaaaaaaaaaa]\n", "");
  const parsed = parsePage(text);
  expect(parsed && ownerEdits(parsed)).toEqual({
    lines: [
      {
        section: "now",
        text: "- The handover moved to 25 Oct (Hans told me on the phone).",
      },
    ],
    removed: [[B], [A]],
  });
  // Rendered again, his line stays verbatim and is still his.
  const again = parsePage(
    page(sections(), [
      { section: "now", text: "- The handover moved to 25 Oct." },
    ])
  );
  expect(again && ownerEdits(again).lines.map((l) => l.text)).toEqual([
    "- The handover moved to 25 Oct.",
  ]);
});

test("one fact, one page: a person who has a page owns what is only about them, else the project's area, else Jean's page for what is his alone, else the observation's area", () => {
  const truth: Parameters<typeof homePageOf>[1] = {
    projects: [
      {
        area: "construction",
        chats: [],
        deadlines: [],
        id: "house",
        name: "House",
        notes: "",
        people: [],
        repos: [],
        schemaVersion: 1,
        status: "active",
      },
    ],
  };
  const paged = new Set(["person:hans", "person:dad", "person:me"]);
  const home = (
    subjects: string[],
    area: string | null = null,
    type: Observation["type"] = "news",
    unmapped = false
  ) => homePageOf({ area, subjects, type, unmapped }, truth, paged);
  expect(home(["person:me", "person:hans"], "shop")).toBe("person:hans");
  expect(home(["person:hans", "project:house"])).toBe("person:hans");
  // Two people, or a person without a page: the project's area, then its own.
  expect(home(["person:hans", "person:dad", "project:house"], "shop")).toBe(
    "area:construction"
  );
  expect(home(["person:stranger"], "shop")).toBe("area:shop");
  expect(home(["person:stranger"])).toBeNull();
  // About Jean alone: what he is like is his, wherever it was filed; other news stays in its area.
  expect(home(["person:me"], "relationships", "preference")).toBe("person:me");
  // Filed with no one at all, it is not known to be about him.
  expect(home([], "relationships", "about_a_person")).toBe(
    "area:relationships"
  );
  expect(home(["person:me"], "money-admin")).toBe("area:money-admin");
  // Nothing else claims it: his own life.
  expect(home(["person:me"])).toBe("person:me");
  // Who extraction said it is about wins: Jean's goal that names Dad is Jean's, a fact about Dad told Hans is Dad's.
  const about = (a: string, subjects: string[]) =>
    homePageOf(
      { about: a, area: "shop", subjects, type: "news", unmapped: false },
      truth,
      paged
    );
  expect(about("person:me", ["person:dad", "person:me"])).toBe("person:me");
  expect(about("person:dad", ["person:dad", "person:hans"])).toBe("person:dad");
  expect(about("person:stranger", ["person:stranger"])).toBe("area:shop");
  // A project still wins, and a name Life could not map is never him.
  expect(home(["project:house"], null, "preference")).toBe("area:construction");
  expect(home(["person:me"], "friends", "about_a_person", true)).toBe(
    "area:friends"
  );
  expect(home(["person:me"], null, "news", true)).toBeNull();
});

test("placed: the pages and the email file a page line by its home; a conditional claim or one with no home is no page line", () => {
  const line = (
    id: string,
    subjects: string[],
    over: Partial<Observation> = {}
  ): Observation & { unmapped: boolean } => ({
    ...obs(id, TODAY, {
      area: null,
      importance: 3,
      subjects,
      type: "news",
      ...over,
    }),
    unmapped: false,
  });
  const { homes } = placed(
    [
      line("hans", ["person:hans"]),
      line("joke", ["person:hans"], { modality: "conditional" }),
      line("minor", ["person:hans"], { importance: 1 }),
      line("nowhere", ["person:stranger"]),
    ],
    { projects: [] },
    new Set(["person:hans"])
  );
  expect(
    [...homes].map(([home, list]) => [home, list.map((h) => h.o.id)])
  ).toEqual([["person:hans", ["hans"]]]);
});

test("kept lines stay word for word; one that lost an observation keeps the live ones and is flagged; one replaced moves to Earlier", () => {
  const s = of({
    earlier: [
      { cites: [A, "obs_000000000000"], date: "2026-10-01", text: "Old." },
    ],
    now: [
      { cites: [B], text: "Fine." },
      { cites: [B, "obs_111111111111"], text: "Lost one." },
      { cites: [C], text: "Replaced." },
      { cites: ["obs_222222222222"], text: "Hidden." },
      { cites: [B, C], text: "Half replaced." },
    ],
  });
  const r = settle(s, known([...KNOWN.byId.values()], [C]));
  expect(r.sections.now.map((l) => l.text)).toEqual([
    "Fine.",
    "Lost one.",
    "Half replaced.",
  ]);
  // Both rest on live observations only now, and the model is asked about them once.
  expect(r.sections.now.map((l) => l.cites)).toEqual([[B], [B], [B]]);
  expect(r.changed.size).toBe(2);
  expect(
    r.sections.earlier
      .map((l) => [l.date, l.text] as const)
      .toSorted((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""))
  ).toEqual([
    ["2026-10-01", "Old."],
    ["2026-10-18", "Replaced."],
  ]);
});

test("the reply may add for new observations, finish a line, rewrite a changed line; nothing else gets in, a line over 45 words or a kept line's words included", () => {
  const s = sections();
  const now0 = mustLine(s.now[0]);
  const now1 = mustLine(s.now[1]);
  const first = lineHash(renderLine("now", now0));
  const second = lineHash(renderLine("now", now1));
  const r = checkReply(
    {
      done: [first, "nope"],
      earlier: [
        { cites: [D], date: "2026-10-19", text: "Past, but D is used." },
      ],
      now: [
        { cites: [D], text: "New." },
        { cites: [D], text: "Repeat of New." },
        { cites: [B], text: "Not new." },
        { cites: [D, "obs_999999999999"], text: "Unknown." },
        { cites: [], text: "No cite." },
        { cites: [D], text: "Mine." },
        { cites: [D], text: now1.text },
        {
          cites: [D],
          text: Array.from({ length: 46 }, () => "word").join(" "),
        },
      ],
      rewrite: [
        { cites: [C], line: second, text: now0.text },
        { cites: [C], line: second, text: "Changed." },
        { cites: [C], line: first, text: "Not changed." },
      ],
    },
    check({ changed: new Set([second]), owner: ["Mine."] })
  );
  expect(r.add.map((l) => l.text)).toEqual(["New."]);
  expect(r.done).toEqual([first]);
  expect([...r.rewrite.keys()]).toEqual([second]);
  expect(r.rejects.map((x) => x.reason).sort()).toEqual([
    "duplicate",
    "duplicate",
    "no-cite",
    "not-new",
    "owner-line",
    "repeat",
    "repeat",
    "too-long",
    "unchanged-line",
    "unknown-cite",
  ]);
});

test("a rewrite may use words another rewrite just replaced: duplicates are checked against the page as written", () => {
  const s = sections();
  const now0 = mustLine(s.now[0]);
  const now1 = mustLine(s.now[1]);
  const first = lineHash(renderLine("now", now0));
  const second = lineHash(renderLine("now", now1));
  const r = checkReply(
    {
      rewrite: [
        { cites: [C], line: second, text: "Changed." },
        { cites: [B], line: first, text: now1.text },
        { cites: [B], line: first, text: "Changed." },
      ],
    },
    check({ changed: new Set([first, second]) })
  );
  expect(r.rewrite.get(first)?.text).toBe(now1.text);
  expect(r.rejects.map((x) => x.reason)).toEqual(["duplicate"]);
});

test("no churn: with nothing new, the page comes out as it went in", () => {
  const settled = settle(sections(), KNOWN);
  const next = assemble(
    settled.sections,
    checkReply({}, check({ fresh: new Set() })),
    KNOWN,
    { fixed: 10, layout: PLAIN, today: TODAY }
  );
  expect(changes(sections(), next)).toEqual({ added: 0, moved: 0, removed: 0 });
});

test("aging: a Now line with nothing newer than 21 days moves to Earlier, dated by its newest observation", () => {
  const next = assemble(
    settle(sections(), KNOWN).sections,
    checkReply({}, check({ fresh: new Set() })),
    KNOWN,
    { fixed: 10, layout: PLAIN, today: "2026-11-05" }
  );
  // B (12 Oct) is 24 days old, C (18 Oct) 18 days.
  expect(next.now.map((l) => l.text)).toEqual([
    "Steel supports need Jean's OK.",
  ]);
  expect(next.earlier.map((l) => `${l.date} ${l.text}`)).toEqual([
    "2026-10-12 The handover is expected around 17 Oct.",
    "2026-10-01 Plan sent.",
  ]);
});

test("a finished line moves to Earlier", () => {
  const s = sections();
  const first = lineHash(renderLine("now", mustLine(s.now[0])));
  const next = assemble(
    s,
    checkReply(
      {
        done: [first],
        now: [{ cites: [D], text: "Newer plan." }],
      },
      check()
    ),
    KNOWN,
    { fixed: 10, layout: PLAIN, today: TODAY }
  );
  expect(next.now.map((l) => l.text)).toEqual([
    "Newer plan.",
    "Steel supports need Jean's OK.",
  ]);
  expect(next.earlier.map((l) => l.text)).toEqual([
    "The handover is expected around 17 Oct.",
    "Plan sent.",
  ]);
});

test("the word budget: Earlier goes first, oldest line first, then Now's oldest", () => {
  const words = (n: number) =>
    Array.from({ length: n }, () => "word").join(" ");
  const many = of({
    earlier: Array.from({ length: 40 }, (_, i) => ({
      cites: [A],
      date: `2026-09-${String(10 + (i % 18)).padStart(2, "0")}`,
      text: words(10),
    })),
    now: [
      { cites: [D], text: words(100) },
      { cites: [C], text: words(100) },
      { cites: [B], text: words(100) },
    ],
  });
  const fitted = fit(many, KNOWN, 400, PLAIN);
  const total = (s: Sections) =>
    s.now
      .concat(s.earlier)
      .reduce(
        (n, l) =>
          n +
          l.text.split(" ").length +
          (typeof l.date === "string" && l.date !== "" ? 1 : 0),
        0
      );
  expect(400 + total(fitted)).toBeLessThanOrEqual(800);
  expect(fitted.now.map((l) => l.cites[0])).toEqual([D, C]);
  // Now's oldest line moved to Earlier to leave room, and Earlier lost its oldest first.
  expect(fitted.earlier.length).toBeGreaterThan(0);
  expect(fitted.earlier.length).toBeLessThanOrEqual(30);
  const days = fitted.earlier.map((l) => l.date ?? "");
  expect(days).toEqual([...days].sort().toReversed());
});

test("Often talk about is the topics that repeat, most first", () => {
  expect(
    oftenLine(
      new Map([
        ["ai", 3],
        ["money", 12],
        ["once", 1],
      ])
    )
  ).toEqual(["- money (12), ai (3)"]);
  expect(oftenLine(new Map([["once", 1]]))).toEqual([]);
});

test("what changed counts lines added, moved to Earlier and removed; a reader gets the whole page", () => {
  const after = of({
    earlier: [
      ...sections().earlier,
      {
        cites: [B],
        date: "2026-10-12",
        text: "Steel supports need Jean's OK.",
      },
    ],
    now: [{ cites: [B], text: "Handed over." }],
  });
  expect(changes(sections(), after)).toEqual({
    added: 1,
    moved: 1,
    removed: 1,
  });
  // A reader gets the whole page, Earlier included, without its frontmatter.
  expect(bodyOf(page())).toContain("Steel supports");
  expect(bodyOf(page())).toContain("## Earlier");
  expect(bodyOf(page())).not.toContain("schemaVersion");
  expect(perSection()).toEqual({
    between_us: [],
    earlier: [],
    health: [],
    now: [],
    views: [],
  });
});

// --- Jean's own page ---------------------------------------------------------------------------------------------

const MINE = "obs_eeeeeeeeeeee";
const OWN = known([
  obs(A, "2026-06-01", { speaker: "person:me" }),
  obs(B, "2026-08-01"),
  obs(C, "2026-10-18"),
  obs(MINE, "2026-10-19", { speaker: "person:me" }),
]);

test("his page takes lines in its own sections; a section a page lacks is refused", () => {
  const r = checkReply(
    {
      now: [
        { cites: [MINE], section: "views", text: "Values honesty." },
        { cites: [C], section: "health", text: "Sleeps badly." },
        { cites: [C], section: "earlier", text: "Undated." },
      ],
    },
    check({
      covered: new Set(),
      current: new Map(),
      fresh: new Set([C, MINE]),
      known: OWN,
      layout: OWNED,
    })
  );
  expect(r.add.map((l) => [l.section, l.text])).toEqual([
    ["views", "Values honesty."],
    ["health", "Sleeps badly."],
  ]);
  expect(r.rejects.map((x) => x.reason)).toEqual(["shape"]);
  // Anyone else's page has Now only.
  const other = checkReply(
    { now: [{ cites: [D], section: "views", text: "Elsewhere." }] },
    check()
  );
  expect(other.rejects.map((x) => x.reason)).toEqual(["section"]);
});

test("a kept line may take in new observations, keeping its own; it may not drop them or reuse old ones", () => {
  const s = sections();
  const first = lineHash(renderLine("now", mustLine(s.now[0])));
  const r = checkReply(
    {
      rewrite: [
        {
          cites: [B, D],
          line: first,
          text: "Handover around 17 Oct, confirmed.",
        },
      ],
    },
    check()
  );
  expect(r.rewrite.get(first)).toEqual({
    cites: [B, D],
    text: "Handover around 17 Oct, confirmed.",
  });
  const refused = checkReply(
    {
      rewrite: [
        { cites: [D], line: first, text: "Drops B." },
        { cites: [B, C], line: first, text: "C is not new." },
      ],
    },
    check()
  );
  expect(refused.rewrite.size).toBe(0);
  expect(refused.rejects.map((x) => x.reason)).toEqual([
    "unchanged-line",
    "unchanged-line",
  ]);
});

test("his views never age, his health ages after 60 days, Now after 21; his page is larger", () => {
  const s = of({
    earlier: [],
    health: [
      { cites: [B], text: "Old fever." },
      { cites: [C], text: "Sleeps badly." },
    ],
    now: [{ cites: [B], text: "A trip in August." }],
    views: [{ cites: [A], text: "Values honesty." }],
  });
  const next = assemble(
    settle(s, OWN).sections,
    checkReply({}, check({ fresh: new Set(), known: OWN, layout: OWNED })),
    OWN,
    { fixed: 10, layout: OWNED, today: TODAY }
  );
  expect(next.views.map((l) => l.text)).toEqual(["Values honesty."]);
  expect(next.health.map((l) => l.text)).toEqual(["Sleeps badly."]);
  expect(next.now).toEqual([]);
  expect(next.earlier.map((l) => `${l.date} ${l.text}`)).toEqual([
    "2026-08-01 A trip in August.",
    "2026-08-01 Old fever.",
  ]);
  // Over budget, the oldest line of a section that ages goes to Earlier first; his views, which never age, go last.
  const words = (n: number) => Array.from({ length: n }, () => "w").join(" ");
  const tight = fit({ ...s, now: [{ cites: [C], text: words(145) }] }, OWN, 0, {
    ...OWNED,
    words: 300,
  });
  expect(tight.views.map((l) => l.text)).toEqual(["Values honesty."]);
  expect(tight.health.map((l) => l.text)).toEqual(["Sleeps badly."]);
  expect(tight.earlier.map((l) => l.text)).toEqual(["Old fever."]);
});

test("his page renders its sections in order and reads back; other pages keep Now and Earlier only", () => {
  const s = of({
    earlier: [],
    health: [{ cites: [C], text: "Sleeps badly." }],
    now: [],
    views: [{ cites: [A], text: "Values honesty." }],
  });
  const text = renderPage({
    hold: "> Jean.",
    layout: OWNED,
    meta: {
      built: "2026-10-18T02:00:00.000Z",
      madeBy: {
        engine: "codex",
        model: "m",
        prompt: "memory-pages.v3",
        run: "r",
      },
      name: "Jean",
      page: "person:me",
      schemaVersion: 1,
      seen: "r",
    },
    owner: [{ section: "views", text: "- Mine, as I wrote it." }],
    sections: s,
    title: "Jean",
  });
  expect(text.indexOf("## Views, values and habits")).toBeLessThan(
    text.indexOf("## Health")
  );
  const parsed = parsePage(text);
  expect(parsed && generated(parsed)).toEqual(s);
  expect(parsed && ownerEdits(parsed).lines).toEqual([
    { section: "views", text: "- Mine, as I wrote it." },
  ]);
  // A line of his under Health on someone else's page stays his, in Now there.
  const onTimo = page(sections(), [
    { section: "health", text: "- Hans hurt his back." },
  ]);
  expect(onTimo).not.toContain("## Health");
  expect(parsePage(onTimo)?.raw.now).toContain("- Hans hurt his back.");
  expect(bodyOf(text)).toContain(
    "## Views, values and habits\n\n- Values honesty. [obs_aaaaaaaaaaaa]\n- Mine, as I wrote it."
  );
  expect(page()).not.toContain("## Views");
  expect(page()).not.toContain("## Health");
  expect(page()).not.toContain("## Between us");
  expect(text).not.toContain("## Between us");
});

test("a close person's page has Between us before Now; once not close, its lines go to Earlier", () => {
  const close = layoutOf("person:hans", true, ON);
  const s = of({
    between_us: [
      { cites: [A], text: "Hans and Jean agreed to keep money apart." },
    ],
    now: [{ cites: [B], text: "The handover is expected around 17 Oct." }],
  });
  const text = renderPage({
    hold: "> Hans.",
    layout: close,
    meta: {
      built: "2026-10-18T02:00:00.000Z",
      madeBy: { engine: "codex", model: "m", prompt: "p", run: "r" },
      name: "Hans",
      page: "person:hans",
      schemaVersion: 1,
      seen: "r",
    },
    owner: [],
    sections: s,
    title: "Hans",
  });
  expect(text.indexOf("## Between us")).toBeLessThan(text.indexOf("## Now"));
  const parsed = parsePage(text);
  expect(parsed && generated(parsed)).toEqual(s);
  const k = known([obs(A, "2026-10-01"), obs(B, "2026-10-14")]);
  const none = {
    add: [],
    done: [],
    earlier: [],
    rejects: [],
    rewrite: new Map(),
  };
  const after = assemble(s, none, k, { fixed: 0, layout: PLAIN, today: TODAY });
  expect(after.between_us).toEqual([]);
  expect(after.earlier.map((l) => l.text)).toEqual([
    "Hans and Jean agreed to keep money apart.",
  ]);
});

test("new to a page: extracted since its last reading, or refiled onto it and not offered yet", () => {
  const fact = (
    id: string,
    run: string,
    refiled = false
  ): Observation & { refiled: boolean } => ({
    ...obs(id, TODAY, {
      madeBy: { engine: "claude", model: "m", prompt: "p", run, unitHash: "h" },
    }),
    refiled,
  });
  const facts = [
    fact("obs_a", "r2"),
    fact("obs_b", "r1"),
    fact("obs_c", "r1", true),
    fact("obs_d", "r1", true),
  ];
  expect(newOn(facts, null).map((o) => o.id)).toEqual([
    "obs_a",
    "obs_b",
    "obs_c",
    "obs_d",
  ]);
  expect(
    newOn(facts, { offered: ["obs_d"], seen: "r1" }).map((o) => o.id)
  ).toEqual(["obs_a", "obs_c"]);
});

test("a page keeps what it was offered: rendered and parsed back, nothing is new to it again", () => {
  const offeredMeta = {
    built: "2026-10-21T02:00:00.000Z",
    lines: {},
    madeBy: { engine: "claude" as const, model: "m", prompt: "p", run: "r1" },
    name: "Sam",
    offered: ["obs_c"],
    page: "person:sam",
    schemaVersion: 1 as const,
    seen: "r1",
  };
  const rendered = renderPage({
    hold: "",
    layout: layoutOf("person:sam", false, ON),
    meta: offeredMeta,
    often: [],
    owner: [],
    sections: perSection<PageLine>(),
    title: "Sam",
  });
  const parsed = parsePage(rendered);
  expect(parsed?.meta.offered).toEqual(["obs_c"]);
  const refiled: Observation & { refiled: boolean } = {
    ...obs("obs_c", TODAY, {
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: "p",
        run: "r1",
        unitHash: "h",
      },
    }),
    refiled: true,
  };
  expect(newOn([refiled], parsed?.meta ?? null)).toEqual([]);
});

test("with relationships off a close person's Between us is frozen: not offered, not aged, not moved, still on the page", () => {
  const off = (section: string) => section !== "between_us";
  const frozen = layoutOf("person:hans", true, off);
  expect(frozen.frozen).toEqual(["between_us"]);
  expect(frozen.live.map((l) => l.key)).toEqual(["now"]);
  const s = of({
    between_us: [
      { cites: [A], text: "Hans and Jean agreed to keep money apart." },
    ],
  });
  expect(liveLines(s, frozen).size).toBe(0);
  const none = {
    add: [],
    done: [],
    earlier: [],
    rejects: [],
    rewrite: new Map(),
  };
  const k = known([obs(A, "2020-01-01")]);
  const after = assemble(s, none, k, {
    fixed: 0,
    layout: frozen,
    today: TODAY,
  });
  expect(after.between_us).toEqual(s.between_us);
  expect(after.earlier).toEqual([]);
  const text = renderPage({
    hold: "> Hans.",
    layout: frozen,
    meta: {
      built: "2026-10-18T02:00:00.000Z",
      madeBy: { engine: "codex", model: "m", prompt: "p", run: "r" },
      name: "Hans",
      page: "person:hans",
      schemaVersion: 1,
      seen: "r",
    },
    owner: [],
    sections: after,
    title: "Hans",
  });
  expect(text).toContain("keep money apart");
  const owner = layoutOf("person:me", false, (section) => section !== "views");
  expect(owner.frozen).toEqual(["views", "health"]);
  expect(owner.live.map((l) => l.key)).toEqual(["now"]);
});

test("with relationships off a page that never had Between us has no such heading and its file does not change", () => {
  const off = layoutOf("person:hans", false, () => false);
  const write = (layout: typeof off) =>
    renderPage({
      hold: "> Hans.",
      layout,
      meta: {
        built: "2026-10-18T02:00:00.000Z",
        madeBy: { engine: "codex", model: "m", prompt: "p", run: "r" },
        name: "Hans",
        page: "person:hans",
        schemaVersion: 1,
        seen: "r",
      },
      owner: [],
      sections: sections(),
      title: "Hans",
    });
  expect(write(off)).not.toContain("Between us");
  expect(write(off)).toBe(write(PLAIN));
  expect(write(layoutOf("person:me", false, () => false))).not.toContain(
    "Views"
  );
});
