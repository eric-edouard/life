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

import { Person } from "../../records/people-file";
import type { Unit } from "../../records/unit";
import { BRIDGES } from "../../sources/matrix/matrix-homeserver";
import { readWhatsappLidPhones } from "../../sources/whatsapp/whatsapp-lids";
import {
  inferred,
  people as mapped,
  said,
  unit,
} from "../../test-data/record-fixtures";
import { inferredId } from "../episodes/episode-people";
import { PERSON_PICTURES_INDEX } from "../identity/party";
import { nameKey } from "../identity/unit-names";
import { CLOSENESS, LEDGER, UNRESOLVED } from "../store/memory-paths";
import { readPeopleStamp } from "./people-stamp";
import { meant } from "./read-people";
import { requestSubjectOf, voiceConfirmationRefOf } from "./voice-guesses";
import {
  chatHandles,
  foldsOf,
  namedLike,
  nearNames,
  renamed,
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
    Person.parse({ aliases: ["Claire"], id: "claire", name: "Claire Dupont" }),
    Person.parse({
      aliases: ["Claire"],
      id: "claire-friend",
      name: "Claire (friend)",
    }),
    Person.parse({ aliases: [], id: "ann", name: "Ann Kerr" }),
  ];
  const mean = (name: string, resolve: (s: string) => string | null) =>
    meant(name, {
      canon: (r: string) => r,
      outsideDirectory: [],
      resolve,
      truth: { organizations: [], people },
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
        inConversation: "voice|call-harbor",
        kind: "this-is",
        nameOrHandle: "David",
        person: "person:gaston",
      }),
    ],
    []
  );
  expect(resolve("David", "voice", "voice|call-harbor")).toBe("person:gaston");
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
        inConversation: "voice|call-harbor",
        kind: "this-is",
        nameOrHandle: "David",
        person: "person:gaston",
      }),
    ],
    []
  );
  expect(ruled.resolve("David", "voice", "voice|call-harbor")).toBe(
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

test("an inferred person resolves by both recorded handles without extracting a handle from another id", () => {
  const full = "@line__u91_abc:bridge.example";
  const single = inferred("inf_kit", [full]);
  expect(foldsOf([], [single], [], []).resolve("_u91_abc")).toBeNull();
  const guess = inferred("inf_kit", [full, "_u91_abc"]);
  const { resolve } = foldsOf([], [guess], [], []);
  expect(resolve("_u91_abc")).toBe("person:inf_kit");
  expect(resolve(full)).toBe("person:inf_kit");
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
  const item = {
    clips: [],
    conversations: 1,
    evidence: [],
    id: "g1",
    isLikely: false,
    kind: "new_person" as const,
    likely: [],
    name: null,
    personId: null,
    voices: [{ conversationId: "c1", jobId: "j1", speakerLabel: "A" }],
    words: 100,
  };
  const ref = voiceConfirmationRefOf(no, item);
  expect(requestSubjectOf(ref)).toBe("voice:g1");
  expect(ref.startsWith(`${requestSubjectOf(ref)}~`)).toBe(true);
  expect(requestSubjectOf("dec_1")).toBe("dec_1");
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
    Person.parse({ aliases: ["Claire"], id: "claire", name: "Claire Dupont" }),
    Person.parse({
      aliases: ["Claire"],
      id: "claire-friend",
      name: "Claire (friend)",
    }),
  ];
  const mean = (ref: string) =>
    meant(ref, {
      canon: (r: string) => (r === "person:con_old" ? "person:claire" : r),
      outsideDirectory: [],
      resolve: (s) =>
        s === "Claire" || s === "claire" ? "person:claire-friend" : null,
      truth: { organizations: [], people },
    });
  expect(mean("person:claire").known).toBe("claire");
  expect(mean("person:con_old").known).toBe("claire");
  expect(mean("person:nobody").known).toBeUndefined();
});

