import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Extracted } from "../../records/extracted";
import { Observation } from "../../records/observation";
import type { Unresolved } from "../../records/unresolved";
import { buildIndex } from "../../test-data/build-index";
import {
  inferred,
  madeBy,
  people,
  said,
  unit,
  verdict,
} from "../../test-data/record-fixtures";
import { aboutNow } from "../people/read-people";
import { foldsOf, namedIn } from "../people/who";
import type { Source } from "./quote-check";
import { holdsWholeWords, locate, parseObservations } from "./quote-check";
import { areaLookup } from "./tags";

const fact = (
  over: Partial<Observation> & Pick<Observation, "id">
): Observation => ({
  area: null,
  at: "2026-10-09T10:00:00.000Z",
  confidence: 0.9,
  date: "2026-10-09",
  importance: 2,
  madeBy: { ...madeBy, unitHash: "0123456789abcdef" },
  quote: "",
  schemaVersion: 1,
  source: { channel: "whatsapp", ref: "m" },
  speaker: "person:me",
  subjects: [],
  text: "",
  type: "news",
  tz: "UTC",
  unit: "unit_000000000001",
  validFrom: null,
  validTo: null,
  when: null,
  ...over,
});

const unresolvedRow = (
  over: Partial<Unresolved> & Pick<Unresolved, "nameAsWritten">
): Unresolved => ({
  at: "2026-10-09T10:00:00.000Z",
  date: "2026-10-09",
  schemaVersion: 1,
  unit: "unit_000000000001",
  via: "model",
  ...over,
});

const source: Source = {
  lines: [
    {
      at: "2026-10-09T10:00:00.000Z",
      ref: "job-1:0@2026-10-09T10:00:00.000Z",
      speaker: "person:me",
      text: "Il faut que j’appelle le vitrier pour la fenêtre, elle fait 147 sur 44,8.",
    },
    {
      at: "2026-10-09T10:01:00.000Z",
      ref: "job-1:1@2026-10-09T10:01:00.000Z",
      speaker: "unknown:speaker_1",
      text: "Pops veut que tu repeignes la moitié   de la cuisine",
    },
    {
      at: "2026-10-09T10:02:00.000Z",
      ref: "job-1:2@2026-10-09T10:02:00.000Z",
      speaker: "unknown:speaker_1",
      text: "avec tes sœurs. Annesophie arrive demain.",
    },
  ],
  unit: unit(),
};
const texts = source.lines.map((l) => l.text);

test("the quote's line counts a message with line breaks as one line", () => {
  expect(
    locate("the second message", ["one\ntwo\nthree", "the second message"])
  ).toEqual({
    lastLine: 1,
    line: 1,
    verbatim: "the second message",
  });
});

test("the quote check ignores accents, case, curly quotes and spacing, and returns the source's own words", () => {
  expect(locate("il faut que j'appelle le VITRIER", texts)).toEqual({
    lastLine: 0,
    line: 0,
    verbatim: "Il faut que j’appelle le vitrier",
  });
  expect(
    locate("pour la fenetre, elle fait 147 sur 44,8", texts)?.verbatim
  ).toBe("pour la fenêtre, elle fait 147 sur 44,8");
  // Across two lines, and with the source's three spaces.
  expect(
    locate(
      "veut que tu repeignes la moitié de la cuisine avec tes soeurs",
      texts
    )
  ).toEqual({
    lastLine: 2,
    line: 1,
    verbatim: "veut que tu repeignes la moitié   de la cuisine\navec tes sœurs",
  });
  expect(
    locate("“Annesophie arrive demain.”", ["“Annesophie arrive demain.”"])
  ).toEqual({
    lastLine: 0,
    line: 0,
    verbatim: "“Annesophie arrive demain.”",
  });
  expect(
    locate('"Annesophie arrive demain."', ["« Annesophie arrive demain. »"])
  ).toBeNull();
});

test("the quote check rejects paraphrases, translations, elisions and quotes too short to cite", () => {
  expect(locate("Je dois appeler le vitrier", texts)).toBeNull();
  expect(locate("I have to call the glazier", texts)).toBeNull();
  expect(locate("Il faut que j’appelle … la fenêtre", texts)).toBeNull();
  expect(locate("vitrier", texts)).toBeNull();
});

test("a hinted line wins when the quote is there; otherwise the whole text is searched", () => {
  const twice = ["on se voit demain soir", "ok on se voit demain soir"];
  expect(locate("on se voit demain soir", twice, 1)?.line).toBe(1);
  expect(locate("on se voit demain soir", twice, 7)?.line).toBe(0);
});

