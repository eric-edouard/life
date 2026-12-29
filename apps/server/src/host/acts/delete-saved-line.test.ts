import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { releasePath, takeOwned } from "../../core/lock";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { refusalKindOf } from "../../core/refused";
import { setSettings, settings } from "../../core/settings";
import {
  deletionsNow,
  readCorrections,
} from "../../memory/corrections/corrections";
import {
  isHiddenUntilRedone,
  isObservationDeleted,
  shownKeyOf,
} from "../../memory/corrections/deletions";
import { OWNER } from "../../memory/identity/read-truth";
import { readLedger } from "../../memory/ledger/read-ledger";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import { INSTRUCTIONS } from "../../memory/matters/instructions";
import { readMatterBook } from "../../memory/matters/matters";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { observationsNow } from "../../memory/observations/observations-now";
import { OWNER_REQUESTS_LOCK } from "../../memory/owner-requests/owner-requests-lock";
import {
  OWNER_REQUESTS,
  SubmittedRequestEvent,
} from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../memory/people/read-people";
import { reindex } from "../../memory/search/index-writer";
import {
  CORRECTIONS,
  EXTRACTED,
  INDEX,
  LEDGER,
  MATTER_LOG,
  OBSERVATIONS,
  situationPath,
  UNITS,
} from "../../memory/store/memory-paths";
import { gather } from "../../memory/units/gather";
import { readUnitDays } from "../../memory/units/read-units";
import {
  readToldLife,
  savedLineRefOf,
  TOLD_LIFE,
  ToldLife,
} from "../../memory/units/told-life";
import { publishUnits } from "../../memory/units/unit-writer";
import { Extracted } from "../../records/extracted";
import { LedgerEntry } from "../../records/ledger-entry";
import type { RawRef } from "../../records/matter-event";
import { Observation } from "../../records/observation";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { action, madeBy } from "../../test-data/record-fixtures";
import { seedMatterEvents } from "../../test-data/test-matters";
import { reminders } from "../../todo-list/apple-reminders";
import { deletionThreadReads } from "../life-thread/life-thread";
import * as report from "../outputs/report";
import { deleteFromMemoryAndTodoItems } from "./deletion-door";

// One line he told Life removed from memory (`isSavedLineRef`), through the real door, on made-up data: a day of three
// lines, which share one unit. It takes what was made from that line alone.

const DAY = "2026-10-14";
const at = (hour: string) => `${DAY}T${hour}:00:00.000Z`;
const [A, B, C] = [at("08"), at("09"), at("10")];
const KIT = "person:test-kit";
const ANA = "person:test-ana";
const FACT = {
  a: "obs_0000000000a1",
  b: "obs_0000000000b1",
  c: "obs_0000000000c1",
  c2: "obs_0000000000c2",
};
const MATTER = {
  a: "matter_0000000000a1",
  b: "matter_0000000000b1",
  c: "matter_0000000000c1",
};
const SAID = "Remove";
const before = { sources: settings().sources, todoList: settings().todoList };

const clean = () => {
  for (const path of [
    CORRECTIONS,
    EXTRACTED,
    INDEX,
    INSTRUCTIONS,
    LEDGER,
    MATTER_LOG,
    OBSERVATIONS,
    OWNER_REQUESTS,
    TOLD_LIFE,
    UNITS,
    situationPath(KIT),
    situationPath(ANA),
    dirname(AGENT_SERVICE_STORE),
  ]) {
    rmSync(path, { force: true, recursive: true });
  }
};
beforeEach(() => {
  clean();
  setSettings({ sources: ["told-life"] });
});
afterEach(() => {
  clean();
  setSettings(before);
});

const publishDay = async () => {
  await publishUnits(await gather({ from: DAY, to: DAY }, await readPeople()));
  const [unit] = readUnitDays([DAY]);
  if (!unit) {
    throw new Error("the day has no unit");
  }
  return unit;
};

interface Fact {
  about?: string;
  at: string;
  id: string;
  text: string;
}

