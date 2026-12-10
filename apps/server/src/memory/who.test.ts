import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { appendJsonl } from "../core/files";
import { AGENT_WORD } from "../core/names";
import { LedgerEntry } from "../records/ledger-entry";
import { Unresolved } from "../records/observation";
import type { SourceEvent } from "../records/source";
import { Person } from "../records/truth";
import { BRIDGES } from "../sources/matrix-homeserver";
import { readWhatsappLidPhones } from "../sources/whatsapp-lids";
import {
  action,
  inferred,
  people as mapped,
  said,
} from "../test-data/record-fixtures";
import { readAgent } from "./agent-source";
import { LEDGER, UNRESOLVED } from "./memory-files";
import { PERSON_PICTURES_INDEX } from "./party";
import { inferredId } from "./people";
import { peopleStampOf } from "./people-stamp";
import { nameKey } from "./unit-names";
import { messageUnits } from "./units";
import { decisionSubjectOf, voiceDecisionRefOf } from "./voice-guesses";
import {
  foldsOf,
  meant,
  namedLike,
  nearNames,
  readUnresolvedPeople,
  voicePersonOf,
  who,
} from "./who";

const INFERRED_ID = /^inf_[a-z0-9-]+$/;

test("person: a name two people go by lists both, with relation and count", () => {
  const people = [
    {
      aliases: ["Claire"],
      id: "claire",
      name: "Claire Dupont",
      relation: "half-sister",
    },
    {
      aliases: ["Claire"],
      id: "claire-friend",
      name: "Claire (friend)",
      relation: "ex (casual), friend",
    },
    {
      aliases: ["Zoé"],
      id: "zoe",
      name: "Zoé Dupont",
      relation: "half-sister",
    },
  ];
  const matches = namedLike("claire", people);
  expect(matches.map((p) => p.id)).toEqual(["claire", "claire-friend"]);
  expect(namedLike("claire-friend", people)).toHaveLength(1);
  expect(namedLike("Zoe", people)).toHaveLength(1);
});

test("person: a misheard or misspelled name lists the names near it, never a guess", () => {
  const people = [
    { aliases: ["Joel", "Joël"], id: "joel", name: "Joël Marchand" },
    { aliases: [], id: "noel", name: "Noel" },
    { aliases: ["Ines"], id: "ines", name: "Inès Fabre" },
  ];
  expect(nearNames("Joelle", people).map((p) => p.id)).toEqual(["joel"]);
  expect(nearNames("Jowl", people).map((p) => p.id)).toEqual(["joel"]);
  expect(nearNames("Joël Marchant", people).map((p) => p.id)).toEqual(["joel"]);
  expect(nearNames("Joe", people).map((p) => p.id)).toEqual(["joel"]);
  // A name of four letters or fewer allows one edit only: "Nil" is two from "Noel".
  expect(nearNames("Nil", people)).toEqual([]);
  expect(nearNames("Zebulon", people)).toEqual([]);
});

test("a name means who it resolves to, listed first among those going by it; a name nothing resolves means no one", () => {
  const people = [
    { aliases: ["Claire"], id: "claire", name: "Claire Dupont" },
    { aliases: ["Claire"], id: "claire-friend", name: "Claire (friend)" },
    { aliases: [], id: "ann", name: "Ann Kerr" },
  ];
  const mean = (name: string, resolve: (s: string) => string | null) =>
    meant(name, {
      canon: (r: string) => r,
      outsideDirectory: [],
      resolve,
      truth: { organizations: [], people } as never,
    });
  const ids = (m: ReturnType<typeof mean>) => [
    m.known,
    m.same.map((p) => p.id),
  ];
  // He said this Claire is his friend (`this-is`): she is the one, listed first.
  expect(
    ids(mean("Claire", (s) => (s === "Claire" ? "person:claire-friend" : null)))
  ).toEqual(["claire-friend", ["claire-friend", "claire"]]);
  expect(ids(mean("Claire", () => null))).toEqual([
    "claire",
    ["claire", "claire-friend"],
  ]);
  // A name he said is Ann: she is meant and listed first, though she goes by another name.
  expect(ids(mean("Claire", () => "person:ann"))).toEqual([
    "ann",
    ["ann", "claire", "claire-friend"],
  ]);
  expect(ids(mean("Clai", () => null))).toEqual([undefined, []]);
});