test("an observation is about its subjects, folded, plus the names that resolve now, speaker included", () => {
  const inferredPeople = [inferred("inf_plumber", ["Plombier"])];
  const fold = said({
    from: "person:inf_plumber",
    kind: "same-person",
    to: "person:gaston",
  });
  const obs: Observation[] = [
    fact({
      id: "obs_1",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:me",
      subjects: ["person:inf_plumber", "project:shop"],
    }),
    fact({
      id: "obs_2",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:me",
      subjects: [],
    }),
    fact({
      id: "obs_3",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "unknown:Plombier",
      subjects: [],
    }),
  ];
  const rows: Unresolved[] = [
    unresolvedRow({ nameAsWritten: "Plombier", observation: "obs_2" }),
    unresolvedRow({ nameAsWritten: "Plombier" }),
  ];
  expect(
    aboutNow(
      obs,
      rows,
      people,
      inferredPeople,
      [],
      foldsOf(people, inferredPeople, [fold], [])
    ).map((o) => o.subjects)
  ).toEqual([
    ["person:gaston", "project:shop"],
    ["person:gaston"],
    ["person:gaston"],
  ]);
  // A name that still maps to nobody marks its observation `unmapped`: it is not about Jean alone.
  const ghost: Unresolved[] = [
    unresolvedRow({ nameAsWritten: "Ghost", observation: "obs_2" }),
  ];
  expect(
    aboutNow(obs, ghost, people, [], [], foldsOf(people, [], [], [])).map(
      (o) => o.unmapped
    )
  ).toEqual([false, true, false]);
});

test("who wrote a fact is who their handle is today: refiled, and an older sentence renamed, with no new reading", () => {
  const facts: Observation[] = [
    // Recorded with its handle: the handle is Pops's now, not Gaston's.
    fact({
      id: "obs_1",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:gaston",
      speakerFrom: "+66600000001",
      subjects: ["person:gaston"],
      text: "Gas asked Jean for the keys.",
      unit: "unit_000000000001",
    }),
    // From before `speakerFrom`: a 1:1 chat's handle says who.
    fact({
      id: "obs_2",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:gaston",
      subjects: [],
      text: "Gaston will call back.",
      unit: "unit_000000000002",
    }),
    // His own fact in that chat follows the move (its author stays him); one whose author did not change stays as is.
    fact({
      id: "obs_3",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:me",
      subjects: ["person:gaston"],
      text: "Jean paid Gaston.",
      unit: "unit_000000000002",
    }),
    fact({
      id: "obs_4",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:gaston",
      speakerFrom: "Gaston",
      subjects: [],
      text: "Gaston is late.",
      unit: "unit_000000000003",
    }),
  ];
  const chats = new Map([["unit_000000000002", "+66600000001"]]);
  const now = aboutNow(
    facts,
    [],
    people,
    [],
    [],
    foldsOf(people, [], [], []),
    chats
  );
  expect(now.map((o) => o.speaker)).toEqual([
    "person:dad",
    "person:dad",
    "person:me",
    "person:gaston",
  ]);
  expect(now[0]?.subjects).toEqual(["person:dad"]);
  expect(now[2]?.subjects).toEqual(["person:dad"]);
  expect(now.map((o) => o.text)).toEqual([
    "Jean Senior Dupont asked Jean for the keys.",
    "Jean Senior Dupont will call back.",
    "Jean paid Jean Senior Dupont.",
    "Gaston is late.",
  ]);
});

test("an extracted.jsonl line written with `people` (21 Oct only) still reads", () => {
  expect(
    Extracted.safeParse({
      at: "2026-10-21T00:30:00.000Z",
      observations: 0,
      people: ["person:me"],
      prompt: "memory-extract.v6",
      run: "r",
      schemaVersion: 1,
      unit: "unit_000000000001",
      unitHash: "0000000000000000",
    }).success
  ).toBe(true);
});