/** The day read by a model once: its facts replace every earlier reading's. */
const readDay = (
  unit: { hash: string; id: string },
  run: string,
  facts: Fact[]
) => {
  appendJsonl(EXTRACTED, Extracted, [
    {
      at: `${DAY}T${run}:00:00.000Z`,
      observations: facts.length,
      prompt: "p",
      run,
      schemaVersion: 1,
      unit: unit.id,
      unitHash: unit.hash,
    },
  ]);
  appendJsonl(
    join(OBSERVATIONS, "2026-10.jsonl"),
    Observation,
    facts.map((f) => ({
      ...(f.about !== undefined && { about: f.about }),
      area: null,
      at: f.at,
      confidence: 1,
      date: DAY,
      id: f.id,
      importance: 2 as const,
      madeBy: { ...madeBy, run, unitHash: unit.hash },
      quote: f.text,
      schemaVersion: 1 as const,
      source: { channel: "told-life" as const, ref: `told-life:${f.at}` },
      speaker: OWNER,
      subjects: [f.about ?? []].flat(),
      text: f.text,
      type: "to_do" as const,
      tz: "Europe/Berlin",
      unit: unit.id,
      validFrom: null,
      validTo: null,
      when: null,
    }))
  );
};

const LINES: ToldLife[] = [
  { at: A, said: "Book the ferry", schemaVersion: 1 },
  { at: B, said: "Kit is allergic to nuts", schemaVersion: 1 },
  { at: C, said: "Order the paint and call the framer", schemaVersion: 1 },
];
const FACTS: Fact[] = [
  { at: A, id: FACT.a, text: "Book the ferry" },
  { about: KIT, at: B, id: FACT.b, text: "allergic to nuts" },
  { at: C, id: FACT.c, text: "Order the paint" },
  { at: C, id: FACT.c2, text: "call the framer" },
];

const day = async (lines = LINES, facts = FACTS) => {
  appendJsonl(TOLD_LIFE, ToldLife, lines);
  const unit = await publishDay();
  readDay(unit, "12", facts);
  await reindex();
  return unit;
};
const matter = (id: string, primary: RawRef, steps: string[] = []) => ({
  at: C,
  goal: `Handle ${id}`,
  id,
  primary,
  steps: steps.map((ref) => ({ ref })),
});
const onFact = (id: string, fact: string, line: string) =>
  matter(id, { at: line, ref: fact }, [fact]);

const PHONE = { mayRemoveSavedLine: true };
const ask = (line: string, confirm?: string) => ({
  ...(confirm !== undefined && { confirm }),
  refs: [savedLineRefOf(line)],
  said: SAID,
});
const previewOf = async (line: string) => {
  const p = await deleteFromMemoryAndTodoItems(
    ask(line),
    deletionThreadReads,
    PHONE
  );
  if (!("askAgain" in p)) {
    throw new Error("expected a preview");
  }
  return p;
};
const removeLine = async (line: string) => {
  const { confirm } = await previewOf(line);
  const done = await deleteFromMemoryAndTodoItems(
    ask(line, confirm),
    deletionThreadReads,
    PHONE
  );
  if (!("reindexed" in done)) {
    throw new Error("expected a deletion");
  }
  return done;
};
const deletedLine = () => {
  const line = readCorrections().at(-1);
  if (line?.kind !== "deleted") {
    throw new Error("expected a deletion's record");
  }
  return line;
};
const facts = async () =>
  (await observationsNow(await readPeople())).observations
    .map((o) => o.id)
    .toSorted();
const matters = async () =>
  (await readMatterBook(await readPeople(), DAY)).map((m) => m.id).toSorted();
const openCards = () =>
  agentQuestionsNow().flatMap((d) => (d.state === "open" ? [d.id] : []));
const card = async (
  over: Record<string, unknown>,
  resolve?: Parameters<typeof submitOwnerRequest>[3]
) =>
  (
    await submitOwnerRequest(
      "planner",
      {
        context: "A made-up question.",
        deadline: new Date(Date.now() + 86_400_000).toISOString(),
        onSilence: "wait",
        options: [
          { id: "yes", label: "Yes" },
          { id: "wait", label: "Wait" },
        ],
        question: "Shall we?",
        title: "A question",
        ...over,
      },
      undefined,
      resolve
    )
  ).id;