test("the people stamp moves when a file readPeople reads changes, and only then", () => {
  const kept = existsSync(PERSON_PICTURES_INDEX)
    ? readFileSync(PERSON_PICTURES_INDEX)
    : null;
  const keptCloseness = existsSync(CLOSENESS) ? readFileSync(CLOSENESS) : null;
  try {
    const before = readPeopleStamp();
    expect(readPeopleStamp()).toBe(before);
    mkdirSync(dirname(PERSON_PICTURES_INDEX), { recursive: true });
    writeFileSync(
      PERSON_PICTURES_INDEX,
      `${kept === null ? "{}" : kept.toString("utf8")} `
    );
    expect(readPeopleStamp()).not.toBe(before);
    const afterPic = readPeopleStamp();
    mkdirSync(dirname(CLOSENESS), { recursive: true });
    writeFileSync(
      CLOSENESS,
      `${keptCloseness === null ? "" : keptCloseness.toString("utf8")}\n`
    );
    expect(readPeopleStamp()).not.toBe(afterPic);
  } finally {
    if (kept) {
      writeFileSync(PERSON_PICTURES_INDEX, kept);
    } else {
      rmSync(PERSON_PICTURES_INDEX, { force: true });
    }
    if (keptCloseness) {
      writeFileSync(CLOSENESS, keptCloseness);
    } else {
      rmSync(CLOSENESS, { force: true });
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
      readPeopleStamp(readWhatsappLidPhones(bridges, bridges));
    const before = stampNow();
    db.run("insert into message values ('m1')");
    expect(stampNow()).toBe(before);
    expect(readPeopleStamp(new Map())).not.toBe(before);
    db.run("insert into whatsmeow_lid_map values ('901', '156')");
    expect(stampNow()).not.toBe(before);
  } finally {
    db.close();
    rmSync(bridges, { force: true, recursive: true });
  }
});

test("renaming takes whole words only, any case, longest name first", () => {
  expect(
    renamed(
      "Zoé met ZOÉ's friend Zoéline; Zoé Martin left.",
      ["Zoé", "Zoé Martin"],
      "Lou"
    )
  ).toBe("Lou met Lou's friend Zoéline; Lou left.");
});

test("a 1:1 chat's handle by unit: iMessage handles, WhatsApp numbers and lids, never groups", () => {
  const chat = (id: string, app: string, key: string): Unit =>
    unit({ id, key, source: app });
  expect([
    ...chatHandles([
      chat("unit_1", "imessage", "+33600000000"),
      chat("unit_2", "imessage", "a@b.fr"),
      chat("unit_3", "imessage", "chat123456"),
      chat("unit_4", "whatsapp", "33600000000@s.whatsapp.net"),
      chat("unit_5", "whatsapp", "120363000@g.us"),
      chat("unit_6", "line", "!abc:matrix.local"),
      chat("unit_7", "whatsapp", "70001@lid"),
    ]),
  ]).toEqual([
    ["unit_1", "+33600000000"],
    ["unit_2", "a@b.fr"],
    ["unit_4", "+33600000000"],
    ["unit_7", "70001@lid"],
  ]);
});

test("foldsOf joins inferred ids linked across multiple handles and prefers truth/ over another guess (#5242)", () => {
  const joined = foldsOf(
    [],
    [
      inferred("inf_contractor-1", ["+33611111111", "@contractor_tg"]),
      inferred("inf_contractor-2", ["+33611111111"]),
      inferred("inf_contractor-3", ["@contractor_tg"]),
    ],
    [],
    []
  );
  expect(joined.canon("person:inf_contractor-1")).toBe(
    "person:inf_contractor-2"
  );
  expect(joined.canon("person:inf_contractor-3")).toBe(
    "person:inf_contractor-2"
  );
  expect(joined.resolve("+33611111111")).toBe(joined.resolve("@contractor_tg"));

  // When one handle points to another guess and a second handle points to truth/, both fold into truth/.
  const toTruth = foldsOf(
    mapped,
    [
      inferred("inf_gaston-1", ["@gaston_extra", "Gaston"]),
      inferred("inf_gaston-2", ["@gaston_extra"]),
    ],
    [],
    []
  );
  expect(toTruth.canon("person:inf_gaston-1")).toBe("person:gaston");
  expect(toTruth.canon("person:inf_gaston-2")).toBe("person:gaston");
});
