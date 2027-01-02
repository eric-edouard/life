import { expect, test } from "bun:test";

import type { InferredPerson } from "../../records/inferred-person";
import type { Built } from "../units/units";
import {
  answeredBy,
  checkPeople,
  earlierGuessOf,
  inferredId,
  oldGuessesIn,
  unknownIn,
} from "./episode-people";

const SUFFIXED = /^inf_plumber-[0-9a-f]{6}$/;

const unitOf = (id: string, source: "whatsapp" | "mail", sender: string) => ({
  date: "2026-10-01",
  end: "2026-10-01T01:00:00.000Z",
  hash: "0123456789abcdef",
  id,
  key: sender,
  people: [`unknown:${sender}`, "unknown:Cédric", "unknown:speaker_2"],
  refs: [],
  schemaVersion: 1 as const,
  source,
  start: "2026-10-01T00:00:00.000Z",
  stats: { chars: 10, fromMe: 0, items: 1 },
  title: "Shop plumbing",
});
const chat = (unit: string, sender: string, texts: string[]): Built => ({
  messages: texts.map((text, i) => ({
    at: `2026-10-01T0${i}:00:00.000Z`,
    chat: sender,
    fromMe: i === 0,
    id: `${unit}-${i}`,
    sender: i === 0 ? "me" : sender,
    source: "whatsapp",
    text,
  })),
  text: `Shop plumbing\n${texts.map((t, i) => `0${i}:00 ${i === 0 ? "me" : sender}: ${t}`).join("\n")}`,
  unit: unitOf(unit, "whatsapp", sender),
});

test("a day's unknown people: chat senders no handle maps, names lifelog gave and a mail's sender writing in person, never a known one, a list's mail or a numbered voice", () => {
  const a = chat("unit_1", "+33600000001", ["Ok ?", "Je passe demain"]);
  const b = chat("unit_2", "+33600000002", ["Merci", "De rien"]);
  const mailOf = (unit: string, sender: string, bulk: boolean): Built => {
    const c = chat(unit, sender, ["Hi", "Invoice"]);
    return {
      ...c,
      messages: c.messages.map((m) => ({ ...m, bulk, source: "mail" })),
      unit: {
        ...unitOf(unit, "mail", sender),
        people: [`unknown:${sender}`],
      },
    };
  };
  // A notary writing in person is someone to place by her address (case parity-notary-mail-sender).
  const notary = mailOf("unit_3", "anna.notary@office.example", false);
  const list = mailOf("unit_4", "news@shop.example", true);
  const asked: (string | undefined)[] = [];
  const unknown = unknownIn([a, b, notary, list], (s, from) => {
    asked.push(from);
    return s === "+33600000002";
  });
  // Each sender is read from its unit's source, so its kind decides its key (#708).
  expect(asked).toContain(a.unit.source);
  expect(
    [...unknown].map(([k, seen]) => [k, seen.map((x) => x.unit.id)])
  ).toEqual([
    ["+33600000001", ["unit_1"]],
    ["Cédric", ["unit_1", "unit_2"]],
    ["anna.notary@office.example", ["unit_3"]],
  ]);
});

test("an answer is kept only for a name or handle we asked about, with a quote in the text of a unit it appears in", () => {
  const seen = chat("unit_1", "+33600000001", [
    "Ok ?",
    "Je passe demain pour l'évier de la boutique",
  ]);
  const ctx = {
    areas: new Map([["shop", "shop"]]),
    at: "2026-10-14T00:00:00.000Z",
    madeBy: {
      engine: "codex" as const,
      model: "m",
      prompt: "memory-episodes.v3",
      run: "r",
    },
    people: new Set(["person:claire", "person:inf_earlier"]),
    projects: new Set(["bakery"]),
    resolve: (s: string) =>
      s === "+33600000001" ? "person:inf_earlier" : null,
    taken: new Set(["inf_plumber"]),
    units: [seen],
    unknown: new Map([["+33600000001", [seen]]]),
  };
  const say = (over: Record<string, unknown>) => ({
    area: "Shop",
    confidence: 0.7,
    evidence: [{ quote: "je passe demain pour l'évier", unit: "unit_1" }],
    key: "+33600000001",
    name: "Plumber",
    project: "nope",
    relation: "plumber changing the shop sink",
    ...over,
  });
  const [r, ...rest] = checkPeople(
    [
      say({}),
      say({ name: "Again" }),
      say({ key: "+33699999999" }),
      say({ evidence: [{ quote: "something never said", unit: "unit_1" }] }),
    ],
    ctx
  );
  expect(rest).toEqual([]);
  expect(r?.evidence).toEqual([
    { quote: "Je passe demain pour l'évier", unit: "unit_1" },
  ]);
  expect([r?.area, r?.project, r?.namesAndHandles]).toEqual([
    "shop",
    null,
    ["+33600000001"],
  ]);
  // "inf_plumber" was taken: the id gets a suffix, and never starts like a truth id.
  expect(r?.id).toMatch(SUFFIXED);
  expect(
    checkPeople(
      [say({ evidence: [{ quote: "je passe demain", unit: "unit_9" }] })],
      ctx
    )
  ).toEqual([]);
  // A link to anyone the call was shown, but not off the map and not the key's own earlier guess.
  const linked = (person: string) =>
    checkPeople([say({ person })], ctx)[0]?.person;
  expect(linked("person:claire")).toBe("person:claire");
  expect(linked("person:inf_plumber")).toBeNull();
  expect(linked("person:inf_earlier")).toBeNull();
  expect(
    checkPeople([say({ key: "Cédric", person: "person:inf_earlier" })], {
      ...ctx,
      unknown: new Map([["Cédric", [seen]]]),
    })[0]?.person
  ).toBe("person:inf_earlier");
  // `isOrganization` is always written.
  expect(checkPeople([say({})], ctx)[0]?.isOrganization).toBe(false);
  expect(
    checkPeople([say({ isOrganization: true })], ctx)[0]?.isOrganization
  ).toBe(true);
  expect(inferredId("", "k", new Set())).toBe("inf_person");
});