test("a GitHub login is a handle whatever its case: the sender in either case resolves to the person", () => {
  const rem = Person.parse({
    handles: { github: "AnaKerr" },
    id: "ana-gh",
    name: "Ana Kerr",
  });
  const { resolve } = foldsOf([...mapped, rem], [], [], []);
  expect(resolve("anakerr")).toBe("person:ana-gh");
  expect(resolve("AnaKerr")).toBe("person:ana-gh");
});

test("names resolve cheapest first: handles, then names and aliases, else nothing", () => {
  const { resolve } = foldsOf(mapped, [], [], []);
  expect(resolve("+66600000001")).toBe("person:dad");
  expect(resolve("pops")).toBe("person:dad");
  expect(resolve("Jean (Me)")).toBe("person:me");
  expect(resolve("Annesophie")).toBeNull();
});

test("a name he said of one conversation reads so only there: another David stays no one's", () => {
  const { resolve } = foldsOf(
    mapped,
    [],
    [
      said({
        inConversation: "voice|call-trocknerheld",
        kind: "this-is",
        nameOrHandle: "David",
        person: "person:gaston",
      }),
    ],
    []
  );
  expect(resolve("David", "voice", "voice|call-trocknerheld")).toBe(
    "person:gaston"
  );
  // The other chat's David (a different person), and a read that names no conversation.
  expect(resolve("David", "voice", "voice|call-bloom")).toBeNull();
  expect(resolve("David", "voice")).toBeNull();
  // Ruling the name out everywhere (the old global line) leaves his word about this conversation standing.
  const ruled = foldsOf(
    mapped,
    [],
    [
      said({
        kind: "not-this-person",
        nameOrHandle: "David",
        person: "person:gaston",
      }),
      said({
        inConversation: "voice|call-trocknerheld",
        kind: "this-is",
        nameOrHandle: "David",
        person: "person:gaston",
      }),
    ],
    []
  );
  expect(ruled.resolve("David", "voice", "voice|call-trocknerheld")).toBe(
    "person:gaston"
  );
  expect(ruled.resolve("David", "voice", "voice|call-bloom")).toBeNull();
  // A line with no scope keeps its old meaning: everywhere.
  const global = foldsOf(
    mapped,
    [],
    [said({ kind: "this-is", nameOrHandle: "David", person: "person:gaston" })],
    []
  );
  expect(global.resolve("David", "voice", "voice|call-bloom")).toBe(
    "person:gaston"
  );
});

test("a surface resolves to what the owner said, else truth, else a confident inferred person, never against a correction", () => {
  const inferredPeople = [
    inferred("inf_plumber", ["+33611111111", "Plombier"]),
    inferred("inf_maybe", ["+33622222222"], 0.3),
  ];
  const { resolve } = foldsOf(
    mapped,
    inferredPeople,
    [
      said({
        kind: "this-is",
        nameOrHandle: "+33633333333",
        person: "person:gaston",
      }),
      said({
        kind: "not-this-person",
        nameOrHandle: "Pops",
        person: "person:dad",
      }),
      said({
        from: "person:inf_plumber",
        kind: "same-person",
        to: "person:gaston",
      }),
    ],
    []
  );
  expect(resolve("+33633333333")).toBe("person:gaston");
  expect(resolve("+66600000001")).toBe("person:dad");
  // The model's guess is used, and folded into the person the owner says it is.
  expect(resolve("plombier")).toBe("person:gaston");
  expect(resolve("+33622222222")).toBeNull();
  expect(resolve("Pops")).toBeNull();
  expect(foldsOf(mapped, inferredPeople, [], []).resolve("plombier")).toBe(
    "person:inf_plumber"
  );
  expect(
    foldsOf(
      [],
      [],
      [said({ from: "person:a", kind: "same-person", to: "person:a" })],
      []
    ).canon("person:a")
  ).toBe("person:a");
});

