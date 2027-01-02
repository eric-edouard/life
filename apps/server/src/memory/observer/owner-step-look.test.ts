import {
  afterEach,
  beforeEach,
  expect,
  setDefaultTimeout,
  setSystemTime,
  test,
} from "bun:test";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { DAY as DAY_MS } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { setSettings, settings } from "../../core/settings";
import { Extracted } from "../../records/extracted";
import { LedgerEntry } from "../../records/ledger-entry";
import type { MatterNow } from "../../records/matter-event";
import { MatterFollowedFor } from "../../records/matter-event";
import { Observation } from "../../records/observation";
import { Supersession } from "../../records/supersession";
import { Unit } from "../../records/unit";
import { ARCHIVE } from "../../sources/archive/archived";
import { readAppleNotes } from "../../sources/notes/notes";
import { copyNotes } from "../../sources/notes/notes-copy";
import { action, madeBy, unit } from "../../test-data/record-fixtures";
import {
  conversation,
  noteData,
  notesFixture,
  pageFixture,
  turnFixture,
  voiceServer,
} from "../../test-data/store-fixtures";
import { seedMatterEvents } from "../../test-data/test-matters";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore, storeFiles } from "../../voice-server/voice-store";
import { OWNER } from "../identity/read-truth";
import { INSTRUCTIONS } from "../matters/instructions";
import { readMatterById, readOpenMatters } from "../matters/matter-index-reads";
import type { FreshRead } from "../matters/matter-support";
import { appendMatterEvents } from "../matters/matter-writer";
import { readMatterBookAndRecords } from "../matters/matters";
import { oneMatter } from "../needs-owner/matter-list";
import { readPeople } from "../people/read-people";
import { readMatterThread } from "../reads/matter-thread";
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
import { voiceUnitId } from "../units/unit-ids";
import { ObserverAction } from "./matter-observer-action-parts";
import { buildObserverAction } from "./matter-observer-actions";
import type { ObserverReaders } from "./matter-observer-readers";
import { defaultObserverReaders } from "./matter-observer-readers";
import { readSourceAgain, unavailable } from "./matter-reread";
import { lookAtOwnerSteps, OWNER_STEP_SEEN } from "./owner-step-look";
import type { OwnerStepAsk } from "./owner-step-look-parts";

// Each case reads and writes real stores several times: a busy Mac takes longer than the default 5 s.
setDefaultTimeout(60_000);

const NOW = new Date("2031-08-10T04:00:00Z");
const DAY = "2031-08-01";
const HASH = "0123456789abcdef";
const anytime = () => Promise.resolve(true);
const idOf = (n: number) => String(n).padStart(12, "0");
const PAID = "msg:whatsapp|paid-1";

/** Every raw line the made-up sources hold. */
const lines = new Map<string, { at: string; text: string }>();
/** What each made-up unit's lines read now, by their refs. */
const units = new Map<string, Record<string, FreshRead>>();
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
  turnsNear: () => Promise.resolve([]),
  unit: (req) =>
    Promise.resolve({
      fresh: units.get(req.unitId) ?? {},
      request: req,
      status: "ok",
    }),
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
      kind: z.string().optional(),
      notes: z.array(z.string()),
      people: z.array(z.string()).optional(),
      ref: z.string().optional(),
      saidBy: z.string().optional(),
      source: z
        .object({
          changed: z.boolean().optional(),
          channel: z.string(),
          kept: z.boolean().optional(),
          quote: z.string().optional(),
        })
        .optional(),
      sameLineMatters: z.array(z.unknown()).optional(),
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

afterEach(() => {
  setSystemTime();
});

