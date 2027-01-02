import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

import { setSettings, settings } from "../core/settings";
import type { HeldSummary } from "../memory/people/conversation-summaries";
import { readPeople } from "../memory/people/read-people";
import { CORRECTIONS } from "../memory/store/memory-paths";
import type { SourceEvent } from "../records/source";
import { periodWorld } from "../test-data/period-world";
import {
  historyPath,
  historyShownKeyOf,
  readHistory,
  readHistoryWork,
  withMonth,
} from "./histories";

// The histories through the changed-periods cursor (`memory/units/changed-periods.ts`): what moved is read again, and
// nothing else.

const msg = (
  at: string,
  fromMe: boolean,
  text: string,
  extra: Partial<SourceEvent> = {}
): SourceEvent => ({
  at,
  chat: "+1",
  fromMe,
  id: at,
  sender: fromMe ? "me" : "+1",
  source: "whatsapp",
  text,
  ...extra,
});
const span = { from: "2026-08", today: "2026-11-11" };
const madeBy = { engine: "claude" as const, model: "m", prompt: "p", run: "r" };

/** The sources hold `list` now; then the histories' work. */
const readAfter = (
  world: ReturnType<typeof periodWorld>,
  list: SourceEvent[],
  ...args: Parameters<typeof readHistoryWork>
) => {
  world.set(list);
  return readHistoryWork(...args);
};