test("a move stays out of a unit where that person still writes as themself, and never moves the owner", () => {
  const facts: Observation[] = [
    // A family group: one handle is Pops's now, but Gaston also writes there from his own.
    fact({
      id: "obs_1",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:gaston",
      speakerFrom: "+66600000001",
      subjects: [],
      text: "Gaston booked the table.",
      unit: "unit_000000000009",
    }),
    fact({
      id: "obs_2",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:gaston",
      speakerFrom: "Gaston",
      subjects: ["person:gaston"],
      text: "Gaston is bringing wine.",
      unit: "unit_000000000009",
    }),
    // His own address resolving elsewhere moves no one: he stays him everywhere.
    fact({
      id: "obs_3",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:me",
      speakerFrom: "+66600000001",
      subjects: ["person:me"],
      text: "Jean will drive.",
      unit: "unit_000000000008",
    }),
  ];
  const now = aboutNow(facts, [], people, [], [], foldsOf(people, [], [], []));
  expect(now.map((o) => o.speaker)).toEqual([
    "person:dad",
    "person:gaston",
    "person:dad",
  ]);
  expect(now[1]?.subjects).toEqual(["person:gaston"]);
  expect(now[1]?.text).toBe("Gaston is bringing wine.");
  expect(now[2]?.subjects).toEqual(["person:me"]);
  expect(now[2]?.text).toBe("Jean will drive.");
});

test("two authors filed as one person who now resolve to two different people: neither moves the others", () => {
  const facts: Observation[] = [
    fact({
      id: "obs_1",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:gaston",
      speakerFrom: "+66600000001",
      subjects: [],
      text: "Gaston said yes.",
      unit: "unit_000000000006",
    }),
    fact({
      id: "obs_2",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:gaston",
      speakerFrom: "Decoy",
      subjects: ["person:gaston"],
      text: "Gaston said no.",
      unit: "unit_000000000006",
    }),
    fact({
      id: "obs_3",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:me",
      subjects: ["person:gaston"],
      text: "Jean asked Gaston.",
      unit: "unit_000000000006",
    }),
  ];
  const now = aboutNow(facts, [], people, [], [], foldsOf(people, [], [], []));
  // Each author is who they are now, but Gaston as named in the unit stays Gaston: two people claim the name.
  expect(now.map((o) => o.speaker)).toEqual([
    "person:dad",
    "person:decoy",
    "person:me",
  ]);
  expect(now[2]?.subjects).toEqual(["person:gaston"]);
  expect(now[2]?.text).toBe("Jean asked Gaston.");
});

test("a voice kept by lifelog's id resolves by the name lifelog gave it when the directory does not know the id", () => {
  const facts: Observation[] = [
    fact({
      id: "obs_1",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "unknown:Pops",
      speakerFrom: "lifelog-id-the-map-lacks",
      speakerName: "Pops",
      subjects: [],
      text: "Pops called.",
      unit: "unit_000000000007",
    }),
  ];
  const [o] = aboutNow(facts, [], people, [], [], foldsOf(people, [], [], []));
  expect(o?.speaker).toBe("person:dad");
  expect(o?.speakerName).toBeUndefined();
});

test("a fact whose subjects changed since it was written is marked refiled", () => {
  const facts: Observation[] = [
    fact({
      id: "obs_1",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:me",
      subjects: ["person:inf_plumber"],
      text: "A fact.",
    }),
    fact({
      id: "obs_2",
      source: { channel: "whatsapp", ref: "m" },
      speaker: "person:me",
      subjects: ["person:gaston"],
      text: "A fact.",
    }),
  ];
  const fold = said({
    from: "person:inf_plumber",
    kind: "same-person",
    to: "person:gaston",
  });
  expect(
    aboutNow(
      facts,
      [],
      people,
      [inferred("inf_plumber", ["Plombier"])],
      [],
      foldsOf(people, [inferred("inf_plumber", ["Plombier"])], [fold], [])
    ).map((o) => o.refiled)
  ).toEqual([true, false]);
});

const SHOP = "shop";
const ctx = {
  areas: areaLookup([{ id: SHOP, name: "Shop" }]),
  candidates: new Set([
    "person:me",
    "person:dad",
    "person:gaston",
    "project:bakery",
  ]),
  madeBy: { ...madeBy, unitHash: "0123456789abcdef" },
  resolve: foldsOf(people, [], [], []).resolve,
  sources: new Map([[source.unit.id, source]]),
};
const obs = (over: Record<string, unknown>) => ({
  area: SHOP,
  confidence: 0.9,
  importance: 3,
  line: 0,
  quote: "Il faut que j'appelle le vitrier",
  subjects: ["person:me"],
  text: "Jean will call the glazier about the shop window.",
  type: "to_do",
  unit: source.unit.id,
  when: "2026-10-12",
  ...over,
});

