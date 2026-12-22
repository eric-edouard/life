import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { appendJsonl } from "../../core/jsonl";
import { Extracted } from "../../records/extracted";
import { LedgerEntry } from "../../records/ledger-entry";
import { Observation } from "../../records/observation";
import { Unit } from "../../records/unit";
import { action, madeBy, unit } from "../../test-data/record-fixtures";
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
import type { ObserverReaders } from "./matter-observer-readers";
import { unavailable } from "./matter-reread";
import type { OwnerStepAsk } from "./owner-step-look";
import { lookAtOwnerSteps, OWNER_STEP_SEEN } from "./owner-step-look";

// Each case reads and writes real stores several times: a busy Mac takes longer than the default 5 s.
setDefaultTimeout(60_000);

const NOW = new Date("2031-08-10T04:00:00Z");
const DAY = "2031-08-01";
const HASH = "0123456789abcdef";
const anytime = () => Promise.resolve(true);
const idOf = (n: number) => String(n).padStart(12, "0");
const PAID = "msg:whatsapp|paid-1";

/** Every raw line the made-up sources hold. */
const lines = new Map<string, string>();
const readers: ObserverReaders = {
  appointments: () => Promise.resolve(unavailable({ kind: "appointments" })),
  openSteps: () => Promise.resolve(new Map()),
  payments: (req) => Promise.resolve(unavailable(req)),
  projects: () => Promise.resolve([]),
  search: (req) =>
    Promise.resolve({
      fresh: {},
      payload: `${PAID}: ${lines.get(PAID)}`,
      request: req,
      status: "ok",
    }),
  source: ({ ref }) => {
    const text = lines.get(ref);
    return Promise.resolve(text === undefined ? undefined : { text });
  },
  unit: (req) => Promise.resolve(unavailable(req)),
};

/** A promise or to-do he said, in a chat of its own. */
function say(n: number, text: string, over: Partial<Observation> = {}) {
  const id = `unit_${idOf(n)}`;
  const ref = `msg:whatsapp|m${n}`;
  lines.set(ref, `Well then: ${text}.`);
  appendJsonl(join(UNITS, `${DAY}.jsonl`), Unit, [
    unit({
      date: DAY,
      end: `${DAY}T10:00:00.000Z`,
      hash: HASH,
      id,
      key: `chat-${n}`,
      source: "whatsapp",
      start: `${DAY}T09:00:00.000Z`,
    }),
  ]);
  appendJsonl(EXTRACTED, Extracted, [
    Extracted.parse({
      at: `${DAY}T09:10:00.000Z`,
      observations: 1,
      prompt: "p",
      run: "r1",
      schemaVersion: 1,
      unit: id,
      unitHash: HASH,
    }),
  ]);
  appendJsonl(join(OBSERVATIONS, `${DAY.slice(0, 7)}.jsonl`), Observation, [
    Observation.parse({
      area: null,
      at: `${DAY}T09:15:00.000Z`,
      confidence: 0.9,
      date: DAY,
      id: `obs_${idOf(n)}`,
      importance: 2,
      madeBy: { ...madeBy, unitHash: HASH },
      quote: text,
      schemaVersion: 1,
      source: { channel: "whatsapp", ref },
      speaker: OWNER,
      subjects: [OWNER],
      text,
      type: "promise",
      tz: "Europe/Berlin",
      unit: id,
      validFrom: DAY,
      validTo: null,
      when: null,
      ...over,
    }),
  ]);
  return `obs_${idOf(n)}`;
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
  steps: z.array(
    z.object({
      id: z.string(),
      notes: z.array(z.string()),
      ref: z.string().optional(),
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

  expect(first).toMatchObject({ calls: 1, failed: 0, left: 0, retried: 0 });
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
  ).toMatchObject({ retried: 0, verdicts: [{ matter: title }] });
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
  // A matter it can no longer name covers nothing: unusable, so still due.
  expect(await look(ask)).toMatchObject({ calls: 1, retried: 1 });
  expect(await lone()).toEqual([id]);
});

test("owner-step-look-done-needs-proof: done stands only on another raw line read in the run", async () => {
  say(1, "I'll pay Omar back");
  lines.set(PAID, "Got your transfer, thanks!");
  const at = `${DAY}T12:00:00.000Z`;
  const done = (ref: string, quote: string) => ({
    "I'll pay Omar back": { proof: { at, quote, ref }, verdict: "done" },
  });
  // Made up, then its own raising line: neither proves it.
  for (const bad of [
    done(PAID, "I received 500 EUR"),
    done("msg:whatsapp|m1", "I'll pay Omar back"),
  ]) {
    expect(await look(model(bad).ask)).toMatchObject({
      retried: 1,
      verdicts: [],
    });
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
    retried: 0,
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
    retried: 1,
  });
  // A number its source does not hold is refused, never written.
  const invented = model({
    "I'll file the tax return": follow("legal", "Pay 4821 EUR of tax"),
  });
  expect(await look(invented.ask)).toMatchObject({ retried: 1, verdicts: [] });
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
  ).toMatchObject({ retried: 1, verdicts: [] });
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

test("owner-step-look-unreadable: a step whose own line is gone is counted, never judged", async () => {
  say(1, "I'll file the tax return");
  lines.clear();
  expect(await look(model({}).ask)).toMatchObject({ calls: 0, unreadable: 1 });
});