beforeEach(() => {
  lines.clear();
  units.clear();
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
  for (const [why, id] of [...Object.entries(cases), ["legal", typed]]) {
    const m = open.find((x) => x.steps.some((s) => s.refs[0]?.ref === id));
    expect(m?.followedFor).toBe(
      why === "asked" ? undefined : MatterFollowedFor.parse(why)
    );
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
  lines.set(page, { at, text: "Avery: I'll pay Omar back. And the weather?" });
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
    // The step's own words with their speaker before them.
    [done(page, "Avery: I'll pay Omar back"), "proof_is_own_line"],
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

/** A step said in a unit whose lines are `unitLines` now: none opens by its ref, as for a voice server cut again. */
function sayIn(
  n: number,
  source: Unit["source"],
  text: string,
  ref: string,
  unitLines: Record<string, FreshRead> = {},
  hash?: string
) {
  const at = `${DAY}T09:15:00.000Z`;
  const of = unit({
    date: DAY,
    end: `${DAY}T10:00:00.000Z`,
    ...(hash === undefined ? {} : { hash }),
    id: `unit_${idOf(n)}`,
    key: `talk-${n}`,
    source,
    start: `${DAY}T09:00:00.000Z`,
  });
  units.set(of.id, unitLines);
  return observe(n, text, of, { at, ref });
}

test("owner-step-look-proof-repeats-step: a proof quote that repeats the step's words is refused once, and the words that show it is over settle it", async () => {
  const words = "renew the permit";
  say(1, words);
  const at = `${DAY}T12:00:00.000Z`;
  const ref = "msg:whatsapp|later-1";
  lines.set(ref, { at, text: "I went to renew the permit today, all done" });
  const refused: unknown[] = [];
  const ask: OwnerStepAsk = (input) => {
    const again = Payload.parse(input).refused;
    refused.push(...(again ?? []));
    const quote = again
      ? "all done"
      : "I went to renew the permit today, all done";
    return Promise.resolve({
      verdicts: [{ proof: { at, quote, ref }, steps: ["s1"], verdict: "done" }],
    });
  };
  expect(await look(ask)).toMatchObject({
    calls: 2,
    unresolved: [],
    verdicts: [{ verdict: "done" }],
  });
  expect(refused).toMatchObject([{ reason: "proof_is_own_line", step: "s1" }]);
});

test("owner-step-look-moved-line: a line that opens under another ref is found in its unit, and the matter cites that ref", async () => {
  const at = `${DAY}T09:15:00.000Z`;
  const other = { at, text: "09:20 Nina: And the weather?" };
  // A turn ref with no time, a turn whose recording was cut again, a mail kept under its former source's name.
  sayIn(1, "voice", "I'll file the appeal", "job-1:7", {
    [`job-1:7@${at}`]: { at, text: "09:15 Avery: I'll file the appeal" },
  });
  sayIn(2, "voice", "I'll claim the deposit back", `job-2:7@${at}`, {
    [`job-2:7@${DAY}T09:20:00.000Z`]: other,
    [`job-3:2@${at}`]: { at, text: "09:15 Avery: I'll claim the deposit back" },
  });
  sayIn(3, "mail", "I'll renew the permit", "old-1", {
    "msg:gmail|new-1": { at, text: "Hello, I'll renew the permit. Avery" },
  });
  const { ask } = model({
    "I'll claim the deposit back": follow("money", "Claim the deposit"),
    "I'll file the appeal": follow("legal", "File the appeal"),
    "I'll renew the permit": follow("legal", "Renew the permit"),
  });
  expect(await look(ask)).toMatchObject({ keptQuotes: 0, unresolved: [] });
  expect(
    readOpenMatters()
      .map((m) => m.primary.ref)
      .toSorted()
  ).toEqual([`job-1:7@${at}`, `job-3:2@${at}`, "msg:gmail|new-1"]);
});

test("owner-step-look-kept-quote: a step whose line opens no more is judged on its kept quote, and its matter reads and changes like any", async () => {
  const gone = sayIn(1, "voice", "I'll file the appeal", "job-1:7");
  // Its line opens, but it was edited or the quote ran on into the next message.
  const across = say(2, "I'll claim it back. The deposit, by Friday");
  lines.set("msg:whatsapp|m2", {
    at: `${DAY}T09:15:00.000Z`,
    text: "I'll claim it back.",
  });
  const { ask, calls } = model({
    "I'll claim it back. The deposit, by Friday": follow(
      "money",
      "Claim the deposit"
    ),
    "I'll file the appeal": follow("legal", "File the appeal"),
  });
  expect(await look(ask)).toMatchObject({
    calls: 1,
    keptQuotes: 1,
    unresolved: [],
  });
  expect(
    calls[0]?.steps
      .map(({ source: { changed, kept, quote } = { channel: "" } }) => ({
        changed,
        kept,
        quote,
      }))
      .toSorted((a, b) => (a.quote ?? "").localeCompare(b.quote ?? ""))
  ).toEqual([
    { changed: true, kept: undefined, quote: "I'll claim it back." },
    { changed: undefined, kept: true, quote: "I'll file the appeal" },
  ]);
  expect(await lone()).toEqual([]);

  for (const id of [gone, across]) {
    const shown = await oneMatter([id]);
    expect(shown?.steps.map((s) => s.ref)).toEqual([id]);
    const matter = shown?.id ?? "";
    expect(await readMatterThread(matter)).toMatchObject({
      matter,
      thread: [{ facts: [id] }],
    });
    // Its line still closed, a later look changes it on a new message; on the closed line alone it proves nothing new.
    const stored = readMatterById(matter);
    if (!stored) {
      throw new Error("no matter");
    }
    const news = { at: NOW.toISOString(), text: "The office wrote back" };
    const change = (sources: MatterNow["sources"]) => {
      const evidence = new Map([["msg:whatsapp|m9", news]]);
      const built = buildObserverAction(
        ObserverAction.parse({
          action: "revise",
          id: matter,
          impact: "medium",
          sources,
        }),
        {
          at: NOW.toISOString(),
          byId: new Map([[matter, stored]]),
          items: [],
          lookup: [stored],
          nowMs: NOW.getTime(),
          policyHashOf: () => HASH,
          readInRun: evidence,
          roundNotes: new Map(),
        }
      );
      if ("rejection" in built) {
        throw new Error(built.rejection.reason);
      }
      return appendMatterEvents(built.drafts, { evidence }).refused.map(
        (r) => r.reason
      );
    };
    expect(change([stored.primary])).toEqual(["derived_only"]);
    expect(
      change([
        stored.primary,
        {
          at: news.at,
          channel: "whatsapp",
          quote: news.text,
          ref: "msg:whatsapp|m9",
        },
      ])
    ).toEqual([]);
  }
});

/** His deletion of `refs`, as the reads apply it. */
const deleted = (refs: string[], over = {}) =>
  `${JSON.stringify({
    at: NOW.toISOString(),
    cuts: [],
    kind: "deleted",
    oldHashes: [],
    refs,
    said: "delete it",
    schemaVersion: 1,
    shown: [],
    withSources: false,
    ...over,
  })}\n`;

test("owner-step-look-deleted-stays-out: a kept quote never brings back what he deleted, by any of its names, before the look or during it", async () => {
  const words = "I'll file the appeal";
  const at = `${DAY}T09:15:00.000Z`;
  const id = sayIn(1, "voice", words, `job-1:7@${at}`);
  const { ask, calls } = model({ [words]: noticed });
  for (const ref of [id, "job-1:7", `unit_${idOf(1)}`]) {
    writeFileSync(CORRECTIONS, deleted([ref]));
    expect(await look(ask)).toMatchObject({ calls: 0, unresolved: [] });
    rmSync(CORRECTIONS);
  }
  // Deleted once the run had read its records.
  const during: ObserverReaders = {
    ...readers,
    source: () => {
      writeFileSync(CORRECTIONS, deleted(["job-1:7"]));
      return Promise.resolve(undefined);
    },
  };
  expect(await look(ask, { readers: during })).toMatchObject({
    calls: 0,
    keptQuotes: 0,
    unresolved: [{ reason: "changed_meanwhile" }],
  });
  expect(calls).toEqual([]);
});

test("owner-step-look-kept-quote-over-deleted-line: a quote that ran on into a line he deleted is never used again, though its fact cites the line before and was read under an older hash", async () => {
  const quote = "I'll claim it back. The deposit, from Nina";
  // The chat grew since: the deletion names the unit's hash then, not the one the fact was read under.
  const id = sayIn(1, "whatsapp", quote, "msg:whatsapp|m2", {}, "a".repeat(16));
  // An older deletion names no derived read it was shown to (`shown`).
  setSystemTime(NOW);
  const deletionAt = (at: string) =>
    deleted(["msg:whatsapp|m3"], { at, oldHashes: ["b".repeat(16)] });
  const { ask, calls } = model({ [quote]: follow("money", "Claim it") });
  // Deleted while the model read: its answer opens nothing.
  const during: OwnerStepAsk = async (input, round) => {
    writeFileSync(CORRECTIONS, deletionAt(NOW.toISOString()));
    return await ask(input, round);
  };
  expect(await look(during)).toMatchObject({
    calls: 1,
    unresolved: [{ reason: "changed_meanwhile", ref: id }],
    verdicts: [],
  });
  expect(readOpenMatters()).toEqual([]);
  // Deleted before: the model is never shown it, and no turn of the night is spent on it.
  writeFileSync(CORRECTIONS, deletionAt("2031-08-02T09:00:00.000Z"));
  expect(
    await look(ask, { mayStart: () => Promise.reject(new Error("asked")) })
  ).toMatchObject({ calls: 0, left: 0 });
  expect(await look(ask)).toMatchObject({
    calls: 0,
    keptQuotes: 0,
    unresolved: [{ reason: "kept_quote_before_deletion", ref: id }],
  });
  expect(calls).toHaveLength(1);
  // The line itself opens again: judged on what it says now, the deleted words never in its quote.
  lines.set("msg:whatsapp|m2", {
    at: `${DAY}T09:15:00.000Z`,
    text: "I'll claim it back.",
  });
  expect(await look(ask)).toMatchObject({ calls: 1, unresolved: [] });
  expect(calls[1]?.steps[0]?.source).toMatchObject({
    changed: true,
    quote: "I'll claim it back.",
  });
  expect(readOpenMatters().map((m) => m.primary.quote)).toEqual([
    "I'll claim it back.",
  ]);
});

test("owner-step-look-deleted-between-groups: once he deleted anything, no later group is shown what the run had read", async () => {
  // Two groups: ten steps, then one.
  for (let i = 1; i <= 11; i += 1) {
    say(i, `Step number ${i}`);
  }
  setSystemTime(NOW);
  const shown: string[] = [];
  const ask: OwnerStepAsk = (input) => {
    shown.push(JSON.stringify(input));
    writeFileSync(CORRECTIONS, deleted(["msg:whatsapp|around-1"]));
    return Promise.resolve({ verdicts: [] });
  };
  expect(await look(ask)).toMatchObject({ left: 1 });
  expect(shown.join("\n")).toContain("Step number 10");
  expect(shown.join("\n")).not.toContain("Step number 11");
});

test("owner-step-look-deleted-during-call: an answer is dropped when he deleted anything while the model read, even a line no step cites", async () => {
  const words = "I'll file the appeal";
  const id = say(1, words);
  setSystemTime(NOW);
  const { ask, calls } = model({ [words]: follow("legal", "File it") });
  const during: OwnerStepAsk = async (input, round) => {
    writeFileSync(CORRECTIONS, deleted(["msg:whatsapp|around-1"]));
    return await ask(input, round);
  };
  expect(await look(during)).toMatchObject({
    calls: 1,
    unresolved: [{ reason: "changed_meanwhile", ref: id }],
    verdicts: [],
  });
  expect(readOpenMatters()).toEqual([]);
  // The next night reads again, and the line still opens.
  setSystemTime(new Date(NOW.getTime() + DAY_MS));
  expect(await look(ask)).toMatchObject({ calls: 1, unresolved: [] });
  expect(calls).toHaveLength(2);
});

test("owner-step-look-changed-turn: a turn reworded at its own instant is shown as it reads now, another turn at its old index never is", async () => {
  const at = `${DAY}T09:15:00.000Z`;
  const [reworded, moved] = ["I'll file the appeal", "I'll claim the deposit"];
  sayIn(1, "voice", reworded, `job-1:7@${at}`);
  sayIn(2, "voice", moved, `job-2:7@${at}`);
  const long = `I will file that appeal. ${"And so on. ".repeat(60)}`.trim();
  lines.set(`job-1:7@${at}`, { at, text: long });
  lines.set(`job-2:7@${at}`, {
    at: `${DAY}T09:20:00.000Z`,
    text: "And the weather?",
  });
  const groups: unknown[] = [];
  const { ask, calls } = model({
    [moved]: follow("money", "Claim it"),
    [reworded]: follow("legal", "File it"),
  });
  expect(
    await look(ask, { onGroup: (g: unknown) => groups.push(g) })
  ).toMatchObject({ calls: 1, keptQuotes: 1, unresolved: [] });
  const sourceOf = (words: string) =>
    calls[0]?.steps.find((s) => s.words[0] === words)?.source;
  expect(sourceOf(reworded)).toMatchObject({ changed: true, quote: long });
  expect(sourceOf(moved)).toMatchObject({ kept: true, quote: moved });
  // The matter keeps 300 characters of it.
  expect(
    readOpenMatters()
      .map((m) => m.primary.quote)
      .toSorted((a = "", b = "") => a.localeCompare(b))
  ).toEqual([long.slice(0, 300).trim(), moved]);
  expect(groups).toMatchObject([{ left: 0, verdicts: [{}, {}] }]);
});

test("owner-step-look-hidden-source: a step from a source he hid is not looked at until he shows it again", async () => {
  sayIn(1, "voice", "I'll file the appeal", "job-1:7");
  const { ask, calls } = model({ "I'll file the appeal": noticed });
  try {
    setSettings({ memory: { hiddenSources: ["voice"] } });
    expect(await look(ask)).toMatchObject({ calls: 0, left: 0 });
  } finally {
    setSettings({ memory: null });
  }
  expect(await look(ask)).toMatchObject({ calls: 1, keptQuotes: 1 });
  expect(calls).toHaveLength(1);
});

test("owner-step-look-real-voice: a recorded turn is read again from the voice server, whatever time its ref was kept with, is proof by its own time, and reads nothing once its recording's day is deleted", async () => {
  const words = "I'll pay Omar back";
  const talk = (at: string, text: string) => ({
    captureTiming: { at, text, words: [] },
    speakerId: "speaker_0",
    text,
  });
  const [first, second] = [`${DAY}T09:15:00.000Z`, `${DAY}T09:40:00.000Z`];
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [talk(first, words), talk(second, "Omar has his money now")],
    }),
  });
  const { sources } = settings();
  setSettings({ sources: [...sources, "voice"] });
  const store = openStore();
  try {
    apply(
      store,
      pageFixture({
        conversations: [
          conversation("talk-1", {
            endAt: `${DAY}T10:00:00.000Z`,
            startAt: `${DAY}T09:00:00.000Z`,
          }),
        ],
        turns: [
          turnFixture(0, first, null, null, "talk-1", true),
          turnFixture(1, second, null, null, "talk-1", true),
        ],
      })
    );
    voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
    sayIn(1, "voice", words, `job-1:0@${DAY}T09:14:59.000Z`);
    const proof = {
      at: second,
      quote: "Omar has his money now",
      ref: `job-1:1@${second}`,
    };
    const { ask, calls } = model({ [words]: { proof, verdict: "done" } });
    expect(
      await look(ask, { readers: defaultObserverReaders(NOW) })
    ).toMatchObject({
      keptQuotes: 0,
      unresolved: [],
      verdicts: [{ verdict: "done" }],
    });
    expect(calls).toHaveLength(1);
    // A turn cited alone is its own line, never the one before it.
    const read = await readSourceAgain({ at: second, ref: proof.ref });
    expect(read?.at).toBe(second);
    expect(read?.text).toContain(proof.quote);
    expect(read?.text).not.toContain(words);
    // Regression case: turn-of-deleted-day-reads-nothing
    writeFileSync(CORRECTIONS, deleted([voiceUnitId("talk-1", DAY)]));
    expect(
      await readSourceAgain({ at: second, ref: proof.ref })
    ).toBeUndefined();
  } finally {
    store.close();
    const { cursor, file } = storeFiles();
    for (const path of [cursor, file, `${file}-shm`, `${file}-wal`]) {
      rmSync(path, { force: true });
    }
    setSettings({ sources });
    server.close();
  }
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
    calls
      .flatMap((c) => c.steps.map((s) => s.words[0] ?? ""))
      .toSorted((a, b) => a.localeCompare(b))
  ).toEqual(errands.slice(1).toSorted((a, b) => a.localeCompare(b)));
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