/** A made-up draft into chat `chat`, already resolved. */
const draftCard = async (chat: string, context: string) => {
  const draft = {
    channel: "whatsapp" as const,
    styleDigest: "none",
    text: "No nuts for Kit",
    to: "Test Ana",
  };
  return await card(
    {
      context,
      draft,
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
    },
    () => Promise.resolve({ ...draft, chat: `${chat}@s.whatsapp.net` })
  );
};
const situation = (subject: string, shown: string[]) =>
  writeJson(situationPath(subject), {
    built: at("20"),
    inputs: "a",
    madeBy,
    parts: [{ cites: [subject], markdown: "Allergic to nuts." }],
    schemaVersion: 2,
    shown,
    subject,
  });

// The plan's stop-or-go check, with no removal: were a matter lost here, every reread day would lose it.
test("reread-same-kind-facts: a reread day keeps the matters of a line with two facts of one kind", async () => {
  const unit = await day();
  seedMatterEvents([
    onFact(MATTER.a, FACT.a, A),
    onFact(MATTER.b, FACT.c, C),
    matter(MATTER.c, { at: C, ref: savedLineRefOf(C) }, [FACT.c2]),
  ]);
  const kept = await matters();
  expect(kept).toHaveLength(3);
  readDay(unit, "13", [
    { at: A, id: "obs_0000000000a9", text: "ferry" },
    { at: C, id: "obs_0000000000c8", text: "paint" },
    { at: C, id: "obs_0000000000c9", text: "framer" },
  ]);
  expect(await matters()).toEqual(kept);
});

test("saved-line-goes-alone: its fact, card and matter go; the day's others stay, right after and once the day is read again", async () => {
  const unit = await day();
  seedMatterEvents([
    onFact(MATTER.a, FACT.a, A),
    onFact(MATTER.b, FACT.b, B),
    onFact(MATTER.c, FACT.c, C),
  ]);
  const cardOn = (fact: string) => card({ context: `[It](life:${fact})` });
  const cardA = await cardOn(FACT.a);
  const cardB = await cardOn(FACT.b);
  const cardC = await cardOn(FACT.c);
  const p = await previewOf(B);
  expect(p.reaches.facts).toEqual([FACT.b]);
  expect(p.reaches.units).toEqual([]);
  expect(p.reaches.cards).toEqual([cardB]);
  expect(p.reaches.matters).toEqual([MATTER.b]);
  expect("matters" in p && p.matters).toEqual([MATTER.b]);
  expect(readCorrections()).toEqual([]);

  const done = await removeLine(B);
  expect(done.withdrawn).toEqual([cardB]);
  expect(deletedLine().oldHashes).toEqual([]);
  expect(await facts()).toEqual([FACT.a, FACT.c, FACT.c2]);
  expect(await matters()).toEqual([MATTER.a, MATTER.c]);
  expect(openCards().toSorted()).toEqual([cardA, cardC].toSorted());

  // The day's words changed, so its next reading is a whole one.
  const [again = unit] = readUnitDays([DAY]);
  expect(again.id).toBe(unit.id);
  expect(again.hash).not.toBe(unit.hash);
  readDay(again, "13", [
    { at: A, id: "obs_0000000000a9", text: "ferry" },
    { at: C, id: "obs_0000000000c8", text: "paint" },
    { at: C, id: "obs_0000000000c9", text: "framer" },
  ]);
  expect(await matters()).toEqual([MATTER.a, MATTER.c]);
  expect(await facts()).not.toContain(FACT.b);
});

test("saved-line-cited-by-its-day: a matter event citing the unit goes only when its words are in that line alone; a card stays", async () => {
  const unit = await day(
    [
      { at: A, said: "Kit comes on Friday", schemaVersion: 1 },
      { at: B, said: "Kit is allergic to nuts", schemaVersion: 1 },
    ],
    []
  );
  const cites = (quote?: string): RawRef => ({
    at: B,
    ref: unit.id,
    ...(quote !== undefined && { quote }),
  });
  seedMatterEvents([
    matter(MATTER.a, cites("Kit")),
    matter(MATTER.b, cites("allergic to nuts")),
    matter(MATTER.c, cites()),
    matter("matter_0000000000d1", cites("on Friday")),
  ]);
  const kept = await card({ context: `[The day](life:${unit.id})` });
  const p = await previewOf(B);
  expect("matters" in p && p.matters).toEqual([MATTER.b]);
  expect(p.matterEvents).toHaveLength(1);
  expect(p.reaches.cards).toEqual([]);
  await removeLine(B);
  expect(await matters()).toEqual([MATTER.a, MATTER.c, "matter_0000000000d1"]);
  expect(openCards()).toEqual([kept]);
});

