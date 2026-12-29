import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { EMBEDDER_MODEL, textHashOf } from "../../core/embedder";
import type { Embedder } from "../../core/embedder";
import { writeJson } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import * as locks from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import { Correction } from "../../records/correction";
import type { SourceEvent } from "../../records/source";
import { seedMatterEvents } from "../../test-data/test-matters";
import { writePassages } from "../../test-data/write-passages";
import { deletionsNow } from "../corrections/corrections";
import { cutOf, deletedEventsOf } from "../corrections/deletions";
import { readMatterNames } from "../matters/matter-index-reads";
import { readPeople } from "../people/read-people";
import { mailHits } from "../search/chat-hits";
import { embedNew } from "../search/vectors";
import { CORRECTIONS, PASSAGES, VECTORS } from "../store/memory-paths";
import { messageUnits } from "../units/build-units";
import { readPassageCandidates } from "../units/passages";
import { contentHash } from "../units/units";
import {
  hiddenSubjectsOf,
  isPersonHidden,
  isRefHidden,
  readHiddenSubjectsNow,
} from "./hidden-visibility";
import type { PhoneMemoryVisibility } from "./phone-memory-hits";
import { readPhoneMemoryHits, readPhoneNameHits } from "./phone-memory-hits";

const DAY = "2024-03-05";
const CHAT_MARKS_PATH = join(LIFE_STATE_DIR, "chat-marks.json");
const MAYA = "maya@example.test";
const SAM = "sam@example.test";

const people = {
  names: new Map([
    ["person:maya", "Maya Lind"],
    ["person:sam", "Sam Ode"],
  ]),
  resolve: (handle: string) =>
    ({
      [MAYA]: "person:maya",
      [SAM]: "person:sam",
      "Maya Lind": "person:maya",
    })[handle] ?? null,
};

const event = (id: string, more: Partial<SourceEvent>): SourceEvent => ({
  at: `${DAY}T12:00:00.000Z`,
  chat: `thread-${id}`,
  chatName: "The lease",
  fromMe: false,
  id,
  sender: SAM,
  source: "mail",
  text: "The lease\nSign the lantern lease by Friday",
  ...more,
});

const photo = (id: string, handle?: string): SourceEvent =>
  event(id, {
    chat: "photos",
    chatName: undefined,
    fromMe: true,
    photo: {
      description: "A lantern on a table",
      pictured: handle === undefined ? [] : [{ handle, name: "Someone" }],
      scenes: [],
    },
    sender: "me",
    source: "photos",
    text: "photo · A lantern on a table",
  });

const note = (id: string, more: Partial<SourceEvent> = {}): SourceEvent =>
  event(id, {
    chatName: "Garden",
    fromMe: true,
    sender: "me",
    source: "notes",
    text: "Garden\nHang the lantern by the gate",
    ...more,
  });

const write = (events: SourceEvent[]) =>
  writePassages(
    events,
    { from: DAY, to: DAY },
    [],
    Object.fromEntries(events.map((e) => [e.source, () => []]))
  );

const visibilityOf = (
  marks: Parameters<typeof hiddenSubjectsOf>[0] | null,
  resolvers: PhoneMemoryVisibility["resolvers"] = {}
): PhoneMemoryVisibility => {
  const hidden = hiddenSubjectsOf(marks ?? { chats: {}, people: {} });
  const same = (ref: string) => ref;
  return {
    hidden,
    isMatterIdHidden: (id) => hidden.matters.has(id ?? ""),
    isPersonHidden: (ref) => isPersonHidden(hidden, same, ref),
    isRefHidden: (ref) => isRefHidden(hidden, same, ref, resolvers),
    resolvers,
  };
};

const HIDDEN = { hiddenInLife: true as const };
const MAYA_HIDDEN = visibilityOf({
  chats: {},
  people: { "person:maya": HIDDEN },
});

const find = async (words: string, visibility = visibilityOf(null)) =>
  (
    await readPhoneMemoryHits(words, {
      byMeaning: false,
      limit: 5,
      people,
      visibility,
    })
  ).hits;
/** What he deleted: messages whole, or words cut from one. */
const erase = (refs: string[], cuts: [SourceEvent, string][]) =>
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: "2024-03-06T00:00:00.000Z",
      cuts: cuts.map(([e, words]) => {
        const from = e.text.indexOf(words);
        return cutOf(
          `msg:${e.source}|${e.id}`,
          e.text,
          from,
          from + words.length
        );
      }),
      kind: "deleted",
      oldHashes: [],
      refs,
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
const idsOf = (hits: { id: string }[]) => hits.map((h) => h.id);

