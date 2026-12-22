import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { DAY as DAY_MS } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { Extracted } from "../../records/extracted";
import { LedgerEntry } from "../../records/ledger-entry";
import { Observation } from "../../records/observation";
import { Unit } from "../../records/unit";
import { ARCHIVE } from "../../sources/archive/archived";
import { readAppleNotes } from "../../sources/notes/notes";
import { copyNotes } from "../../sources/notes/notes-copy";
import { action, madeBy, unit } from "../../test-data/record-fixtures";
import { noteData, notesFixture } from "../../test-data/store-fixtures";
import { seedMatterEvents } from "../../test-data/test-matters";
import { OWNER } from "../identity/read-truth";
import { INSTRUCTIONS } from "../matters/instructions";
import { readOpenMatters } from "../matters/matter-index-reads";
import { appendMatterEvents } from "../matters/matter-writer";
import { readMatterBookAndRecords } from "../matters/matters";
import { readPeople } from "../people/read-people";
import {
  CORRECTIONS,
  EPISODES,
  EXTRACTED,
  INDEX,
  LEDGER,
  MATTER_LOG,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNITS,
} from "../store/memory-paths";
import { dayStart } from "../time/zone-store";
import { messageUnits } from "../units/build-units";
import { recordToldLife } from "../units/record-told-life";
import { readToldLife, TOLD_LIFE } from "../units/told-life";
import type { ObserverReaders } from "./matter-observer-readers";
import { defaultObserverReaders } from "./matter-observer-readers";
import { unavailable } from "./matter-reread";
import type { OwnerStepAsk } from "./owner-step-look";
import { lookAtOwnerSteps, OWNER_STEP_SEEN } from "./owner-step-look";

// Each case reads and writes real stores several times: a busy Mac takes longer than the default 5 s.
setDefaultTimeout(60_000);

const NOW = new Date("2031-08-10T04:00:00Z");
const DAY = "2031-08-01";
const anytime = () => Promise.resolve(true);
const idOf = (n: number) => String(n).padStart(12, "0");
const PAID = "msg:whatsapp|paid-1";

/** Every raw line the made-up sources hold. */
const lines = new Map<string, { at: string; text: string }>();
const readers: ObserverReaders = {
  appointments: () => Promise.resolve(unavailable({ kind: "appointments" })),
  openSteps: () => Promise.resolve(new Map()),
  payments: (req) => Promise.resolve(unavailable(req)),
  projects: () => Promise.resolve([]),
  search: (req) =>
    Promise.resolve({
      fresh: {},
      payload: `${PAID}: ${lines.get(PAID)?.text}`,
      request: req,
      status: "ok",
    }),
  source: ({ ref }) => Promise.resolve(lines.get(ref)),
  unit: (req) => Promise.resolve(unavailable(req)),
};

/** A promise or to-do read from one line of `of`. */
function observe(
  n: number,
  text: string,
  of: Unit,
  { at, ref }: { at: string; ref: string },
  over: Partial<Observation> = {}
) {
  appendJsonl(join(UNITS, `${of.date}.jsonl`), Unit, [of]);
  appendJsonl(EXTRACTED, Extracted, [
    Extracted.parse({
      at,
      observations: 1,
      prompt: "p",
      run: "r1",
      schemaVersion: 1,
      unit: of.id,
      unitHash: of.hash,
    }),
  ]);
  appendJsonl(join(OBSERVATIONS, `${of.date.slice(0, 7)}.jsonl`), Observation, [
    Observation.parse({
      area: null,
      at,
      confidence: 0.9,
      date: of.date,
      id: `obs_${idOf(n)}`,
      importance: 2,
      madeBy: { ...madeBy, unitHash: of.hash },
      quote: text,
      schemaVersion: 1,
      source: { channel: of.source, ref },
      speaker: OWNER,
      subjects: [OWNER],
      text,
      type: "promise",
      tz: "Europe/Berlin",
      unit: of.id,
      validFrom: of.date,
      validTo: null,
      when: null,
      ...over,
    }),
  ]);
  return `obs_${idOf(n)}`;
}