test("the extractor's reply is checked: quotes, units, subjects; unknown names resolved or kept as unresolved", () => {
  const { observations, rejects, unresolved } = parseObservations(
    {
      observations: [
        obs({ subjects: ["person:me", "project:bakery", "person:invented"] }),
        obs({
          area: "Invented area",
          confidence: 0.9,
          importance: 2,
          line: 1,
          quote: "Pops veut que tu repeignes la moitié de la cuisine",
          subjects: ["unknown:Pops", "unknown:Annesophie"],
          text: "Jean's father wants him to paint half the kitchen with his sisters.",
          type: "about_a_person",
          when: null,
        }),
        obs({ quote: "Il faut réparer l'évier", text: "Fix the sink." }),
        obs({ quote: "dit nulle part", unit: "unit_invented0000" }),
        obs({ type: "nothing" }),
        obs({}),
      ],
    },
    ctx
  );
  expect(rejects.map((r) => r.reason).sort()).toEqual([
    "duplicate",
    "entity-not-candidate",
    "invalid",
    "quote-not-found",
    "unknown-unit",
  ]);
  expect(observations).toHaveLength(2);
  const [todo, family] = observations;
  expect(todo).toMatchObject({
    area: SHOP,
    quote: "Il faut que j’appelle le vitrier",
    source: { channel: "voice", ref: "job-1:0@2026-10-09T10:00:00.000Z" },
    speaker: "person:me",
    subjects: ["person:me", "project:bakery"],
    when: "2026-10-12",
  });
  expect(family?.area).toBeNull();
  // "Pops" is resolved by code (from the model's unknown: and from the quote); a spoken claim not by Jean is capped.
  expect(family?.subjects).toEqual(["person:dad"]);
  expect(family?.confidence).toBe(0.6);
  expect(unresolved).toEqual([
    {
      nameAsWritten: "Annesophie",
      observation: family?.id ?? "",
      unit: source.unit.id,
    },
  ]);
  for (const o of observations) {
    expect(Observation.parse(o)).toEqual(o);
  }
  // Same unit, quote and claim: same id on every run.
  const again = parseObservations({ observations: [obs({})] }, ctx);
  expect(again.observations[0]?.id).toBe(todo?.id ?? "");
});

test("a continued unit keeps a quote running into its new lines and rejects one said before them, whatever the order of the model's facts", () => {
  // Lines 0 and 1 were read before; line 2 is new.
  const continued = { ...source, from: 2 };
  const parse = (...os: Record<string, unknown>[]) =>
    parseObservations(
      { observations: os.map((o) => obs({ subjects: [], ...o })) },
      { ...ctx, sources: new Map([[source.unit.id, continued]]) }
    );
  const spanning = parse({
    line: 1,
    quote: "la moitié de la cuisine avec tes sœurs",
    text: "Dad wants half the kitchen painted with the sisters.",
  });
  expect(spanning.observations.map((o) => o.source.ref)).toEqual([
    "job-1:1@2026-10-09T10:01:00.000Z",
  ]);
  expect(parse({}).rejects.map((r) => r.reason)).toEqual(["already-read"]);
  // The same words wholly in the last read line and again running into the new one: the latter, hint or not.
  const boundaryTexts = [
    "x y z",
    "collect the package. Later, collect the",
    "package please",
  ];
  const boundary = {
    ...source,
    from: 2,
    lines: source.lines.map((line, n) => ({
      ...line,
      text: boundaryTexts[n] ?? line.text,
    })),
  };
  for (const line of [1, undefined]) {
    const r = parseObservations(
      {
        observations: [
          obs({
            line,
            quote: "collect the package",
            subjects: [],
            text: "Collect the package.",
          }),
        ],
      },
      { ...ctx, sources: new Map([[source.unit.id, boundary]]) }
    );
    expect(r.rejects).toEqual([]);
    expect(r.observations).toHaveLength(1);
  }
  // The same words before and after the cut: the new line's fact is kept, in either order.
  const twice = {
    ...source,
    from: 2,
    lines: source.lines.map((line, n) => ({
      ...line,
      text: n === 1 ? "autre chose" : "on se voit demain soir",
    })),
  };
  const saidOn = (line: number) =>
    obs({
      line,
      quote: "on se voit demain soir",
      subjects: [],
      text: "They meet tomorrow evening.",
    });
  for (const order of [
    [0, 2],
    [2, 0],
  ]) {
    const kept = parseObservations(
      { observations: order.map(saidOn) },
      { ...ctx, sources: new Map([[source.unit.id, twice]]) }
    ).observations;
    expect(kept.map((o) => o.source.ref)).toEqual([
      "job-1:2@2026-10-09T10:02:00.000Z",
    ]);
  }
});