test("saved-line-hides-whom-its-facts-name: the page's situation goes though it lists neither fact nor day; no one else's does", async () => {
  await day();
  situation(KIT, [KIT]);
  situation(ANA, [ANA]);
  const { reaches } = await previewOf(B);
  expect(
    reaches.shown.filter((k) => k.startsWith("situation:")).toSorted()
  ).toEqual(
    [shownKeyOf.situation(KIT), shownKeyOf.situation(OWNER)].toSorted()
  );
  await removeLine(B);
  const isHidden = (ref: string) =>
    isHiddenUntilRedone(shownKeyOf.situation(ref), at("20"), deletionsNow());
  expect([isHidden(KIT), isHidden(ANA)]).toEqual([true, false]);
});

test("saved-line-names-nobody: no person's page is hidden, but a situation shown the day is, though the line gave no fact", async () => {
  const unit = await day(LINES, []);
  situation(KIT, [KIT]);
  situation(ANA, [unit.id]);
  const { reaches } = await previewOf(A);
  expect(
    reaches.shown.filter((k) => k.startsWith("situation:")).toSorted()
  ).toEqual(
    [shownKeyOf.situation(ANA), shownKeyOf.situation(OWNER)].toSorted()
  );
});

test("saved-line-takes-its-question; a day whose only line goes has no unit", async () => {
  await day(
    [
      {
        asked: "What is Kit allergic to?",
        at: B,
        said: "Nuts",
        schemaVersion: 1,
      },
    ],
    [{ about: KIT, at: B, id: FACT.b, text: "Nuts" }]
  );
  await removeLine(B);
  expect(deletedLine().refs).toEqual([
    savedLineRefOf(B),
    `${savedLineRefOf(B)}#asked`,
  ]);
  expect(readUnitDays([DAY])).toEqual([]);
  expect(await facts()).toEqual([]);
  // His words stay in the file, as every source's do.
  expect(readToldLife(new Date(A))).toHaveLength(2);
});

test("saved-line-copies-stay: an instruction holding the words is named, never taken", async () => {
  await day();
  const line = appendOwnerInstruction({
    said: "Kit is allergic to nuts, so never suggest them",
    scope: "all",
    text: "Never suggest nuts.",
  });
  const p = await previewOf(B);
  expect(p.retained).toEqual([{ id: line.id, kind: "instruction" }]);
  expect(p.copies).toEqual([]);
  await removeLine(B);
  expect(deletedLine().refs).not.toContain(line.id);
});

test("saved-line-settled-cards: one answered and one withdrawn are not counted; the open one is", async () => {
  await day();
  const context = `[It](life:${FACT.b})`;
  const answered = await card({ context });
  const withdrawn = await card({ context: `${context} again` });
  await answerSubmittedRequest(answered, ["yes"]);
  await submitOwnerRequest("planner", {
    why: "No longer needed",
    withdraw: withdrawn,
  });
  expect((await previewOf(B)).reaches.cards).toEqual([]);
  const open = await card({ context: `${context} once more` });
  expect((await previewOf(B)).reaches.cards).toEqual([open]);
});