/** A promise or to-do he said, in a chat of its own. */
function say(n: number, text: string, over: Partial<Observation> = {}) {
  const at = `${DAY}T09:15:00.000Z`;
  const ref = `msg:whatsapp|m${n}`;
  lines.set(ref, { at, text: `Well then: ${text}.` });
  const of = unit({
    date: DAY,
    end: `${DAY}T10:00:00.000Z`,
    id: `unit_${idOf(n)}`,
    key: `chat-${n}`,
    source: "whatsapp",
    start: `${DAY}T09:00:00.000Z`,
  });
  return observe(n, text, of, { at, ref }, over);
}

/** A to-do item he typed in his own list, read back by the watcher. */
function type(n: number, title: string, notes?: string) {
  const id = `entry_${idOf(n)}`;
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { list: "Inbox", notes, title },
      at: `${DAY}T10:30:00.000Z`,
      id,
      instruction: undefined,
      kind: "import",
      target: `reminder:${n}`,
      via: "todo_list",
    }),
  ]);
  return id;
}

const loneSteps = async () =>
  (await readMatterBookAndRecords(await readPeople(), "2031-08-10")).ownerSteps;
const lone = async () => (await loneSteps()).map((s) => s.id);

const Payload = z.object({
  refused: z.array(z.unknown()).optional(),
  steps: z.array(
    z.object({
      id: z.string(),
      notes: z.array(z.string()),
      ref: z.string().optional(),
      source: z.object({ channel: z.string() }).optional(),
      words: z.array(z.string()),
    })
  ),
});
/** A model that answers each step by its words, and the calls it was asked. */
function model(answer: Record<string, object | undefined>) {
  const calls: z.infer<typeof Payload>[] = [];
  const ask: OwnerStepAsk = (input) => {
    const payload = Payload.parse(input);
    calls.push(payload);
    return Promise.resolve({
      verdicts: payload.steps.flatMap((s) => {
        const v = answer[s.words[0] ?? ""];
        return v ? [{ steps: [s.id], ...v }] : [];
      }),
    });
  };
  return { ask, calls };
}
const noticed = { verdict: "noticed" };
const follow = (why: string, title: string) => ({
  because: "It would hurt to miss.",
  deadline: null,
  delivery: "private",
  goal: `${title}, finished`,
  impact: "high",
  nextStep: { kind: "do", text: title },
  title,
  verdict: "follow",
  why,
});
const look = (ask: OwnerStepAsk, over = {}) =>
  lookAtOwnerSteps({ ask, mayStart: anytime, now: NOW, readers, ...over });

beforeEach(() => {
  lines.clear();
  for (const path of [
    CORRECTIONS,
    EPISODES,
    EXTRACTED,
    INDEX,
    `${INDEX}-shm`,
    `${INDEX}-wal`,
    INSTRUCTIONS,
    LEDGER,
    MATTER_LOG,
    OBSERVATIONS,
    OWNER_STEP_SEEN,
    SUPERSESSIONS,
    TOLD_LIFE,
    UNITS,
  ]) {
    rmSync(path, { force: true, recursive: true });
  }
});

// Every id here holds a long run of digits: a key carrying one is refused by the writer as a made-up number.
test("owner-step-look-opens-what-hurts-to-miss: each kind opens one matter that holds its step, a near miss opens none, and a second night asks nothing", async () => {
  const cases = {
    asked: say(1, "Life, keep an eye on the parcel for Nina"),
    health: say(2, "I'll book Nina's heart check-up"),
    legal: say(3, "I'll file the appeal with the court"),
    money: say(4, "I'll claim the deposit back from the landlord"),
    promise: say(5, "I'll drive Omar to his surgery"),
  };
  const typed = type(6, "Residence permit", "The office closes the file soon");
  const errand = say(7, "I'll look at the new court shoes");
  const words = new Map((await loneSteps()).map((s) => [s.id, s.name]));
  const { ask, calls } = model({
    ...Object.fromEntries(
      Object.entries(cases).map(([why, id]) => [
        words.get(id) ?? "",
        follow(why, `Outcome ${why}`),
      ])
    ),
    "I'll look at the new court shoes": noticed,
    "Residence permit": follow("legal", "Renew the residence permit"),
  });
  expect((await lone()).toSorted()).toEqual(
    [...Object.values(cases), typed, errand].toSorted()
  );

  const first = await look(ask);

  expect(first).toMatchObject({
    calls: 1,
    failed: 0,
    left: 0,
    unresolved: [],
  });
  expect(calls[0]?.steps.find((s) => s.ref === typed)?.notes).toEqual([
    "The office closes the file soon",
  ]);
  const open = readOpenMatters();
  expect(open).toHaveLength(6);
  for (const id of [...Object.values(cases), typed]) {
    const m = open.find((x) => x.steps.some((s) => s.refs[0]?.ref === id));
    expect(m?.steps).toMatchObject([{ owes: "owner" }]);
    expect(m?.origin).toBe("inferred");
  }
  // Held now: the only owner step left on no matter is the errand.
  expect(await lone()).toEqual([errand]);

  expect(await look(ask)).toMatchObject({ calls: 0, left: 0 });
  expect(calls).toHaveLength(1);
});