test("h2-addons-unchanged-cursor: durable cursors cover every input kind losslessly and persist no raw writing", async () => {
  const world = periodWorld();
  const people = await readPeople();
  const anaRef = "person:test-ana";
  const histFile = historyPath(anaRef);
  const anaPeople = {
    ...people,
    nameOf: (ref: string) => (ref === anaRef ? "Test Ana" : people.nameOf(ref)),
    resolve: (s: string) => (s === "+1" ? anaRef : people.resolve(s)),
  };
  const baseEvents = [
    msg("2026-08-10T10:00:00.000Z", false, "august note"),
    msg("2026-09-10T10:00:00.000Z", false, "september note"),
  ];
  const writeBuilt = (months: { inputs: string; month: string }[]) => {
    mkdirSync(dirname(histFile), { recursive: true });
    writeFileSync(
      histFile,
      `${JSON.stringify({
        months: months.map((m) => ({
          built: "2026-11-10T00:00:00.000Z",
          inputs: m.inputs,
          madeBy,
          month: m.month,
          parts: [{ quotes: [], summary: "built summary" }],
        })),
        schemaVersion: 1,
        story: null,
      })}\n`
    );
  };
  const was = settings().personal;
  try {
    setSettings({ personal: { histories: { from: "2026-08" } } });
    rmSync(histFile, { force: true });
    rmSync(CORRECTIONS, { force: true });

    // Initial run: both 2026-08 and 2026-09 are pending.
    const first = await readAfter(
      world,
      baseEvents,
      anaPeople,
      { from: "2026-08", today: "2026-11-11" },
      () => Promise.resolve([]),
      world.deps
    );
    const firstMonths = first?.work.find((w) => w.ref === anaRef)?.months ?? [];
    expect(firstMonths.map((m) => m.month)).toEqual(["2026-08", "2026-09"]);

    // Persisted cursor file holds zero raw message words or summaries.
    const rawCursorText = readFileSync(world.deps.path, "latin1");
    expect(rawCursorText).not.toContain("august note");
    expect(rawCursorText).not.toContain("september note");

    // Mark both months built; second run with identical inputs skips them cleanly (0 pending).
    writeBuilt(firstMonths.map((m) => ({ inputs: m.inputs, month: m.month })));
    const second = await readAfter(
      world,
      baseEvents,
      anaPeople,
      { from: "2026-08", today: "2026-11-11" },
      () => Promise.resolve([]),
      world.deps
    );
    expect(second?.counts.months).toBe(0);

    // 1. Edited message with identical {count, maxAt, deletedCount}: lossless digest MUST catch it!
    const edited = [
      ...(baseEvents[0] ? [baseEvents[0]] : []),
      msg("2026-09-10T10:00:00.000Z", false, "september note EDITED"),
    ];
    const afterEdit = await readAfter(
      world,
      edited,
      anaPeople,
      { from: "2026-08", today: "2026-11-11" },
      () => Promise.resolve([]),
      world.deps
    );
    expect(
      afterEdit?.work.find((w) => w.ref === anaRef)?.months.map((m) => m.month)
    ).toEqual(["2026-09"]);

    // 2. Late arrival in an older closed month (2026-08)
    const late = [
      ...baseEvents,
      msg("2026-08-20T10:00:00.000Z", true, "late august msg"),
    ];
    const afterLate = await readAfter(
      world,
      late,
      anaPeople,
      { from: "2026-08", today: "2026-11-11" },
      () => Promise.resolve([]),
      world.deps
    );
    expect(
      afterLate?.work.find((w) => w.ref === anaRef)?.months.map((m) => m.month)
    ).toEqual(["2026-08"]);

    // 3. New conversation summary in 2026-08
    const summary: HeldSummary = {
      at: "2026-08-15T12:00:00.000Z",
      doubts: [],
      keys: [],
      quotes: [],
      ref: "turn@2026-08-15",
      speakers: [{ id: "+1", name: "Test Ana" }],
      subjects: [],
      summary: "Spoke in person.",
    };
    const afterSummary = await readAfter(
      world,
      baseEvents,
      anaPeople,
      { from: "2026-08", today: "2026-11-11" },
      () => Promise.resolve([summary]),
      world.deps
    );
    expect(
      afterSummary?.work
        .find((w) => w.ref === anaRef)
        ?.months.map((m) => m.month)
    ).toEqual(["2026-08"]);

    // 4. `from` widening exposes an earlier closed month (2026-07)
    const withJuly = [
      msg("2026-07-05T10:00:00.000Z", false, "july msg"),
      ...baseEvents,
    ];
    const afterWiden = await readAfter(
      world,
      withJuly,
      anaPeople,
      { from: "2026-07", today: "2026-11-11" },
      () => Promise.resolve([]),
      world.deps
    );
    expect(
      afterWiden?.work.find((w) => w.ref === anaRef)?.months.map((m) => m.month)
    ).toEqual(["2026-07"]);

    // 5. Month rollover (today moves into 2026-12 -> 2026-11 closes)
    const withNov = [
      ...baseEvents,
      msg("2026-11-05T10:00:00.000Z", false, "nov msg"),
    ];
    const afterRoll = await readAfter(
      world,
      withNov,
      anaPeople,
      { from: "2026-08", today: "2026-12-02" },
      () => Promise.resolve([]),
      world.deps
    );
    expect(
      afterRoll?.work.find((w) => w.ref === anaRef)?.months.map((m) => m.month)
    ).toEqual(["2026-11"]);

    // 6. `deleted` correction hiding a built month marks it pending again
    writeFileSync(
      CORRECTIONS,
      `${JSON.stringify({
        at: "2026-11-12T00:00:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["msg:whatsapp|del-1"],
        said: "hide august",
        schemaVersion: 1,
        shown: [historyShownKeyOf(anaRef, "2026-08")],
        withSources: false,
      })}\n`
    );
    const afterDelete = await readAfter(
      world,
      baseEvents,
      anaPeople,
      { from: "2026-08", today: "2026-11-11" },
      () => Promise.resolve([]),
      world.deps
    );
    expect(
      afterDelete?.work
        .find((w) => w.ref === anaRef)
        ?.months.map((m) => m.month)
    ).toEqual(["2026-08"]);

    // 7. Identity / resolved name change invalidates affected months
    const renamed = {
      ...anaPeople,
      nameOf: (ref: string) =>
        ref === anaRef ? "Ana Renamed" : people.nameOf(ref),
    };
    const afterRename = await readAfter(
      world,
      baseEvents,
      renamed,
      { from: "2026-08", today: "2026-11-11" },
      () => Promise.resolve([]),
      world.deps
    );
    expect(
      afterRename?.work
        .find((w) => w.ref === anaRef)
        ?.months.map((m) => m.month)
    ).toEqual(["2026-08", "2026-09"]);
  } finally {
    setSettings({ personal: was ?? null });
    rmSync(histFile, { force: true });
    rmSync(CORRECTIONS, { force: true });
  }
});