test("a fact citing a unit the call never had is kept under the one unit holding its quote (case extract-1-owing-direction)", () => {
  // The model wrote an episode's id as the unit; the quote is in exactly one unit of the call.
  const kept = parseObservations(
    { observations: [obs({ unit: "unit_ebaaaba8de06" })] },
    ctx
  );
  expect(kept.rejects).toEqual([]);
  expect(kept.observations[0]?.unit).toBe(source.unit.id);
  expect(kept.observations[0]?.id).toBe(
    parseObservations({ observations: [obs({})] }, ctx).observations[0]?.id
  );
  // A neighbour's id: the cited unit lacks the quote, the one unit holding it is meant.
  const other = {
    ...source,
    lines: [],
    unit: { ...source.unit, id: "unit_000000000003" },
  };
  const moved = parseObservations(
    { observations: [obs({ unit: other.unit.id })] },
    {
      ...ctx,
      sources: new Map([
        [source.unit.id, source],
        [other.unit.id, other],
      ]),
    }
  );
  expect(moved.observations[0]?.unit).toBe(source.unit.id);
  // Two units hold the quote: which one is a guess, so it stays rejected.
  const twin = { ...source, unit: { ...source.unit, id: "unit_000000000002" } };
  const both = parseObservations(
    { observations: [obs({ unit: "unit_ebaaaba8de06" })] },
    {
      ...ctx,
      sources: new Map([
        [source.unit.id, source],
        [twin.unit.id, twin],
      ]),
    }
  );
  expect(both.rejects.map((r) => r.reason)).toEqual(["unknown-unit"]);
});

test("about and modality are kept when valid; a replacement stands only for a prior fact said earlier", () => {
  const prior = (id: string, at: string) => [id, fact({ at, id })] as const;
  const { observations, replaced } = parseObservations(
    {
      observations: [
        obs({
          about: "person:me",
          modality: "plan",
          replaces: [
            "obs_00000000000a",
            "obs_00000000000b",
            "obs_unknown00000",
          ],
        }),
        obs({
          about: "person:nobody",
          modality: "rumour",
          quote: "Pops veut que tu repeignes",
          text: "Dad wants Jean to paint half the kitchen.",
        }),
      ],
    },
    {
      ...ctx,
      prior: new Map([
        prior("obs_00000000000a", "2026-10-08T10:00:00.000Z"),
        prior("obs_00000000000b", "2026-10-09T11:00:00.000Z"),
      ]),
    }
  );
  const [plan, other] = observations;
  expect(plan).toMatchObject({
    about: "person:me",
    modality: "plan",
  });
  expect(replaced.map((r) => [r.old.id, r.by.id])).toEqual([
    ["obs_00000000000a", plan?.id ?? ""],
  ]);
  expect(other?.about).toBeUndefined();
  expect(other?.modality).toBeUndefined();
  for (const o of observations) {
    expect(Observation.parse(o)).toEqual(o);
  }
});

// An agent's report became a preference of his; it may only close prior to-dos, each of them (his answer 2).
test("case agent-report-closes-only: an agent's line is kept only as news closing prior to-dos (obs_cb24e4cece4d)", () => {
  const reported: Source = {
    ...source,
    lines: source.lines.map((l, i) =>
      i === 0 ? { ...l, speaker: "agent:Helper" } : l
    ),
  };
  const [todo, liked] = ["obs_000000000000", "obs_000000000001"];
  const at = "2026-10-08T10:00:00.000Z";
  const prior = new Map<string, Observation>([
    [todo, fact({ at, id: todo, type: "to_do" })],
    [liked, fact({ at, id: liked, type: "preference" })],
  ]);
  const { observations, rejects } = parseObservations(
    {
      observations: [
        obs({ about: "person:me", type: "preference" }),
        obs({ type: "news" }),
        obs({ replaces: [todo, liked], type: "news" }),
        obs({ replaces: [todo], type: "news" }),
      ],
    },
    { ...ctx, prior, sources: new Map([[reported.unit.id, reported]]) }
  );
  expect(rejects.map((r) => r.reason).join(",")).toBe(
    "agent-not-closing,agent-not-closing,agent-not-closing"
  );
  expect(observations.map((o) => o.type)).toEqual(["news"]);
});