test("one record per person: the other written forms join its namesAndHandles, and a later entry for one is dropped", () => {
  const seen = chat("unit_1", "+33600000001", ["Ok ?", "Je passe demain"]);
  const ctx = {
    areas: new Map<string, string>(),
    at: "2026-10-14T00:00:00.000Z",
    madeBy: {
      engine: "codex" as const,
      model: "m",
      prompt: "memory-episodes.v13",
      run: "r",
    },
    people: new Set<string>(),
    projects: new Set<string>(),
    resolve: () => null,
    taken: new Set<string>(),
    units: [seen],
    unknown: new Map([
      ["+33600000001", [seen]],
      ["Cédric", [seen]],
    ]),
  };
  const say = (over: Record<string, unknown>) => ({
    confidence: 0.7,
    evidence: [{ quote: "Je passe demain", unit: "unit_1" }],
    key: "Cédric",
    name: "Cédric",
    relation: "plumber",
    ...over,
  });
  const records = checkPeople(
    [
      say({ otherForms: ["+33600000001", "Cédric"] }),
      say({ key: "+33600000001" }),
    ],
    ctx
  );
  expect(records.map((r) => r.namesAndHandles)).toEqual([
    ["Cédric", "+33600000001"],
  ]);
});

test("a name the call volunteers is kept only with a quote in the day's units that holds it, and only when linked or settled", () => {
  const seen = chat("unit_1", "+33600000001", [
    "Ok ?",
    "Dr Ploum du cabinet vous attend",
  ]);
  const ctx = {
    areas: new Map<string, string>(),
    at: "2026-10-14T00:00:00.000Z",
    madeBy: {
      engine: "codex" as const,
      model: "m",
      prompt: "memory-episodes.v13",
      run: "r",
    },
    people: new Set(["person:claire"]),
    projects: new Set<string>(),
    resolve: () => null,
    taken: new Set<string>(),
    units: [seen],
    unknown: new Map<string, Built[]>(),
  };
  const say = (over: Record<string, unknown>) => ({
    confidence: 0.5,
    evidence: [{ quote: "Dr Ploum du cabinet", unit: "unit_1" }],
    key: "Ploum",
    name: "Dr Ploum",
    relation: "doctor",
    ...over,
  });
  const kept = (over: Record<string, unknown>) =>
    checkPeople([say(over)], ctx).length;
  // Unsure and unlinked: not kept.
  expect(kept({})).toBe(0);
  expect(kept({ person: "person:claire" })).toBe(1);
  expect(kept({ isOrganization: true })).toBe(1);
  expect(kept({ confidence: 0.9 })).toBe(1);
  // The quote must hold the name, and be in a unit of the day.
  expect(
    kept({ confidence: 0.9, evidence: [{ quote: "Ok ?", unit: "unit_1" }] })
  ).toBe(0);
  expect(
    kept({
      confidence: 0.9,
      evidence: [{ quote: "Dr Ploum du cabinet", unit: "unit_9" }],
    })
  ).toBe(0);
});