test("owner-step-look-next-year: a matter may name the year its step is due, which the words it was said in leave out", async () => {
  const words = "I'll file the tax return by the end of January";
  say(1, words, { when: "2032-01-31" });
  const title = "File the tax return by 31 January 2032";
  expect(
    await look(model({ [words]: follow("legal", title) }).ask)
  ).toMatchObject({ unresolved: [], verdicts: [{ matter: title }] });
  expect(await lone()).toEqual([]);
});

test("owner-step-look-changed-words: a step whose note changed, or his new standing instruction, is looked at again", async () => {
  const id = type(1, "Call the insurer");
  const { ask, calls } = model({ "Call the insurer": noticed });
  await look(ask);
  // The same item, its note changed in his list.
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: { notes: "They cancel the policy on Friday" },
      at: `${DAY}T11:00:00.000Z`,
      id: `entry_${idOf(2)}`,
      instruction: undefined,
      kind: "edit",
      target: "reminder:1",
      via: "todo_list",
    }),
  ]);
  await look(ask);
  expect(calls.map((c) => c.steps.map((s) => s.notes))).toEqual([
    [[]],
    [["They cancel the policy on Friday"]],
  ]);
  // Another day alone asks nothing.
  await look(ask, { now: new Date("2031-08-20T04:00:00Z") });
  expect(calls).toHaveLength(2);
  expect(await lone()).toEqual([id]);
});

test("owner-step-look-covered: a step an open matter covers opens nothing, and is looked at again only once that matter is over", async () => {
  seedMatterEvents([
    {
      at: `${DAY}T08:00:00.000Z`,
      goal: "The lease is signed",
      id: "matter_0000000000a1",
      primary: { at: `${DAY}T08:00:00.000Z`, quote: "q", ref: "msg:line|l1" },
      title: "Sign the lease",
      watch: {
        ends: false,
        expects: "x",
        triggers: [],
        until: "2031-09-01T00:00:00Z",
      },
    },
  ]);
  const id = say(1, "I'll send the signed lease");
  const { ask, calls } = model({
    "I'll send the signed lease": { matter: "m1", verdict: "covered" },
  });
  expect((await look(ask)).verdicts).toMatchObject([
    { matter: "Sign the lease", verdict: "covered" },
  ]);
  expect(readOpenMatters()).toHaveLength(1);
  await look(ask);
  expect(calls).toHaveLength(1);

  appendMatterEvents([
    {
      at: NOW.toISOString(),
      by: "owner",
      ending: "dropped",
      kind: "closed",
      matterId: "matter_0000000000a1",
      refs: [],
    },
  ]);
  // A matter it can no longer name covers nothing: refused twice, so still due.
  expect(await look(ask)).toMatchObject({
    calls: 2,
    unresolved: [{ reason: "no_such_matter" }],
  });
  expect(await lone()).toEqual([id]);
});