test("the observation schema refuses records a later reader could not trust", () => {
  const {
    observations: [good],
  } = parseObservations({ observations: [obs({})] }, ctx);
  expect(Observation.safeParse(good).success).toBe(true);
  for (const bad of [
    { ...good, id: "obs_nothex" },
    { ...good, importance: 0 },
    { ...good, type: "nothing" },
    { ...good, area: "Shop" },
    { ...good, subjects: ["dad"] },
    { ...good, extra: 1 },
  ]) {
    expect(Observation.safeParse(bad).success).toBe(false);
  }
});

test("the index is rebuilt from observations: search ignores accents, who each is about answers by subject", async () => {
  const { observations } = parseObservations(
    {
      observations: [
        obs({}),
        obs({
          line: 1,
          quote: "Pops veut que tu repeignes la moitié de la cuisine",
          subjects: ["person:dad"],
          text: "Jean's father wants him to paint half the kitchen.",
        }),
      ],
    },
    ctx
  );
  const path = join(
    await mkdtemp(join(tmpdir(), "life-index-")),
    "index.sqlite"
  );
  const first = unit({
    people: ["person:dad"],
    summary: "Débat sur l'invention de la programmation",
  });
  const indexed = [
    {
      unit: first,
      verdict: verdict(first, {
        topics: ["philosophy", "ai"],
        type: "about_a_person",
      }),
    },
    { unit: unit({ id: "unit_000000000002", title: "Counter talk" }) },
  ];
  expect(
    buildIndex(
      [...observations, ...observations],
      path,
      {
        corrections: [],
        live: new Set(["unit_000000000001", "unit_000000000002"]),
        retired: new Map(),
        standing: new Map(),
      },
      indexed
    )
  ).toBe(2);
  const db = new Database(path, { readonly: true });
  // Units: found by a summary word and by topic; a tag can be narrowed to the units a person is in.
  expect(
    db
      .query<{ id: string }, [string]>(
        "select id from unit_search where unit_search match ?"
      )
      .all("programmation OR philosophy")
  ).toEqual([{ id: "unit_000000000001" }]);
  expect(
    db
      .query<{ n: number }, [string]>(
        `select count(*) as n from unit_topics t join unit_people p on p.unit = t.unit where t.topic = ? and p.person = 'person:dad'`
      )
      .get("ai")?.n
  ).toBe(1);
  const hits = db
    .query<{ id: string }, [string]>(
      "select id from search where search match ?"
    )
    .all("fenetre OR moitie");
  expect(hits).toHaveLength(1);
  expect(
    db
      .query<{ n: number }, [string]>(
        "select count(*) as n from observation_subjects where subject = ?"
      )
      .get("person:dad")?.n
  ).toBe(1);
  db.close();
});

test("a text names the people and projects whose name, alias or words it uses, a whole name of several words too", () => {
  const found = namedIn(
    ["Called Gas about the Garden Shed, then Jean Senior Dupont.", "Nothing"],
    foldsOf(people, [], [], []).resolve,
    [{ name: "Garden Shed", ref: "project:shed" }]
  );
  expect([...found].sort()).toEqual([
    "person:dad",
    "person:gaston",
    "person:me",
    "project:shed",
  ]);
});

test.each([
  ["the team met", "tea", false],
  ["Steam it", "tea", false],
  ["Tea, then a team", "tea", true],
  ["No iceberg", "no ice", false],
  ["room 301", "30", false],
  ["room 30.", "30", true],
  // Accents fold, on the words and on their neighbours, composed or not.
  ["Un THÉ glacé", "the\u0301", true],
  ["la théière", "thé", false],
  ["aé", "a", false],
  ["чайник", "чай", false],
  ["Пью чай.", "чай", true],
  // Written without spaces, a plain match; a Latin word beside them is still whole.
  ["私はお茶が好き", "お茶", true],
  ["ฉันชอบชา", "ชา", true],
  ["teaを飲む", "tea", true],
  ["teamを見る", "tea", false],
  // A Korean particle joins its word; another syllable is another word.
  ["커피를 마셔", "커피", true],
  ["찬물", "차", false],
  ["is 3+4 (a|b)?", "3+4 (a|b)?", true],
])("whole-words: %s holds %s: %p", (text, words, held) => {
  expect(holdsWholeWords(text, words)).toBe(held);
});