test("a name or handle is asked about until it reads as someone in truth/ or as a guess judged against the directory", () => {
  const guess = (
    nameOrHandle: string,
    isOrganization?: boolean
  ): InferredPerson => ({
    area: null,
    at: "2026-10-01T00:00:00.000Z",
    confidence: 0.7,
    evidence: [{ quote: "q", unit: "unit_000000000001" }],
    id: `inf_${nameOrHandle.toLowerCase()}`,
    ...(isOrganization !== undefined ? { isOrganization } : {}),
    madeBy: { engine: "codex", model: "m", prompt: "p", run: "r" },
    name: nameOrHandle,
    namesAndHandles: [nameOrHandle],
    project: null,
    relation: "contact",
    schemaVersion: 1,
  });
  const reads: Record<string, string> = {
    Bob: "person:inf_bob",
    Claire: "person:claire",
    Dan: "person:inf_dan",
    Eve: "person:inf_eve",
  };
  const answered = answeredBy(
    (s: string) => reads[s] ?? null,
    [guess("Bob"), guess("Dan", false), guess("Eve", true)]
  );
  const handles = ["@line__u91_abc:bridge.example", "_u91_abc"];
  const judged = answeredBy(
    () => "person:inf_kit",
    [{ ...guess("Kit", false), namesAndHandles: handles }]
  );
  expect(handles.map((h) => judged(h))).toEqual([true, true]);
  expect(judged("_u92_abc")).toBe(false);
  expect(
    ["Claire", "Bob", "Dan", "Eve", "Zed"].map((s) => answered(s))
  ).toEqual([true, false, true, true, false]);
});

test("an older guess whose evidence is in the day's units is asked again with them, until a v9 call judges its name", () => {
  const seen = chat("unit_1", "+33600000001", ["Ok ?", "Miss Dana pays"]);
  const other = chat("unit_2", "+33600000002", ["Hi"]);
  const prior = (
    id: string,
    key: string,
    unit: string,
    isOrganization?: boolean
  ): InferredPerson => ({
    area: null,
    at: "2026-10-01T00:00:00.000Z",
    confidence: 0.7,
    evidence: [{ quote: "q", unit }],
    id,
    ...(isOrganization !== undefined ? { isOrganization } : {}),
    madeBy: { engine: "codex", model: "m", prompt: "p", run: "r" },
    name: key,
    namesAndHandles: [key],
    project: null,
    relation: "contact",
    schemaVersion: 1,
  });
  let resolve = (_: string): string | null => null;
  const asked = (inferred: InferredPerson[]) =>
    [...oldGuessesIn([seen, other], inferred, resolve)].map(([k, b]) => [
      k,
      b.map((x) => x.unit.id),
    ]);
  expect(asked([prior("inf_a", "Miss Dana", "unit_1")])).toEqual([
    ["Miss Dana", ["unit_1"]],
  ]);
  // Judged since (by this key), or evidence on another day: not asked.
  expect(
    asked([
      prior("inf_a", "Miss Dana", "unit_1"),
      prior("inf_b", "Miss Dana", "unit_1", false),
    ])
  ).toEqual([]);
  expect(asked([prior("inf_c", "Eve", "unit_9")])).toEqual([]);
  // A name that now reads as someone who is not a guess is not asked; one that reads as a guess is.
  resolve = () => "person:claire";
  expect(asked([prior("inf_a", "Miss Dana", "unit_1")])).toEqual([]);
  resolve = () => "person:inf_a";
  expect(asked([prior("inf_a", "Miss Dana", "unit_1")])).toHaveLength(1);
});

test("the earlier guess a key reads as is shown to the call; truth/ and nothing are not", () => {
  expect(earlierGuessOf("person:inf_kit")).toBe("person:inf_kit");
  expect(earlierGuessOf("person:claire")).toBeUndefined();
  expect(earlierGuessOf(null)).toBeUndefined();
});

test('a key is never empty, and a volunteered name is found as a whole word: "Al" is not in "also"', () => {
  const seen = chat("unit_1", "+33600000001", ["Ok ?", "also Al Ploum comes"]);
  const ctx = {
    areas: new Map<string, string>(),
    at: "2026-10-14T00:00:00.000Z",
    madeBy: {
      engine: "codex" as const,
      model: "m",
      prompt: "memory-episodes.v13",
      run: "r",
    },
    people: new Set(["person:claire"]),
    projects: new Set<string>(),
    resolve: () => null,
    taken: new Set<string>(),
    units: [seen],
    unknown: new Map<string, Built[]>(),
  };
  const say = (key: string, quote: string) => ({
    confidence: 0.9,
    evidence: [{ quote, unit: "unit_1" }],
    key,
    name: "Al",
    person: "person:claire",
    relation: "someone",
  });
  expect(checkPeople([say("", "also Al")], ctx)).toEqual([]);
  expect(checkPeople([say("Al", "also")], ctx)).toEqual([]);
  expect(checkPeople([say("Al", "also Al Ploum")], ctx)).toHaveLength(1);
});