test("owner-step-look-done-needs-proof: done stands only on another raw line read in the run and later than the step", async () => {
  const id = say(1, "I'll pay Omar back");
  const typed = type(2, "Omar has his money");
  const at = `${DAY}T12:00:00.000Z`;
  const early = "msg:whatsapp|early-1";
  const page = "msg:whatsapp|page-1";
  lines.set(page, { at, text: "I'll pay Omar back. And the weather?" });
  lines.set(PAID, { at, text: "Got your transfer, thanks!" });
  lines.set(early, { at: `${DAY}T08:00:00.000Z`, text: "Got your transfer" });
  // The model's own `at` never makes an old line a new one.
  const done = (ref: string, quote: string) => ({
    "I'll pay Omar back": { proof: { at, quote, ref }, verdict: "done" },
    "Omar has his money": noticed,
  });
  for (const [bad, reason] of [
    [done(PAID, "I received 500 EUR"), "proof_not_read"],
    [done("msg:whatsapp|m1", "I'll pay Omar back"), "proof_is_own_line"],
    // A later line shown with the step's own words around it.
    [done(page, "I'll pay Omar back"), "proof_is_own_line"],
    // Another open to-do item of the same call says nothing is over.
    [done(typed, "Omar has his money"), "proof_not_read"],
    [done(early, "Got your transfer"), "proof_not_later"],
  ] as const) {
    expect((await look(model(bad).ask)).unresolved).toMatchObject([
      { reason, ref: id },
    ]);
  }
  // It looks first, then cites what it read.
  const answer = model(done(PAID, "Got your transfer")).ask;
  const rounds: number[] = [];
  const ask: OwnerStepAsk = (input, round) => {
    rounds.push(round);
    return round === 1
      ? Promise.resolve({ need: [{ kind: "search", query: "Omar transfer" }] })
      : answer(input, round);
  };
  expect(await look(ask)).toMatchObject({
    calls: 2,
    unresolved: [],
    verdicts: [{ verdict: "done" }],
  });
  expect(rounds).toEqual([1, 2]);
  expect(readOpenMatters()).toEqual([]);
  expect(await look(ask)).toMatchObject({ calls: 0 });
});

test("owner-step-look-reserve: the reserve stops the night, and the next one goes on with the rest", async () => {
  const ids = Array.from({ length: 13 }, (_, i) => say(i + 1, `Errand ${i}`));
  const { ask, calls } = model(
    Object.fromEntries(ids.map((_, i) => [`Errand ${i}`, noticed]))
  );
  let left = 1;
  const once = () => {
    left -= 1;
    return Promise.resolve(left >= 0);
  };
  expect(
    await look(ask, { mayStart: () => Promise.resolve(false) })
  ).toMatchObject({ calls: 0, left: 13 });
  expect(await look(ask, { mayStart: once })).toMatchObject({
    calls: 1,
    left: 3,
  });
  expect(await look(ask)).toMatchObject({ calls: 1, left: 0 });
  const asked = calls.flatMap((c) => c.steps.map((s) => s.words[0]));
  expect(new Set(asked).size).toBe(13);
  expect(asked).toHaveLength(13);
});

test("owner-step-look-marks-only-answers: a failed call, a bad answer or a step changed meanwhile is looked at again", async () => {
  const id = say(1, "I'll file the tax return");
  const title = "File the tax return";
  const { ask } = model({ "I'll file the tax return": follow("legal", title) });
  expect(
    await look(() => Promise.reject(new Error("model down")))
  ).toMatchObject({ failed: 1, left: 1 });
  expect(await look(() => Promise.resolve("no json"))).toMatchObject({
    calls: 2,
    unresolved: [{ reason: "no_verdict" }],
  });
  // A number its source does not hold is refused, never written.
  const invented = model({
    "I'll file the tax return": follow("legal", "Pay 4821 EUR of tax"),
  });
  expect(await look(invented.ask)).toMatchObject({
    unresolved: [
      { numbers: ["4821"], reason: "number_not_in_source", ref: id },
    ],
    verdicts: [],
  });
  // Another writer gave the step a matter while the model read.
  expect(
    await look(async (input, round) => {
      seedMatterEvents([
        {
          at: `${DAY}T09:15:00.000Z`,
          id: "matter_0000000000b1",
          primary: {
            at: `${DAY}T09:15:00.000Z`,
            quote: "q",
            ref: "msg:whatsapp|m1",
          },
          steps: [{ kind: "promise", ref: id }],
          title,
        },
      ]);
      return await ask(input, round);
    })
  ).toMatchObject({
    calls: 1,
    unresolved: [{ reason: "changed_meanwhile" }],
    verdicts: [],
  });
  expect(readOpenMatters().map((m) => m.id)).toEqual(["matter_0000000000b1"]);
});