test("saved-line-short: a few letters said aloud keep both sentences, and nothing more goes", async () => {
  await day([{ at: B, said: "No ice", schemaVersion: 1 }], []);
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  const db = new Database(AGENT_SERVICE_STORE, { create: true, strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into thread_entry (asked_at, words, answer, refs, answered_at, ask_key, acts) values (?, 'Remember: no  ICE.', 'Saved.', '[]', ?, 'entry_0123456789ab', ?)",
    [
      B,
      B,
      JSON.stringify([
        { kind: "done", ref: savedLineRefOf(B), savedWords: "No ice" },
      ]),
    ]
  );
  db.close();
  const rule = appendOwnerInstruction({
    said: "no ice in my drinks",
    scope: "all",
    text: "No ice in drinks.",
  });
  const p = await previewOf(B);
  expect("saidAloud" in p && p.saidAloud).toBe(true);
  expect(p.retained.map((c) => c.kind)).toEqual([
    "thread entry",
    "instruction",
  ]);
  expect(p.copies).toEqual([]);
  await removeLine(B);
  expect(deletedLine().refs).not.toContain(rule.id);
  expect(deletedLine().refs.some((r) => r.startsWith("thread:"))).toBe(false);
});

test('saved-line-short-whole: a saved "tea" is no copy of "team"', async () => {
  await day([{ at: B, said: "tea", schemaVersion: 1 }], []);
  const add = (said: string) =>
    appendOwnerInstruction({ said, scope: "all", text: said }).id;
  add("Keep the team posted");
  expect((await previewOf(B)).retained).toEqual([]);
  const id = add("Tea, never coffee");
  expect((await previewOf(B)).retained).toEqual([{ id, kind: "instruction" }]);
});

test("saved-line-alone-and-whole: two lines, a cut or another ref beside it are refused; so is every caller but his phone", async () => {
  const unit = await day();
  const refs = [savedLineRefOf(B)];
  const attempt = (request: object, by: object = PHONE) =>
    deleteFromMemoryAndTodoItems(
      { said: SAID, ...request },
      deletionThreadReads,
      by
    );
  for (const request of [
    { refs: [...refs, savedLineRefOf(A)] },
    { refs: [...refs, FACT.a] },
    { cuts: [{ quote: "nuts", ref: refs[0] }] },
    { cuts: [{ quote: "nuts", ref: refs[0] }], refs: [unit.id] },
  ]) {
    await expect(attempt(request)).rejects.toThrow("alone and whole");
  }
  await expect(attempt({ refs }, {})).rejects.toThrow("iPhone app only");
  await expect(attempt({ mayRemoveSavedLine: true, refs })).rejects.toThrow(
    "mayRemoveSavedLine"
  );
  await expect(attempt({ refs: [savedLineRefOf(at("23"))] })).rejects.toThrow(
    "no saved line"
  );
  expect(readCorrections()).toEqual([]);
});

test("saved-line-changed-set: what changed since the preview is previewed again, nothing written", async () => {
  await day();
  const { confirm } = await previewOf(B);
  await card({ context: `[It](life:${FACT.b})` });
  const p = await deleteFromMemoryAndTodoItems(
    ask(B, confirm),
    deletionThreadReads,
    PHONE
  );
  expect("askAgain" in p && p.confirm).not.toBe(confirm);
  expect(readCorrections()).toEqual([]);
});

test("saved-line-cards-busy: the cards' turn held elsewhere refuses with nothing written, and the next try works", async () => {
  await day();
  const { confirm } = await previewOf(B);
  const held = takeOwned(OWNER_REQUESTS_LOCK, "test");
  const wait = spyOn(performance, "now");
  // The turn waits by the monotonic clock: each look at it is past the wait.
  let now = 0;
  wait.mockImplementation(() => {
    now += 60_000;
    return now;
  });
  try {
    await expect(
      deleteFromMemoryAndTodoItems(ask(B, confirm), deletionThreadReads, PHONE)
    ).rejects.toThrow("Not done");
    expect(readCorrections()).toEqual([]);
  } finally {
    wait.mockRestore();
    releasePath(OWNER_REQUESTS_LOCK, held ?? "");
  }
  await removeLine(B);
  expect(await facts()).not.toContain(FACT.b);
});

const TODO = ["entry_0000000000e1", "entry_0000000000e2", "entry_0000000000e3"];
/** A matter opened by the line, its open to-do items, and one of a matter that only cites it. */
const withTodos = async () => {
  await day();
  appendJsonl(
    LEDGER,
    LedgerEntry,
    [...TODO, "entry_0000000000e4"].map((id, n) =>
      action({
        after: { list: "Home", title: `Item ${n + 1}` },
        id,
        target: `reminder:${n + 1}`,
      })
    )
  );
  seedMatterEvents([
    onFact(MATTER.a, FACT.a, A),
    matter(MATTER.b, { at: B, ref: FACT.b }, TODO),
    {
      ...matter(MATTER.c, { at: C, ref: FACT.c }, ["entry_0000000000e4"]),
      sources: [
        { at: C, ref: FACT.c },
        { at: B, ref: FACT.b },
      ],
    },
  ]);
};

test("saved-line-takes-its-matters-todos: those of a matter that goes, counted first; one that stays keeps its own", async () => {
  await withTodos();
  const p = await previewOf(B);
  expect("matters" in p && p.matters).toEqual([MATTER.b]);
  expect(p.reaches.todoItems.toSorted()).toEqual(TODO);
  const listed = spyOn(reminders, "remove").mockResolvedValue(undefined);
  const known = spyOn(reminders, "info").mockResolvedValue({});
  try {
    const done = await removeLine(B);
    expect("removed" in done && done.removed).toBe(3);
    expect("todoError" in done).toBe(false);
  } finally {
    listed.mockRestore();
    known.mockRestore();
  }
});

test("saved-line-todo-left: refused, never answered or thrown early, each stays alone; the deletion is done and one report names them", async () => {
  await withTodos();
  const change = await import("./change-todo-item");
  const real = change.changeMatterTodoItems;
  const { confirm } = await previewOf(B);
  const asked: string[] = [];
  const list = spyOn(change, "changeMatterTodoItems").mockImplementation(
    (keys, said, kind) => {
      asked.push(...keys);
      if (keys[0] === TODO[0]) {
        return Promise.reject(new Error("isn't an item of Reminders"));
      }
      return real(keys, said, kind);
    }
  );
  const app = spyOn(reminders, "info").mockRejectedValue(
    new Error("Reminders access is off")
  );
  const sent = spyOn(report, "sendReport").mockRejectedValue(
    new Error("no mail")
  );
  try {
    const done = await deleteFromMemoryAndTodoItems(
      ask(B, confirm),
      deletionThreadReads,
      PHONE
    );
    expect("todoError" in done && done.todoError).toContain("3 still on");
    expect(done).toMatchObject({ todosLeft: 3 });
    expect(asked.toSorted()).toEqual(TODO);
    // One report in place of one per item, and one that fails changes nothing.
    expect(sent).toHaveBeenCalledTimes(1);
    const mail = sent.mock.calls[0]?.[1];
    for (const title of ["Item 1", "Item 2", "Item 3"]) {
      expect(mail?.text).toContain(title);
    }
    expect(await facts()).not.toContain(FACT.b);
  } finally {
    list.mockRestore();
    app.mockRestore();
    sent.mockRestore();
  }
});

// The phone gives up after a minute; Life goes on. Its next ask must read as removed, not as a failure.
test("saved-line-slow-todo: asked again while a to-do is still being taken off, the line is already removed", async () => {
  await withTodos();
  const { confirm } = await previewOf(B);
  const change = await import("./change-todo-item");
  const reached = Promise.withResolvers<void>();
  const app = Promise.withResolvers<LedgerEntry[]>();
  const slow = spyOn(change, "changeMatterTodoItems").mockImplementation(() => {
    reached.resolve();
    return app.promise;
  });
  try {
    const first = deleteFromMemoryAndTodoItems(
      ask(B, confirm),
      deletionThreadReads,
      PHONE
    );
    await reached.promise;
    for (const again of [ask(B, confirm), ask(B)]) {
      const refused = await deleteFromMemoryAndTodoItems(
        again,
        deletionThreadReads,
        PHONE
      ).catch((e: unknown) => refusalKindOf(e));
      expect(refused).toBe("already_removed");
    }
    app.resolve([]);
    expect("reindexed" in (await first)).toBe(true);
    expect(readCorrections().filter((c) => c.kind === "deleted")).toHaveLength(
      1
    );
  } finally {
    slow.mockRestore();
  }
});

test("a fact of the day is gone by its line alone: deletions name the line, never the day", async () => {
  const unit = await day();
  await removeLine(B);
  const d = deletionsNow();
  expect(d.refs.has(unit.id)).toBe(false);
  expect(
    isObservationDeleted(
      {
        id: "obs_0000000000ff",
        madeBy: { unitHash: unit.hash },
        source: { channel: "told-life", ref: `told-life:${C}` },
        unit: unit.id,
      },
      d
    )
  ).toBe(false);
});

const ToolReply = z.object({
  result: z.object({
    _meta: z.object({ "life/refusal": z.string().optional() }).optional(),
    content: z.array(z.object({ text: z.string() })),
    isError: z.boolean().optional(),
  }),
});
const PreviewReply = z.looseObject({
  confirm: z.string(),
  matterEvents: z.array(z.string()),
});

test("saved-line-callers: his phone's app alone, at the connector; what each answer looks like to it", async () => {
  await day();
  seedMatterEvents([onFact(MATTER.b, FACT.b, B)]);
  // A draft written from it that he edited, and one that recorded no source: what his phone reads out.
  const edited = await draftCard("33600000001", `[It](life:${FACT.b})`);
  const { draft } = agentQuestionsNow().find((d) => d.id === edited) ?? {};
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    SubmittedRequestEvent.parse({
      at: new Date().toISOString(),
      bubblesByOwner: [0],
      draft: { ...draft, text: "No nuts at all for Kit" },
      id: edited,
      kind: "draft-edited",
      schemaVersion: 3,
    }),
  ]);
  await draftCard("33600000002", "She asked about dinner.");
  const call = async (bearer: Record<string, unknown>, args: object) => {
    const reply = await rpc(await token(bearer), "tools/call", {
      arguments: args,
      name: "delete_from_memory",
    });
    const { _meta, content, isError } = ToolReply.parse(reply.json).result;
    return {
      isError,
      refusal: _meta?.["life/refusal"],
      text: content.map((c) => c.text).join(""),
    };
  };
  const phone = { agent: undefined, client_id: "phone", phone: true };
  const agent = await call({}, ask(B));
  expect(agent).toMatchObject({ isError: true });
  expect(agent.text).toContain("paired as an agent");
  const app = await call({ agent: undefined }, ask(B));
  expect(app).toMatchObject({ isError: true });
  expect(app.text).toContain("iPhone app only");
  const preview = await call(phone, ask(B));
  const { confirm, matterEvents, ...rest } = PreviewReply.parse(
    JSON.parse(preview.text)
  );
  expectWire(
    "delete_from_memory.saved_line",
    {
      ...rest,
      confirm: "0123456789abcdef",
      matterEvents: matterEvents.map(() => "mev_0123456789ab"),
    },
    true
  );
  const done = await call(phone, ask(B, confirm));
  expectWire("delete_from_memory.saved_line_done", done.text, true);
  expect(await call(phone, ask(B))).toMatchObject({
    isError: true,
    refusal: "already_removed",
  });
  expect((await call({ agent: undefined }, ask(B))).refusal).not.toBe(
    "already_removed"
  );
});