let before: ReturnType<typeof settings>["sources"];
beforeEach(() => {
  before = settings().sources;
  setSettings({ sources: ["mail", "notes", "photos", "claude", "line"] });
  rmSync(PASSAGES, { force: true });
  rmSync(CORRECTIONS, { force: true });
});
afterEach(() => {
  setSettings({ memory: null, sources: before });
  rmSync(PASSAGES, { force: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(VECTORS, { force: true });
});

test("a mail, a note and a photo each come as what they are, with who and the words", async () => {
  write([
    event("m1", {}),
    event("m2", { fromMe: true, recipients: [MAYA], sender: "me" }),
    note("n1"),
    photo("p1"),
  ]);
  const hits = await find("lantern");
  expect(hits).toContainEqual({
    at: `${DAY}T12:00:00.000Z`,
    group: contentHash("mail|thread-m1"),
    id: "msg:mail|m1",
    kind: "mail",
    personRef: "person:sam",
    snippet: "Sign the lantern lease by Friday",
    title: "The lease",
    who: "Sam Ode",
  });
  expect(hits.find((h) => h.id === "msg:mail|m2")).toMatchObject({
    personRef: "person:maya",
    who: "To Maya Lind",
  });
  expect(hits.find((h) => h.kind === "note")).toMatchObject({
    snippet: "Hang the lantern by the gate",
    title: "Garden",
  });
  expect(hits.find((h) => h.kind === "photo")?.title).toBe(
    "A lantern on a table"
  );
});

test("a mail thread and a note show once, whatever they hold", async () => {
  write([
    event("m1", { chat: "one" }),
    event("m2", { at: `${DAY}T13:00:00.000Z`, chat: "one" }),
    note("n1", { chat: "garden" }),
    note("n2", { at: `${DAY}T13:00:00.000Z`, chat: "garden" }),
  ]);
  expect(idsOf(await find("lantern"))).toEqual(["msg:mail|m2", "msg:notes|n2"]);
});

test("chats and imported assistants never show, nor crowd a note out", async () => {
  write([
    ...Array.from({ length: 250 }, (_, i) =>
      event(`c${i}`, { at: `${DAY}T14:00:00.000Z`, source: "line" })
    ),
    event("a1", { source: "claude" }),
    note("n1"),
  ]);
  expect(idsOf(await find("lantern"))).toEqual(["msg:notes|n1"]);
});

test("words match from their start: lease never finds please; Thai and Chinese match anywhere", async () => {
  write([
    event("m1", { chatName: "Hello", text: "Hello\nplease answer" }),
    event("m2", { chatName: "Trip", text: "Trip\n我们明天去北京" }),
  ]);
  expect(await find("lease")).toEqual([]);
  expect(idsOf(await find("pleas"))).toEqual(["msg:mail|m1"]);
  expect(idsOf(await find("北京"))).toEqual(["msg:mail|m2"]);
  expect(idsOf(await find("北京,"))).toEqual(["msg:mail|m2"]);
});

test("a note's later version, its changed lines alone, is found by the title it doesn't repeat; a chat's name finds none of its messages", async () => {
  write([
    note("n1", { text: "Garden\nWater the roses" }),
    note("n2", { at: `${DAY}T12:00:00.000Z`, text: "Buy a lantern" }),
  ]);
  expect(await find("garden lantern")).toMatchObject([
    { id: "msg:notes|n2", snippet: "Buy a lantern", title: "Garden" },
  ]);
  write([event("c1", { chatName: "Garden", source: "line", text: "Hello" })]);
  expect(readPassageCandidates("garden", {}).held).not.toContain("line|c1");
});

test("a long mail leaves as a row's words, from where his stand, never one inside another, accents aside", async () => {
  const filler = "Please sign and send back the whole of it today. ".repeat(
    4000
  );
  write([
    event("m1", {
      chatName: "The flat",
      text: `The flat\n${filler}The lease for the Château ends on Friday.`,
    }),
  ]);
  const [lease] = await find("lease");
  expect(lease?.snippet).toBe(
    "…whole of it today. The lease for the Château ends on Friday."
  );
  const [castle] = await find("chateau");
  expect(castle?.snippet).toBe("…The lease for the Château ends on Friday.");
});

test("another alphabet is found whatever its case or accents", async () => {
  write([
    event("m1", {
      chatName: "Trip",
      text: `Trip\nМосква в мае, СберБанк, ${"Київ Αθήνα".normalize("NFD")}, Θεσσαλονίκη`,
    }),
  ]);
  for (const words of [
    "москва",
    "МОСКВА",
    "trip-москва",
    "сбербанк",
    "київ",
    "ΑΘΗΝΑ",
    "αθηνα",
    "Αθήνα",
    "ΘΕΣΣΑΛΟΝΙΚΗ",
  ]) {
    expect(idsOf(await find(words))).toEqual(["msg:mail|m1"]);
  }
});

test.each<[string, SourceEvent]>([
  ["the sender", event("x", { sender: MAYA })],
  ["one recipient among others", event("x", { recipients: [SAM, MAYA] })],
  [
    "a mail he sent them",
    event("x", { fromMe: true, recipients: [MAYA], sender: "me" }),
  ],
  [
    "an old mail he sent, its recipients never kept",
    event("x", { fromMe: true, sender: "me" }),
  ],
  ["someone in a photo", photo("x", MAYA)],
  [
    "someone in a photo whose address Life doesn't know",
    {
      ...photo("x"),
      photo: {
        pictured: [{ handle: "old@example.test", name: "Maya Lind" }],
        scenes: [],
      },
    },
  ],
  [
    "someone in a photo Photos knows only by name",
    {
      ...photo("x"),
      photo: { pictured: [{ name: "Maya Lind" }], scenes: [] },
    },
  ],
])(
  "someone hidden stays out of search, and shows again once unhidden: %s",
  async (_, e) => {
    write([e, note("n1")]);
    expect(idsOf(await find("lantern", MAYA_HIDDEN))).toEqual(["msg:notes|n1"]);
    expect(await find("lantern")).toHaveLength(2);
  }
);

test("a hidden thread, and a message a hidden matter rests on, stay out", async () => {
  write([event("m1", { chat: "secret" }), event("m2", {}), note("n1")]);
  const found = await find(
    "lantern",
    visibilityOf(
      {
        chats: { "chat:mail|secret": HIDDEN },
        matters: { matter_h: HIDDEN },
        people: {},
      },
      { isStepOnHiddenMatter: (ref) => ref === "msg:mail|m2" }
    )
  );
  expect(idsOf(found)).toEqual(["msg:notes|n1"]);
});

test("hidden results take no one's place: the limit counts what shows", async () => {
  write([
    ...Array.from({ length: 60 }, (_, i) =>
      event(`h${i}`, { at: `${DAY}T14:00:00.000Z`, sender: MAYA })
    ),
    event("m1", {}),
  ]);
  expect(idsOf(await find("lantern", MAYA_HIDDEN))).toEqual(["msg:mail|m1"]);
});

test("a source hidden from memory, a deleted message and cut words are never found; the words left still are", async () => {
  write([event("m1", {}), event("m2", {}), note("n1"), photo("p1")]);
  setSettings({ memory: { hiddenSources: ["photos"] } });
  expect(idsOf(await find("lantern")).toSorted()).toEqual([
    "msg:mail|m1",
    "msg:mail|m2",
    "msg:notes|n1",
  ]);
  erase(["msg:mail|m1"], [[event("m2", {}), "lantern"]]);
  expect(idsOf(await find("lantern"))).toEqual(["msg:notes|n1"]);
  const [left] = await find("lease");
  expect(left?.id).toBe("msg:mail|m2");
  expect(left?.snippet).not.toContain("lantern");
});

test("cut words are in no part of a hit: not a mail's subject, not a photo's description", async () => {
  const mail = event("m1", {
    chatName: "Surprise for Ona",
    text: "Surprise for Ona\nSign the lantern lease by Friday",
  });
  write([mail, photo("p1"), note("n1", { chatName: "Gate" })]);
  erase(
    [],
    [
      [mail, "Surprise for Ona"],
      [photo("p1"), "lantern"],
    ]
  );
  const hits = [...(await find("lease")), ...(await find("table"))];
  expect(hits).toHaveLength(2);
  expect(JSON.stringify(hits)).not.toMatch(/Ona|lantern on/);
  expect(hits.map((h) => h.title)).toEqual([
    "Sign the lantern lease by Friday",
    "Photo",
  ]);
  expect(await find("surprise")).toEqual([]);
});

test("a cut subject or description comes back in no search once its passages are written again", async () => {
  const mail = event("m1", {
    chatName: "Surprise for Ona",
    text: "Surprise for Ona\nSign the lantern lease by Friday",
  });
  const held = photo("p1");
  erase(
    [],
    [
      [mail, "Surprise for Ona"],
      [held, "lantern"],
    ]
  );
  // As a rebuild reads them: their text already blank, the title and the description still beside it.
  const d = deletionsNow();
  write([
    ...deletedEventsOf("mail", [mail], d),
    ...deletedEventsOf("photos", [held], d),
  ]);
  for (const range of [{}, { from: DAY, to: DAY }]) {
    expect(await mailHits("surprise", range)).toEqual(["(nothing found)"]);
    const left = (await mailHits("lease", range)).join("\n");
    expect(left).toContain("lantern lease");
    expect(left).not.toMatch(/Ona|Surprise/);
  }
  expect(await find("surprise")).toEqual([]);
  expect(JSON.stringify(await find("table"))).not.toContain("lantern");
  // Their vectors were made from what is left, so meaning still finds them.
  expect(
    readPassageCandidates("", {}, true, undefined, true).hashes.map((h) => h.id)
  ).toEqual(["mail|m1"]);
});

test("a thread named by its subject doesn't give it back once he cut it", async () => {
  const mail = event("m1", { chat: "INBOX#The lease" });
  write([mail]);
  erase([], [[mail, "The lease"]]);
  const hits = await find("lantern");
  expect(idsOf(hits)).toEqual(["msg:mail|m1"]);
  expect(JSON.stringify(hits)).not.toContain("The lease");
});

test("a mail that closed a hidden matter stays out, as the real marks and matter log say", async () => {
  write([event("m1", {}), event("m2", {}), event("m3", {})]);
  seedMatterEvents([
    {
      // As stored with its channel, and with the whole ref.
      closed: {
        ending: "done",
        refs: [
          { ...RAW, channel: "mail", ref: "m1" },
          { ...RAW, ref: "msg:mail|m3" },
        ],
      },
      goal: "Plan the surprise",
      id: "matter_aaaaaaaaaaa7",
      primary: { at: RAW.at, ref: "msg:notes|other" },
      title: "Surprise",
    },
  ]);
  writeJson(CHAT_MARKS_PATH, {
    changed: [],
    chats: {},
    filters: [],
    matters: { matter_aaaaaaaaaaa7: HIDDEN },
    people: {},
    seq: 0,
    sources: {},
  });
  try {
    const current = () =>
      readHiddenSubjectsNow(undefined, undefined, { mustBeCurrent: true });
    expect(idsOf(await find("lantern", await current()))).toEqual([
      "msg:mail|m2",
    ]);
    // The index is behind, another process holding it: refused, never read as it was.
    erase([RAW.ref], []);
    const held = spyOn(locks, "withSyncLock").mockImplementation(() => {
      throw new locks.SyncLockTimeout("held");
    });
    try {
      await expect(current()).rejects.toThrow(locks.SyncLockTimeout);
    } finally {
      held.mockRestore();
    }
  } finally {
    rmSync(CHAT_MARKS_PATH, { force: true });
  }
});

const RAW = { at: `${DAY}T12:00:00.000Z`, ref: "msg:mail|m1" };
const axis = (i: number) =>
  Array.from({ length: 768 }, (_, j) => (i === j ? 1 : 0));

test("by meaning: finds what shares no word, refuses who is hidden, and says so when the model is down", async () => {
  const events = [
    event("m1", {}),
    event("m2", { sender: MAYA, text: "The lease\nBring the lamp" }),
    note("n1"),
  ];
  write(events);
  const embedder: Embedder = {
    embed: (texts) =>
      Promise.resolve(texts.map((t) => axis(t.includes("Garden") ? 1 : 0))),
    model: EMBEDDER_MODEL,
  };
  await embedNew(embedder, (db: Database) => {
    db.run("create temp table searched (at text, hash text, text text)");
    for (const e of events) {
      db.run("insert into searched values (?, ?, ?)", [
        e.at,
        textHashOf(EMBEDDER_MODEL, e.text),
        e.text,
      ]);
    }
    return false;
  });
  const ask = { byMeaning: true, limit: 5, people, visibility: MAYA_HIDDEN };
  expect(
    idsOf((await readPhoneMemoryHits("rent", { ...ask, embedder })).hits)
  ).toEqual(["msg:mail|m1"]);
  expect(
    await readPhoneMemoryHits("rent", {
      ...ask,
      embedder: { ...embedder, embed: () => Promise.reject(new Error("busy")) },
    })
  ).toEqual({ hits: [], isMeaningDown: true });
  // Turned off in his settings is no failure.
  expect(await readPhoneMemoryHits("rent", { ...ask, embedder: null })).toEqual(
    { hits: [] }
  );
});

test("matters show in any state but junked, open first and by title first; a hidden one never, by person or by source; a project needs no matter", async () => {
  seedMatterEvents([
    {
      // As stored with its channel, and with the whole ref.
      closed: {
        ending: "done",
        refs: [
          { ...RAW, channel: "mail", ref: "m1" },
          { ...RAW, ref: "msg:mail|m3" },
        ],
      },
      goal: "Pay the harbour deposit",
      id: "matter_aaaaaaaaaaa1",
      title: "Harbour deposit",
    },
    {
      goal: "Book the harbour cruise",
      id: "matter_aaaaaaaaaaa2",
      title: "Harbour cruise",
    },
    {
      goal: "Ask for a table by the harbour",
      id: "matter_aaaaaaaaaaa3",
      title: "Birthday dinner",
    },
    {
      goal: "Harbour newsletter",
      id: "matter_aaaaaaaaaaa4",
      title: "Harbour newsletter",
      closed: { by: "model", ending: "dropped", refs: [RAW], why: "junked" },
    },
    {
      goal: "Harbour surprise",
      id: "matter_aaaaaaaaaaa5",
      title: "Harbour surprise",
    },
    {
      goal: "Harbour walk",
      id: "matter_aaaaaaaaaaa6",
      primary: { at: `${DAY}T12:00:00.000Z`, ref: "msg:line|walk" },
      steps: [{ ref: "msg:line|walk" }],
      title: "Harbour walk",
    },
  ]);
  setSettings({ memory: { hiddenSources: ["line"] } });
  const now = await readPeople();
  const hits = await readPhoneNameHits(
    "harb",
    5,
    {
      ...now,
      truth: {
        ...now.truth,
        projects: [
          {
            area: "home",
            chats: [],
            deadlines: [],
            id: "harbour-flat",
            name: "Harbour flat",
            notes: "",
            people: [],
            repos: [],
            schemaVersion: 1,
            status: "done",
          },
        ],
      },
    },
    { isMatterIdHidden: (id) => id === "matter_aaaaaaaaaaa5" }
  );
  expect(hits.map((h) => [h.kind, h.title, h.isClosed])).toEqual([
    ["matter", "Harbour cruise", undefined],
    ["matter", "Harbour deposit", true],
    ["matter", "Birthday dinner", undefined],
    ["project", "Harbour flat", undefined],
  ]);
});

test("names wait for no stale index: behind a deletion while another process holds it, they are refused, never shown", () => {
  seedMatterEvents([
    { goal: "Paint the harbour", id: "matter_aaaaaaaaaaa8", primary: RAW },
  ]);
  expect(readMatterNames().length).toBeGreaterThan(0);
  erase([RAW.ref], []);
  const held = spyOn(locks, "withSyncLock").mockImplementation(() => {
    throw new locks.SyncLockTimeout("held");
  });
  try {
    expect(() => readMatterNames()).toThrow(locks.SyncLockTimeout);
  } finally {
    held.mockRestore();
  }
});

test("phone search protects a standalone verification code before dropping its subject", async () => {
  const title = "Your verification code";
  write([
    event("m1", {
      chatName: title,
      text: `${title}\n${"Instructions ".repeat(24)}\n789234\nlantern expires soon`,
    }),
  ]);
  const hits = await find("lantern");
  expect(hits[0]?.snippet).toContain("lantern");
  expect(JSON.stringify(hits)).not.toContain("789234");
});

test("Unicode cuts keep source coordinates before and after a search rebuild", async () => {
  const forgotten = "忘れる 🌲\nSafe combination: 27-44-13\nend of cut";
  const mail = event("m1", {
    chatName: "Door code: 8341",
    text: `Door code: 8341\nArrival 🧭\n${forgotten}\nlantern by gate\nDB_PASSWORD=synthetic-example`,
  });
  write([mail]);
  erase([], [[mail, forgotten]]);
  const visible = deletedEventsOf("mail", [mail], deletionsNow());
  for (const rebuild of [false, true]) {
    if (rebuild) write(visible);
    const hits = await find("lantern");
    expect(idsOf(hits)).toEqual(["msg:mail|m1"]);
    expect(hits[0]?.at).toBe(mail.at);
    const model = messageUnits(visible, () => null)[0];
    const search = (await mailHits("lantern")).join("\n");
    for (const shown of [JSON.stringify(hits), search, model?.text ?? ""]) {
      expect(shown).toContain("lantern by gate");
      expect(shown).toContain("Arrival 🧭");
      expect(shown).not.toMatch(
        /8341|忘れる|🌲|27-44-13|end of cut|synthetic-example/
      );
    }
    expect(await find("忘れる")).toEqual([]);
  }
});