test("a surface the call linked to someone in truth/ is them, and so is every guess going by it, until he says otherwise", () => {
  const linked = (confidence: number) => ({
    ...inferred("inf_gas-1", ["Gas B"], confidence),
    person: "person:gaston",
  });
  // An older guess for the same surface, with a page of its own: the newest confident answer decides.
  const older = inferred("inf_gas", ["Gas B", "+33644444444"]);
  const both = [older, linked(0.6)];
  expect(foldsOf(mapped, both, [], []).resolve("Gas B")).toBe("person:gaston");
  expect(foldsOf([], both, [], []).canon("person:inf_gas")).toBe(
    "person:gaston"
  );
  expect(foldsOf(mapped, both, [], []).resolve("+33644444444")).toBe(
    "person:gaston"
  );
  // Unsure, the link is not used; a newer confident answer with no link takes it back, and every id the surface was
  // given reads as that answer (one surface, one person).
  expect(
    foldsOf([], [older, linked(0.4)], [], []).canon("person:inf_gas")
  ).toBe("person:inf_gas");
  const unlinked = foldsOf(
    [],
    [older, linked(0.6), inferred("inf_gas-2", ["Gas B"])],
    [],
    []
  ).canon;
  expect(unlinked("person:inf_gas")).toBe("person:inf_gas-2");
  expect(unlinked("person:inf_gas-1")).toBe("person:inf_gas-2");
  // His word on the surface beats the link.
  const not = said({
    kind: "not-this-person",
    nameOrHandle: "Gas B",
    person: "person:gaston",
  });
  expect(foldsOf([], both, [not], []).canon("person:inf_gas")).toBe(
    "person:inf_gas-1"
  );
  expect(foldsOf(mapped, both, [not], []).resolve("Gas B")).toBe(
    "person:inf_gas-1"
  );
  // A surface that is a name in the directory reads as them, and so does a guess made for it before.
  expect(
    foldsOf(mapped, [inferred("inf_gaston-x", ["Gaston"])], [], []).canon(
      "person:inf_gaston-x"
    )
  ).toBe("person:gaston");
});

test("a loop of folds reads as its best ref by tier, a chain as its end, and none of them spins", () => {
  const link = (from: string, to: string) =>
    said({ from, kind: "same-person", to });
  // A loop between a guess and a card, and one between two guesses.
  const { canon } = foldsOf(
    [],
    [],
    [
      link("person:inf_b", "person:con_z"),
      link("person:con_z", "person:inf_b"),
      link("person:inf_d", "person:inf_c"),
      link("person:inf_c", "person:inf_d"),
      link("person:inf_e", "person:inf_c"),
    ],
    []
  );
  expect(canon("person:inf_b")).toBe("person:con_z");
  expect(canon("person:con_z")).toBe("person:con_z");
  expect(canon("person:inf_d")).toBe("person:inf_c");
  expect(canon("person:inf_e")).toBe("person:inf_c");
  // A loop through truth/ reads as truth/; a chain inf, inf, card, truth ends at truth/.
  const looped = foldsOf(
    [],
    [],
    [link("person:a", "person:inf_f"), link("person:inf_f", "person:a")],
    []
  ).canon;
  expect(looped("person:inf_f")).toBe("person:a");
  const chain = foldsOf(
    [],
    [],
    [
      link("person:inf_g", "person:inf_h"),
      link("person:inf_h", "person:con_y"),
      link("person:con_y", "person:ann"),
    ],
    []
  ).canon;
  expect(chain("person:inf_g")).toBe("person:ann");
});

test("a WhatsApp lid its bridge maps to a phone reads as that phone's person, and a guess made for it folds into them; his word on the lid keeps the phone out", () => {
  const lid = "70001@lid";
  const lidPhones = new Map([[lid, "+66600000001"]]);
  const guess = inferred("inf_lid", [lid]);
  const folds = foldsOf(mapped, [guess], [], [], lidPhones);
  expect(folds.resolve(lid)).toBe("person:dad");
  expect(folds.canon("person:inf_lid")).toBe("person:dad");
  // A phone no one goes by: the lid stays its guess.
  expect(
    foldsOf(mapped, [guess], [], [], new Map([[lid, "+66600000777"]])).resolve(
      lid
    )
  ).toBe("person:inf_lid");
  // No map: the lid is only its guess.
  expect(foldsOf(mapped, [guess], [], []).resolve(lid)).toBe("person:inf_lid");
  // His word on the lid, either way, beats the bridge's phone.
  const isGaston = said({
    kind: "this-is",
    nameOrHandle: lid,
    person: "person:gaston",
  });
  expect(foldsOf(mapped, [guess], [isGaston], [], lidPhones).resolve(lid)).toBe(
    "person:gaston"
  );
  const notDad = said({
    kind: "not-this-person",
    nameOrHandle: lid,
    person: "person:dad",
  });
  // His word against someone on the lid keeps the bridge's phone out entirely: neither the lid nor its guess reaches them.
  const ruled = foldsOf(mapped, [guess], [notDad], [], lidPhones);
  expect(ruled.resolve(lid)).toBe("person:inf_lid");
  expect(ruled.canon("person:inf_lid")).toBe("person:inf_lid");
});