/** Two made-up people with a 1:1 chat each, paged by his directory. */
async function twoPeople() {
  const people = await readPeople();
  const refs: Record<string, string> = {
    "+1": "person:test-ana",
    "+2": "person:test-bo",
  };
  const person = (id: string, name: string) => ({
    aliases: [],
    handles: { email: [], phone: [], whatsapp: [] },
    id,
    name,
    projects: [],
  });
  return {
    ...people,
    nameOf: (ref: string) => ref.slice("person:".length),
    resolve: (s: string) => refs[s] ?? people.resolve(s),
    truth: {
      ...people.truth,
      people: [person("test-ana", "Test Ana"), person("test-bo", "Test Bo")],
    },
  };
}
const twoChats = [
  msg("2026-08-10T10:00:00.000Z", false, "ana in august"),
  msg("2026-09-10T10:00:00.000Z", false, "ana in september"),
  msg("2026-08-12T10:00:00.000Z", false, "bo in august", {
    chat: "+2",
    id: "bo-1",
    sender: "+2",
  }),
];

/** Writes each person's months as built from what `work` would show, as `histories` would after its calls. */
function writeBuiltFrom(work: Awaited<ReturnType<typeof readHistoryWork>>) {
  if (!work) {
    throw new Error("missing history work");
  }
  for (const w of work.work) {
    for (const m of w.months) {
      const path = historyPath(w.ref);
      mkdirSync(dirname(path), { recursive: true });
      const was = readHistory(w.ref);
      writeFileSync(
        path,
        `${JSON.stringify(
          withMonth(was, {
            built: "2026-11-10T00:00:00.000Z",
            inputs: m.inputs,
            madeBy,
            month: m.month,
            parts: [{ quotes: [], summary: "built summary" }],
          })
        )}\n`
      );
    }
  }
}

async function withHistoriesOn<T>(run: () => Promise<T>) {
  const was = settings().personal;
  setSettings({ personal: { histories: { from: "2026-08" } } });
  try {
    return await run();
  } finally {
    setSettings({ personal: was ?? null });
    for (const ref of ["person:test-ana", "person:test-bo"]) {
      rmSync(historyPath(ref), { force: true });
    }
  }
}

test("addons-unchanged-run-reads-nothing: a run after a stored one with nothing moved reads no source and no summary", async () => {
  await withHistoriesOn(async () => {
    const people = await twoPeople();
    const world = periodWorld(false, true);
    world.set(twoChats);
    let summaryReads = 0;
    const summaries = () => {
      summaryReads += 1;
      return Promise.resolve([]);
    };
    const first = await readHistoryWork(people, span, summaries, world.deps);
    writeBuiltFrom(first);
    first?.commit([], []);
    world.reads.length = 0;
    summaryReads = 0;
    const second = await readHistoryWork(people, span, summaries, world.deps);
    expect(world.reads).toEqual([]);
    expect(summaryReads).toBe(0);
    expect(second?.work.flatMap((w) => w.months)).toEqual([]);
  });
});

test("addons-one-chat-change-one-person: one new message in one chat reads its month again for that person alone", async () => {
  await withHistoriesOn(async () => {
    const people = await twoPeople();
    const world = periodWorld(false, true);
    world.set([...twoChats]);
    const first = await readHistoryWork(
      people,
      span,
      () => Promise.resolve([]),
      world.deps
    );
    writeBuiltFrom(first);
    first?.commit([], []);
    world.reads.length = 0;
    world.set([
      ...twoChats,
      msg("2026-08-20T10:00:00.000Z", true, "a late reply to bo", {
        chat: "+2",
        id: "bo-2",
        sender: "me",
      }),
    ]);
    const after = await readHistoryWork(
      people,
      span,
      () => Promise.resolve([]),
      world.deps
    );
    const months = after?.work.flatMap((w) =>
      w.months.map((m) => `${w.ref} ${m.month} ${m.calls.length}`)
    );
    expect(months).toEqual(["person:test-bo 2026-08 1"]);
    // Only August (and its edges) was read, never every year.
    expect(world.reads.every((r) => r.startsWith("2026-07-31"))).toBe(true);
  });
});