test("owner-step-look-dry: a dry run says what it would open and writes nothing", async () => {
  const id = say(1, "I'll file the tax return");
  const { ask } = model({
    "I'll file the tax return": follow("legal", "File the tax return"),
  });
  expect((await look(ask, { dry: true })).verdicts).toEqual([
    {
      because: "It would hurt to miss.",
      matter: "File the tax return",
      steps: [{ ref: id, words: "I'll file the tax return" }],
      verdict: "follow",
      why: "legal",
    },
  ]);
  expect(existsSync(MATTER_LOG)).toBe(false);
  expect(existsSync(OWNER_STEP_SEEN)).toBe(false);
  expect(await lone()).toEqual([id]);
});

test("owner-step-look-unreadable: a step whose own line is gone is listed with why, never judged", async () => {
  say(1, "I'll file the tax return");
  lines.clear();
  expect(await look(model({}).ask, { dry: true })).toMatchObject({
    calls: 0,
    unresolved: [{ reason: "unreadable", words: "I'll file the tax return" }],
  });
});

test("owner-step-look-real-sources: a step from a note or from what he told Life is read again through its unit", async () => {
  const words = "I'll file the appeal with the court";
  const { now: at, save, source } = notesFixture();
  save(1, noteData(`Court\n${words}`));
  copyNotes(source, ARCHIVE, at);
  recordToldLife(words);
  const since = new Date(at - DAY_MS);
  for (const [n, events] of [
    readAppleNotes(since),
    readToldLife(since),
  ].entries()) {
    const [event] = events;
    const [built] = messageUnits(events, () => null);
    if (!(event && built)) {
      throw new Error("no made-up line");
    }
    observe(n + 1, words, built.unit, { at: event.at, ref: event.id });
  }
  const now = new Date();
  const { ask, calls } = model({ [words]: noticed });
  expect(
    await look(ask, { now, readers: defaultObserverReaders(now) })
  ).toMatchObject({ calls: 1, unresolved: [] });
  expect(calls[0]?.steps.map((s) => s.source?.channel).toSorted()).toEqual([
    "notes",
    "told-life",
  ]);
});

test("owner-step-look-failing-group: a step whose call always fails never keeps the others from their look", async () => {
  const errands = Array.from({ length: 11 }, (_, i) => `Errand ${i + 1}`);
  for (const [i, words] of errands.entries()) {
    say(i + 1, words);
  }
  const { ask, calls } = model(
    Object.fromEntries(errands.map((words) => [words, noticed]))
  );
  const poisoned: OwnerStepAsk = (input, round) =>
    Payload.parse(input).steps.some((s) => s.words[0] === "Errand 1")
      ? Promise.reject(new Error("too long"))
      : ask(input, round);
  // A dry run goes on to the next group, and says which steps a failed call left.
  const dry = await look(poisoned, { dry: true });
  expect(dry).toMatchObject({
    failed: 1,
    verdicts: [{ steps: [{ words: "Errand 11" }], verdict: "noticed" }],
  });
  expect(dry.unresolved.map((u) => u.reason)).toEqual(
    Array.from({ length: 10 }, () => "call_failed")
  );
  calls.length = 0;
  const left: number[] = [];
  for (const day of ["10", "11", "12", "13"]) {
    const now = new Date(`2031-08-${day}T04:00:00Z`);
    left.push((await look(poisoned, { now })).left);
  }
  // The whole group, then all but the eleventh, then the failing step alone.
  expect(left).toEqual([11, 10, 1, 1]);
  expect(
    calls.flatMap((c) => c.steps.map((s) => s.words[0])).toSorted()
  ).toEqual(errands.slice(1).toSorted());
});