test("told-step-judged: a told to_do about him reaches the look (cost-bounded to due today/later or recorded in 7 days), opens a matter holding it, is not re-asked, and stays out of default ownerStepsOf", async () => {
  const manager = "person:manager";
  const told = (
    n: number,
    text: string,
    at: string,
    over: Partial<Observation> = {}
  ) => {
    const ref = `msg:whatsapp|m${n}`;
    lines.set(ref, { at, text });
    const of = unit({
      date: at.slice(0, 10),
      end: at,
      id: `unit_${idOf(n)}`,
      key: `chat-${n}`,
      source: "whatsapp",
      start: at,
    });
    return observe(
      n,
      text,
      of,
      { at, ref },
      {
        about: OWNER,
        speaker: manager,
        subjects: [OWNER, manager],
        type: "to_do",
        ...over,
      }
    );
  };
  const dated = told(
    1,
    "The shop tax is due on the 24th",
    "2031-07-01T09:00:00.000Z",
    {
      when: "2031-08-24",
    }
  );
  told(2, "Send the signed form", "2031-08-03T10:00:00.000Z", {
    when: "2031-08-05",
  });
  // Past its date and older than 7 days: skipped by cost bound.
  told(3, "Pay the old bill", "2031-08-01T09:00:00.000Z", {
    when: "2031-08-05",
  });
  // Conditional or not about him: skipped by the usual rules.
  told(4, "If you open early, lock the gate", "2031-08-09T09:00:00.000Z", {
    modality: "conditional",
    when: "2031-08-24",
  });
  told(5, "Pat needs to file the report", "2031-08-09T09:00:00.000Z", {
    about: manager,
    when: "2031-08-24",
  });
  // Retired told to_do: skipped.
  const retiredId = told(6, "Renew the sticker", "2031-08-09T09:00:00.000Z", {
    when: "2031-08-24",
  });
  appendJsonl(SUPERSESSIONS, Supersession, [
    {
      at: "2031-08-09T10:00:00.000Z",
      by: dated,
      madeBy,
      observation: retiredId,
      schemaVersion: 1,
      validTo: "2031-08-09",
      why: "Replaced by a newer reading",
    },
  ]);

  // Default ownerStepsOf (other readers) leaves all of them out.
  expect(await lone()).toEqual([]);

  const title = "Pay the shop tax";
  const first = model({
    "The shop tax is due on the 24th": follow("money", title),
    "Send the signed form": noticed,
  });
  const res = await look(first.ask);
  expect(res.calls).toBe(1);
  expect(res.unresolved).toEqual([]);
  const sent = first.calls[0]?.steps ?? [];
  expect(
    sent.map((s) => s.words[0] ?? "").toSorted((a, b) => a.localeCompare(b))
  ).toEqual(["Send the signed form", "The shop tax is due on the 24th"]);
  const datedShown = sent.find(
    (s) => s.words[0] === "The shop tax is due on the 24th"
  );
  expect(datedShown).toMatchObject({
    kind: "to_do",
    people: ["manager"],
    saidBy: "manager",
  });

  // Follow opens a matter holding the told step, owned by the owner.
  const [opened] = readOpenMatters();
  expect(opened?.title).toBe(title);
  expect(
    opened?.steps.some((s) => s.refs[0]?.ref === dated && s.owes === "owner")
  ).toBe(true);
  expect(opened?.people).toEqual([manager]);

  // Next look asks nothing: dated left (now held) and recent stays marked.
  const second = model({});
  expect(await look(second.ask)).toMatchObject({ calls: 0, left: 0 });
  expect(second.calls).toHaveLength(0);
  expect(await lone()).toEqual([]);
});