test("addons-off-dry-run-writes-nothing: an estimate while the add-on is off leaves the cursor store and histories as they were", async () => {
  const was = settings().personal;
  setSettings({ personal: {} });
  try {
    const people = await twoPeople();
    const world = periodWorld(false, true);
    world.set(twoChats);
    const estimate = await readHistoryWork(
      people,
      { ...span, estimate: true },
      () => Promise.resolve([]),
      world.deps
    );
    expect(estimate?.counts.months).toBe(3);
    expect(existsSync(world.deps.path)).toBe(false);
    expect(existsSync(historyPath("person:test-ana"))).toBe(false);
  } finally {
    setSettings({ personal: was ?? null });
  }
});

test("addons-cold-cursor-zero-calls: with the histories built and the cursor store deleted, a cold run calls for nothing", async () => {
  await withHistoriesOn(async () => {
    const people = await twoPeople();
    const world = periodWorld(false, true);
    world.set(twoChats);
    const first = await readHistoryWork(
      people,
      span,
      () => Promise.resolve([]),
      world.deps
    );
    writeBuiltFrom(first);
    const stored = readFileSync(historyPath("person:test-ana"), "utf8");
    rmSync(world.deps.path, { force: true });
    const cold = await readHistoryWork(
      people,
      span,
      () => Promise.resolve([]),
      world.deps
    );
    expect(cold?.work.flatMap((w) => w.months)).toEqual([]);
    expect(readFileSync(historyPath("person:test-ana"), "utf8")).toBe(stored);
  });
});

test("addons-on-catches-up-from-cursor: off for two nights while the chats grow, then on: the months a never-off twin would read", async () => {
  await withHistoriesOn(async () => {
    const people = await twoPeople();
    const world = periodWorld(false, true);
    world.set([...twoChats]);
    const first = await readHistoryWork(
      people,
      span,
      () => Promise.resolve([]),
      world.deps
    );
    writeBuiltFrom(first);
    first?.commit([], []);
    const grown = [
      ...twoChats,
      msg("2026-09-20T10:00:00.000Z", true, "ana, later", { id: "a-2" }),
      msg("2026-10-03T10:00:00.000Z", false, "bo in october", {
        chat: "+2",
        id: "bo-3",
        sender: "+2",
      }),
    ];
    setSettings({ personal: {} });
    world.set(grown);
    expect(
      await readHistoryWork(people, span, () => Promise.resolve([]), world.deps)
    ).toBeNull();
    setSettings({ personal: { histories: { from: "2026-08" } } });
    const back = await readHistoryWork(
      people,
      span,
      () => Promise.resolve([]),
      world.deps
    );
    const twin = periodWorld(false, true);
    twin.set(grown);
    const fresh = await readHistoryWork(
      people,
      span,
      () => Promise.resolve([]),
      twin.deps
    );
    const monthsOf = (w: typeof back) =>
      w?.work
        .flatMap((p) => p.months.map((m) => `${p.ref} ${m.month} ${m.inputs}`))
        .sort();
    expect(monthsOf(back)).toEqual(monthsOf(fresh));
    expect(monthsOf(back)).toHaveLength(2);
  });
});

test("histories prunes stored months whose chats no longer belong to the person (#4938)", async () => {
  await withHistoriesOn(async () => {
    const people = await twoPeople();
    const world = periodWorld(false, true);
    world.set([...twoChats]);
    const first = await readHistoryWork(
      people,
      span,
      () => Promise.resolve([]),
      world.deps
    );
    if (first) {
      writeBuiltFrom(first);
    }
    first?.commit([], []);

    // Reassign chat "+1" from Ana to Bo (e.g. account changed hands / corrected): Ana now has zero messages in 2026-08 and 2026-09.
    const reassigned = {
      ...people,
      resolve: (s: string) =>
        s === "+1" || s === "+2" ? "person:test-bo" : people.resolve(s),
    };
    rmSync(world.deps.path, { force: true });
    const after = await readHistoryWork(
      reassigned,
      span,
      () => Promise.resolve([]),
      world.deps
    );
    const anaWork = after?.work.find((w) => w.ref === "person:test-ana");
    expect(anaWork?.dropMonths).toEqual(["2026-08", "2026-09"]);
    expect(anaWork?.months).toEqual([]);
  });
});