test("owner-step-look-bad-read-request: a read asked in the wrong form costs itself alone", async () => {
  say(1, "I'll pay Omar back");
  lines.set(PAID, { at: `${DAY}T12:00:00.000Z`, text: "Got your transfer" });
  const { ask } = model({ "I'll pay Omar back": noticed });
  const reads: unknown[] = [];
  await look((input, round) => {
    if (round === 1) {
      return Promise.resolve({
        need: [{ kind: "photo" }, { kind: "search", query: "Omar transfer" }],
      });
    }
    reads.push(...z.object({ reads: z.array(z.unknown()) }).parse(input).reads);
    return ask(input, round);
  });
  expect(reads).toMatchObject([{ request: { kind: "search" } }]);
});

test("owner-step-look-covered-by-new: on the second try a step can be covered by the matter the first answer opened", async () => {
  say(1, "I'll file the appeal");
  const other = say(2, "I'll send the appeal to the court");
  const first = model({
    "I'll file the appeal": follow("legal", "File the appeal"),
    "I'll send the appeal to the court": follow("legal", "Pay 4821 EUR"),
  });
  const second = model({
    "I'll send the appeal to the court": { matter: "m1", verdict: "covered" },
  });
  expect(
    await look((input, round) =>
      (Payload.parse(input).refused ? second : first).ask(input, round)
    )
  ).toMatchObject({
    calls: 2,
    unresolved: [],
    verdicts: [
      { matter: "File the appeal", verdict: "follow" },
      {
        matter: "File the appeal",
        steps: [{ ref: other }],
        verdict: "covered",
      },
    ],
  });
  expect(readOpenMatters()).toHaveLength(1);
});

test("owner-step-look-loose-form: a day alone is a deadline, and a bad next step or a needless watch goes, never the matter", async () => {
  const words = "I'll file the appeal with the court";
  const id = say(1, words);
  const { ask } = model({
    [words]: {
      ...follow("legal", "File the appeal"),
      deadline: "2031-09-30",
      nextStep: { kind: "call", text: "Call the court" },
      watch: { expects: "x" },
    },
  });
  expect(await look(ask)).toMatchObject({ calls: 1, unresolved: [] });
  const [m] = readOpenMatters();
  expect(m?.steps[0]?.refs[0]?.ref).toBe(id);
  // The last second of that day where he is.
  expect(Date.parse(m?.deadline ?? "")).toBe(
    dayStart("2031-10-01").getTime() - 1000
  );
  expect(m?.nextStep).toBeUndefined();
  expect(m?.watch).toBeUndefined();
});

test("owner-step-look-linked-note: an amount only in the linked to-do item's note may be named", async () => {
  const words = "I'll pay the roofer";
  const id = say(1, words);
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      after: {
        list: "Inbox",
        notes: "The bill is 4821 EUR",
        title: "Pay the roofer",
      },
      at: `${DAY}T10:30:00.000Z`,
      id: `entry_${idOf(1)}`,
      instruction: { at: `${DAY}T09:15:00.000Z`, quote: words, ref: id },
    }),
  ]);
  const title = "Pay the roofer 4821 EUR";
  expect(
    await look(model({ [words]: follow("money", title) }).ask)
  ).toMatchObject({ calls: 1, unresolved: [], verdicts: [{ matter: title }] });
  expect(await lone()).toEqual([]);
});

test("owner-step-look-second-try: a number only Life's own words state goes back to the model once, with why", async () => {
  const words = "Avery will pay the roofer 4821 EUR";
  const id = say(1, "I'll pay the roofer", { text: words });
  const first = model({ [words]: follow("money", "Pay the roofer 4821 EUR") });
  const second = model({ [words]: follow("money", "Pay the roofer") });
  const ask: OwnerStepAsk = (input, round) =>
    (Payload.parse(input).refused ? second : first).ask(input, round);
  expect(await look(ask)).toMatchObject({
    calls: 2,
    unresolved: [],
    verdicts: [{ matter: "Pay the roofer", steps: [{ ref: id }] }],
  });
  expect(second.calls[0]?.refused).toEqual([
    { numbers: ["4821"], reason: "number_not_in_source", step: "s1" },
  ]);
  expect(await lone()).toEqual([]);
});