test.each([
  ["done", true, []],
  ["dropped", false, ["The shop insurance is due"]],
] as const)(
  "told-step-he-ended: what someone told him never comes back once he ended its matter (%s), covered before: %p",
  async (ending, isCoveredFirst, askedAfter) => {
    const id = "matter_0000000000b1";
    const ref = "msg:whatsapp|m1";
    const at = `${DAY}T09:15:00.000Z`;
    seedMatterEvents([
      {
        at,
        goal: "The shop tax is paid",
        id,
        primary: { at, quote: "tax", ref },
        title: "Pay the shop tax",
      },
    ]);
    const told = { about: OWNER, speaker: "person:manager" };
    const due = { type: "to_do", when: "2031-08-24" } as const;
    say(1, "The shop tax is due", { ...told, ...due });
    say(2, "The shop insurance is due", { ...told, ...due });
    const { ask, calls } = model({
      "The shop insurance is due": noticed,
      "The shop tax is due": { matter: "m1", verdict: "covered" },
    });
    const wordsAsked = () =>
      calls.splice(0).flatMap((c) => c.steps.flatMap((s) => s.words));
    if (isCoveredFirst) {
      await look(ask);
    }
    expect(wordsAsked().includes("The shop tax is due")).toBe(isCoveredFirst);
    appendMatterEvents([
      {
        at: NOW.toISOString(),
        by: "owner",
        ending,
        kind: "closed",
        matterId: id,
        refs: [],
      },
    ]);
    await look(ask);
    expect(wordsAsked()).toEqual([...askedAfter]);
    expect(readOpenMatters()).toEqual([]);
  }
);