test("one bridged user in Beeper's form and in Life's own bridge's reads as one key", () => {
  const guess = inferred("inf_kit", ["@line__u91_abc:beeper.local"]);
  const { resolve } = foldsOf([], [guess], [], []);
  expect(resolve("_u91_abc")).toBe("person:inf_kit");
  expect(resolve("@line__u91_abc:beeper.local")).toBe("person:inf_kit");
  expect(resolve("_u92_abc")).toBeNull();
});

test("a name in another script resolves to its own person only, never every word of any script", () => {
  const thai = {
    card: "card-thai",
    handles: [],
    id: "contact_thai",
    name: "สมชาย ใจดี",
  };
  const truth = [
    Person.parse({ aliases: [], id: "ivan", name: "Иван Петров" }),
    Person.parse({ aliases: [], id: "gaston", name: "Gaston Roy" }),
  ];
  const { resolve } = foldsOf(truth, [], [], [thai]);
  expect(resolve("Иван Петров")).toBe("person:ivan");
  expect(resolve("สมชาย ใจดี")).toBe("person:contact_thai");
  expect(resolve("gaston roy")).toBe("person:gaston");
  for (const word of ["แม่", "王", "Москва", "()", "!!"]) {
    expect(resolve(word)).toBeNull();
  }
});

test("nameKey folds Latin accents and keeps every script's letters apart", () => {
  expect(nameKey("Élodie")).toBe(nameKey("elodie"));
  expect(nameKey("sœur")).toBe("sœur");
  const names = ["สมชาย ใจดี", "王小明", "Иван Петров"];
  expect(names.every((n) => nameKey(n) !== "")).toBe(true);
  expect(new Set(names.map(nameKey)).size).toBe(names.length);
  expect(nameKey("น้ำ")).not.toBe(nameKey("นำ"));
  expect(nameKey("Maman ❤️")).toBe(nameKey("Maman"));
  expect(nameKey("❤️")).toBe("");
});

test("an inferred id from a Thai name is still a plain slug", () => {
  expect(inferredId("สมชาย ใจดี", "k", new Set())).toMatch(INFERRED_ID);
});

afterAll(() => {
  rmSync(LEDGER, { force: true });
  rmSync(UNRESOLVED, { force: true });
});

test("an agent's own name opening its report is no unresolved person; other names and other units keep their row", () => {
  mkdirSync(dirname(LEDGER), { recursive: true });
  rmSync(LEDGER, { force: true });
  rmSync(UNRESOLVED, { force: true });
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { agent: "Orbit", confidence: "high" },
      id: "entry_aaaaaaaaaaaa",
      instruction: {
        at: "2026-10-20T14:50:00.000Z",
        quote: "find it",
        ref: "j:1",
      },
      kind: "ask",
      target: AGENT_WORD,
      via: "watch",
    }),
    action({
      after: { outcome: "found", state: "done" },
      at: "2026-10-20T14:55:00.000Z",
      id: "entry_bbbbbbbbbbbb",
      kind: "update",
      target: "entry_aaaaaaaaaaaa",
      via: "connector",
    }),
  ]);
  const [report] = readAgent(new Date(0));
  const agentUnit = messageUnits([report as SourceEvent], () => null)[0]?.unit
    .id as string;
  const row = (unit: string, nameAsWritten: string) => ({
    at: "2026-10-21T10:00:00.000Z",
    date: "2026-10-20",
    nameAsWritten,
    observation: "obs_000000000001",
    schemaVersion: 1 as const,
    unit,
    via: "model" as const,
  });
  appendJsonl(UNRESOLVED, Unresolved, [
    row(agentUnit, "orbit"),
    row(agentUnit, "Mira"),
    row("unit_000000000009", "Orbit"),
  ]);
  return readUnresolvedPeople().then((rows) =>
    expect(rows.map((r) => [r.unit, r.nameAsWritten])).toEqual([
      [agentUnit, "Mira"],
      ["unit_000000000009", "Orbit"],
    ])
  );
});