test("saved-line-long-words: a >300-char saved line previews, removes, and hashes raw `said` on both intent and ok ledger entries", async () => {
  const longWords = `${"Remember this whole product note verbatim for later review. ".repeat(8)}Secret phrase: crimson-harbor-9142.`;
  expect(longWords.length).toBeGreaterThan(300);
  await day(
    [{ at: B, said: longWords, schemaVersion: 1 }],
    [{ at: B, id: FACT.b, text: "Product note" }]
  );
  const todoId = "entry_0000000000e1";
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Home", title: "Review product note" },
      id: todoId,
      target: "reminder:1",
    }),
  ]);
  seedMatterEvents([matter(MATTER.b, { at: B, ref: FACT.b }, [todoId])]);

  const call = async (args: object) => {
    const reply = await rpc(
      await token({ agent: undefined, client_id: "phone", phone: true }),
      "tools/call",
      { arguments: args, name: "delete_from_memory" }
    );
    const { content, isError } = ToolReply.parse(reply.json).result;
    return { isError, text: content.map((c) => c.text).join("") };
  };

  // Reproduces already-shipped phone builds passing the full >300-char saved text in `said`.
  const preview = await call({ refs: [savedLineRefOf(B)], said: longWords });
  expect(preview.isError).toBe(false);
  const { confirm } = PreviewReply.parse(JSON.parse(preview.text));

  const listed = spyOn(reminders, "remove").mockResolvedValue(undefined);
  const known = spyOn(reminders, "info").mockResolvedValue({});
  try {
    const done = await call({
      confirm,
      refs: [savedLineRefOf(B)],
      said: longWords,
    });
    expect(done.isError).toBe(false);
  } finally {
    listed.mockRestore();
    known.mockRestore();
  }

  const expectedDigest = digest("sha256", longWords, 16);
  expect(deletedLine().said).toBe(expectedDigest);
  const removeLines = readLedger().filter((l) => l.kind === "remove");
  expect(removeLines.map((l) => l.result).toSorted()).toEqual(["intent", "ok"]);
  for (const line of removeLines) {
    expect(line.instruction?.quote).toBe(expectedDigest);
    expect(line.instruction?.quote).not.toContain("crimson-harbor-9142");
  }
});