test("owner-step-same-line: a step is shown the matters already resting on its line, open ones by the call's id and ended ones with how, and no others", async () => {
  const at = `${DAY}T09:15:00.000Z`;
  const onLine = (n: number, ref: string, title: string) => ({
    at,
    goal: `${title}, settled`,
    id: `matter_0000000000c${n}`,
    primary: { at, quote: "school", ref },
    title,
  });
  seedMatterEvents([
    onLine(1, "msg:whatsapp|elsewhere", "Renew the insurance"),
    onLine(2, "msg:whatsapp|m1", "Pay the school"),
    onLine(3, "msg:whatsapp|m1", "File the resignation"),
  ]);
  const why = {
    at: `${DAY}T10:00:00.000Z`,
    quote: "I am staying at the school",
    ref: "msg:whatsapp|stay-1",
  };
  appendMatterEvents(
    [
      {
        at: NOW.toISOString(),
        by: "model",
        ending: "done",
        kind: "closed",
        matterId: "matter_0000000000c3",
        refs: [why],
      },
    ],
    { evidence: new Map([[why.ref, { at: why.at, text: why.quote }]]) }
  );
  // A later line that only updated a matter is on it too.
  const news = {
    at: `${DAY}T09:15:00.000Z`,
    quote: "Renew the cover",
    ref: "msg:whatsapp|m3",
  };
  appendMatterEvents(
    [
      {
        at: NOW.toISOString(),
        by: "model",
        kind: "revised",
        matterId: "matter_0000000000c1",
        refs: [news],
      },
    ],
    { evidence: new Map([[news.ref, { at: news.at, text: news.quote }]]) }
  );
  say(1, "File the resignation before the term ends");
  say(2, "Send the parcel");
  say(3, "Renew the cover");
  lines.set(why.ref, { at: why.at, text: why.quote });
  const { ask, calls } = model({
    // What it was shown of the ending is proof enough: it opens nothing.
    "File the resignation before the term ends": {
      proof: why,
      verdict: "done",
    },
    "Renew the cover": noticed,
    "Send the parcel": noticed,
  });
  const { unresolved } = await look(ask);
  expect(unresolved).toEqual([]);
  expect(readOpenMatters()).toHaveLength(2);
  const shown = new Map(
    calls.flatMap((c) => c.steps.map((s) => [s.words[0], s.sameLineMatters]))
  );
  expect(shown.get("File the resignation before the term ends")).toEqual([
    {
      ended: { as: "done", at: NOW.toISOString(), refs: [why] },
      goal: "File the resignation, settled",
      title: "File the resignation",
    },
    { goal: "Pay the school, settled", matter: "m2", title: "Pay the school" },
  ]);
  expect(shown.get("Renew the cover")).toEqual([
    {
      goal: "Renew the insurance, settled",
      matter: "m1",
      title: "Renew the insurance",
    },
  ]);
  expect(shown.get("Send the parcel")).toBeUndefined();
});

test("a model pause leaves the original work due without spending a try", async () => {
  const paused = Object.assign(new Error("waiting"), { name: "model_paused" });
  say(1, "Errand");
  await expect(look(() => Promise.reject(paused))).rejects.toBe(paused);
  const { ask } = model({ Errand: noticed });
  expect((await look(ask)).calls).toBe(1);
});