test("a lifelog person id is who the id resolves to, else who the name lifelog gave it resolves to", () => {
  const resolve = (s: string) =>
    ({ Dana: "person:dana", p1: "person:ann" })[s] ?? null;
  expect(voicePersonOf(resolve, "p1", "Dana")).toBe("person:ann");
  expect(voicePersonOf(resolve, "p9", "Dana")).toBe("person:dana");
  expect(voicePersonOf(resolve, "p9", null)).toBeNull();
  expect(voicePersonOf(resolve, null, "Dana")).toBe("person:dana");
});

test("a voice card's subject is its ref up to the first ~, whatever suggestion it carries", () => {
  const no = { names: new Map(), refOf: (r: string) => r, resolve: () => null };
  const item = { id: "g1", voices: [{ jobId: "j1", speakerLabel: "A" }] };
  const ref = voiceDecisionRefOf(no as never, item as never);
  expect(decisionSubjectOf(ref)).toBe("voice:g1");
  expect(ref.startsWith(`${decisionSubjectOf(ref)}~`)).toBe(true);
  expect(decisionSubjectOf("dec_1")).toBe("dec_1");
});

test("a line's speaker with no name set is labelled by the name of its ref, never by an id a model would copy", () => {
  const nameOf = (r: string) => (r === "person:gran" ? "Dana Reyes" : r);
  expect(who({ speaker: "person:gran" }, nameOf)).toBe("Dana Reyes");
  expect(who({ speaker: "person:gran", speakerName: "Dana" }, nameOf)).toBe(
    "Dana"
  );
  expect(who({ speaker: "person:gran" })).toBe("gran");
});

// Regression case watch-person-ref-matches: a ref is that person, folded, never read as a name.
test("a person ref means that person by id, after folding; a name his `this-is` points elsewhere never hijacks it", () => {
  const people = [
    { aliases: ["Claire"], id: "claire", name: "Claire Dupont" },
    { aliases: ["Claire"], id: "claire-friend", name: "Claire (friend)" },
  ];
  const mean = (ref: string) =>
    meant(ref, {
      canon: (r: string) => (r === "person:con_old" ? "person:claire" : r),
      outsideDirectory: [],
      resolve: (s) =>
        s === "Claire" || s === "claire" ? "person:claire-friend" : null,
      truth: { organizations: [], people } as never,
    });
  expect(mean("person:claire").known).toBe("claire");
  expect(mean("person:con_old").known).toBe("claire");
  expect(mean("person:nobody").known).toBeUndefined();
});

test("the people stamp moves when a file readPeople reads changes, and only then", () => {
  const kept = existsSync(PERSON_PICTURES_INDEX)
    ? readFileSync(PERSON_PICTURES_INDEX)
    : null;
  try {
    const before = peopleStampOf();
    expect(peopleStampOf()).toBe(before);
    mkdirSync(dirname(PERSON_PICTURES_INDEX), { recursive: true });
    writeFileSync(PERSON_PICTURES_INDEX, `${kept ?? "{}"} `);
    expect(peopleStampOf()).not.toBe(before);
  } finally {
    if (kept) {
      writeFileSync(PERSON_PICTURES_INDEX, kept);
    } else {
      rmSync(PERSON_PICTURES_INDEX, { force: true });
    }
  }
});

test("the people stamp moves with the lid map's rows, never with another bridge write, and with WhatsApp turned off", () => {
  const bridges = join(BRIDGES, "..", `wa-${crypto.randomUUID()}`);
  mkdirSync(join(bridges, "whatsapp"), { recursive: true });
  const db = new Database(join(bridges, "whatsapp", "whatsapp.db"));
  try {
    db.run("create table message (id text)");
    db.run(
      "create table whatsmeow_lid_map (lid text primary key, pn text unique not null)"
    );
    db.run("insert into whatsmeow_lid_map values ('900', '155')");
    const stampNow = () =>
      peopleStampOf(readWhatsappLidPhones(bridges, bridges));
    const before = stampNow();
    db.run("insert into message values ('m1')");
    expect(stampNow()).toBe(before);
    expect(peopleStampOf(new Map())).not.toBe(before);
    db.run("insert into whatsmeow_lid_map values ('901', '156')");
    expect(stampNow()).not.toBe(before);
  } finally {
    db.close();
    rmSync(bridges, { force: true, recursive: true });
  }
});
