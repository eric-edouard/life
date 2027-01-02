import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { readCorrections } from "../../memory/corrections/corrections";
import type { MatterStepNow } from "../../memory/matters/matter-steps";
import { openStepsOf } from "../../memory/matters/matter-steps";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import type { MatterView } from "../../memory/matters/matters";
import * as matters from "../../memory/matters/matters";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { correct } from "../../test-data/connector/correct-at-connector";
import { seedMatterEvents } from "../../test-data/test-matters";
import * as todo from "../acts/change-todo-item";
import {
  closedStepOf,
  correctByHisWord,
  endByHisWord,
  recordHisCorrection,
} from "./correct-matter";

// 19 Nov 2026 (review C, B7 and R1): the phone decided which steps were open and sent only its obs_ ones, so a
// matter's to-do items stayed open while it said "Marked as done", and one of to-do items only was refused.

const step = (
  ref: string,
  kind: MatterStepNow["kind"],
  ending?: MatterStepNow["ending"]
): MatterStepNow => ({
  at: "2026-11-10T10:00:00.000Z",
  day: "2026-11-10",
  kind,
  quote: "it",
  ref,
  text: "it",
  ...(ending ? { ending } : {}),
});
const matter: MatterView = {
  areas: [],
  hasOwnOpenStep: false,
  id: "matter_aaaaaaaaaaaa",
  important: false,
  lifecycle: "open",
  name: "Mend the boiler",
  openSteps: [],
  owedTo: [],
  projects: [],
  status: "moving",
  steps: [
    step("ep_000000000001", "episode"),
    step("obs_000000000001", "promise"),
    step("obs_000000000002", "waiting_on_someone", {
      at: "2026-11-11T10:00:00.000Z",
      by: "link",
      quote: "The plumber came.",
    }),
    step("obs_000000000003", "to_do", {
      at: "2026-11-11T10:00:00.000Z",
      by: "record",
      why: "done",
    }),
    step("entry_000000000001", "todo_item"),
  ],
  waitingOn: [],
  with: [],
};
interface BookSpy {
  mockResolvedValue: (value: MatterView[]) => unknown;
  mockRestore: () => void;
}
interface TickSpy {
  mock: { calls: unknown[][] };
  mockImplementation: (
    fn: (
      keys: readonly string[],
      said: string,
      kind: "deleted" | "done" | "remove" | "restore" | "undone",
      onTicked?: (done: number, of: number, key: string) => void
    ) => Promise<Awaited<ReturnType<typeof todo.changeMatterTodoItems>>>
  ) => unknown;
  mockRestore: () => void;
}
let book: BookSpy;
let tick: TickSpy;
beforeEach(() => {
  rmSync(CORRECTIONS, { force: true });
  book = spyOn(matters, "readMatterBook").mockResolvedValue([matter]);
  tick = spyOn(todo, "changeMatterTodoItems").mockResolvedValue([]);
});
afterEach(() => {
  book.mockRestore();
  tick.mockRestore();
  rmSync(CORRECTIONS, { force: true });
});

test("a Drop names the removed step of its progress plan, a done matter the ticked one", () => {
  expect(closedStepOf(true)).toBe("todo_items_removed");
  expect(closedStepOf(false)).toBe("todo_items_ticked");
});

test("a matter marked done by its id closes every open step as Life reads it: observations outdated, to-do items ticked", async () => {
  await correct({
    correction: {
      kind: "outdated",
      matter: "matter_aaaaaaaaaaaa",
      note: "Marked done in the Life app.",
    },
    kind: "memory",
  });
  expect(tick).toHaveBeenCalledWith(
    ["entry_000000000001"],
    "Marked done in the Life app.",
    "done",
    expect.any(Function)
  );
  expect(readCorrections()).toMatchObject([
    {
      kind: "outdated",
      note: "Marked done in the Life app.",
      // The step a link ended becomes his word; the one already retired, and the episode, are left.
      observations: ["obs_000000000001", "obs_000000000002"],
    },
  ]);
});

test("a whole matter dropped by its id: its to-do items removed, not ticked, its observations outdated as dropped", async () => {
  const reported: Record<string, unknown>[] = [];
  await correct(
    {
      correction: {
        kind: "outdated",
        matter: "matter_aaaaaaaaaaaa",
        outcome: "dropped",
      },
      kind: "memory",
    },
    undefined,
    {
      reader: { clientId: "test", kind: "app" as const },
      report: (s) => {
        reported.push(s);
      },
    }
  );
  expect(tick).toHaveBeenCalledWith(
    ["entry_000000000001"],
    "Dropped (Life's words: he gave none).",
    "remove",
    expect.any(Function)
  );
  expect(reported[0]).toMatchObject({
    plan: ["todo_items_removed", "recorded"],
  });
  expect(readCorrections()).toMatchObject([
    {
      kind: "outdated",
      observations: ["obs_000000000001", "obs_000000000002"],
      outcome: "dropped",
    },
  ]);
  await expect(
    correct({
      correction: {
        kind: "outdated",
        matter: "matter_aaaaaaaaaaaa",
        outcome: "parked",
      },
      kind: "memory",
    })
  ).rejects.toThrow("`outcome` is `dropped`");
});

test("two to-do items ticked: a plan with a limit, one report per tick, then recorded", async () => {
  book.mockResolvedValue([
    {
      ...matter,
      steps: [...matter.steps, step("entry_000000000002", "todo_item")],
    },
  ]);
  tick.mockImplementation((keys, _said, _kind, onTicked) => {
    for (const [i, k] of keys.entries()) {
      onTicked?.(i + 1, keys.length, k);
    }
    return Promise.resolve([]);
  });
  const reported: Record<string, unknown>[] = [];
  await correct(
    {
      correction: { kind: "outdated", matter: "matter_aaaaaaaaaaaa" },
      kind: "memory",
    },
    undefined,
    {
      reader: { clientId: "test", kind: "app" as const },
      report: (s) => {
        reported.push(s);
      },
    }
  );
  expect(reported[0]).toEqual({
    limitSeconds: 125,
    plan: ["todo_items_ticked", "recorded"],
  });
  expect(reported.slice(1)).toEqual([
    {
      done: 1,
      key: "entry_000000000001",
      of: 2,
      step: "todo_items_ticked",
    },
    {
      done: 2,
      key: "entry_000000000002",
      of: 2,
      step: "todo_items_ticked",
    },
    { step: "recorded" },
  ]);
});

test("a step's id, another matter or an agent's token is refused on a whole-matter correction", async () => {
  await expect(
    correct(
      {
        correction: { kind: "outdated", matter: "matter_aaaaaaaaaaaa" },
        kind: "memory",
      },
      "agt_000000000001"
    )
  ).rejects.toThrow("an agent's words are not his");
  await expect(
    correct({
      correction: { kind: "outdated", matter: "matter_bbbbbbbbbbbb" },
      kind: "memory",
    })
  ).rejects.toThrow("no matter");
  // PR 600's verdict: a step's id marked the whole matter holding it done.
  await expect(
    correct({
      correction: { kind: "outdated", matter: "obs_000000000001" },
      kind: "memory",
    })
  ).rejects.toThrow("give a matter's id");
  expect(readCorrections()).toHaveLength(0);
  expect(tick).not.toHaveBeenCalled();
});

test("with no words of his, the to-do items' ask says the words are Life's, and the correction has no note", async () => {
  await correct({
    correction: { kind: "outdated", matter: "matter_aaaaaaaaaaaa" },
    kind: "memory",
  });
  expect(tick).toHaveBeenCalledWith(
    ["entry_000000000001"],
    "Marked done (Life's words: he gave none).",
    "done",
    expect.any(Function)
  );
  expect(readCorrections()[0]?.note).toBeUndefined();
});

test("his word on one step closes that step alone: a step a link ended still waits on it", async () => {
  const written = await endByHisWord(
    openStepsOf(matter, "obs_000000000002"),
    "Done on its card."
  );
  expect(tick.mock.calls.map((c) => c[0])).toEqual([[]]);
  expect(written).toHaveLength(1);
  expect(readCorrections()).toMatchObject([
    {
      kind: "outdated",
      note: "Done on its card.",
      observations: ["obs_000000000002"],
    },
  ]);
  // A step already retired is not open to his word: nothing to close, nothing written.
  expect(
    await endByHisWord(openStepsOf(matter, "obs_000000000003"), "x")
  ).toEqual([]);
});

// His Drop (21 Nov 2026): its to-do items removed from his list, never ticked; its observations outdated as dropped.
test("his Drop removes the step's to-do items and records the observations as dropped", async () => {
  await endByHisWord(openStepsOf(matter), "Drop on its card.", undefined, true);
  expect(tick).toHaveBeenCalledWith(
    ["entry_000000000001"],
    "Drop on its card.",
    "remove",
    undefined
  );
  expect(readCorrections()).toMatchObject([
    { kind: "outdated", outcome: "dropped" },
  ]);
});

// Regression case: matter-pin-kinds-refused (#2905): Life picks a matter's goal, importance, icon and projects itself,
// so correct_memory refuses all four override kinds and matter-feedback, with his token too.
test("matter-pin-kinds-refused: correct_memory refuses the retired override kinds and matter-feedback, with his token too", async () => {
  const retired = [
    { goal: "My goal", kind: "matter-direction" },
    { important: true, kind: "matter-important" },
    { icon: "tools", kind: "matter-icon" },
    { kind: "matter-project", project: "shop" },
    { feedback: "useful", kind: "matter-feedback" },
  ];
  await Promise.all(
    retired.flatMap((c) => [
      expect(
        correct({ correction: { ...c, matter: matter.id }, kind: "memory" })
      ).rejects.toThrow("Not done"),
      expect(
        correct({
          correction: { ...c, steps: ["obs_000000000001"] },
          kind: "memory",
        })
      ).rejects.toThrow("Not done"),
    ])
  );
  expect(readCorrections()).toHaveLength(0);
});

// His yes of 22 Nov 2026: Reopen on a closed matter, by its id. Refused while open; else its ticked to-do items are
// unticked and one `matter-reopened` pins every step; one that would still read closed is refused, nothing written.
test("a closed matter reopened by its id: unticks its items, writes events and an observation-only lift", async () => {
  const reopen = { kind: "matter-reopened", matter: "matter_aaaaaaaaaaaa" };
  await expect(correct({ correction: reopen, kind: "memory" })).rejects.toThrow(
    "is open"
  );
  const closed: MatterView = {
    ...matter,
    lifecycle: "closed",
    steps: [
      step("obs_000000000001", "promise", {
        at: "2026-11-11T10:00:00.000Z",
        by: "record",
        why: "done",
      }),
      step("entry_000000000001", "todo_item", {
        at: "2026-11-11T10:00:00.000Z",
        by: "todo_item",
      }),
      step("entry_000000000002", "todo_item", {
        at: "2026-11-11T10:00:00.000Z",
        by: "todo_item",
        dropped: true,
      }),
    ],
  };
  book.mockResolvedValue([closed]);
  appendMatterEvent({
    at: "2026-11-10T10:00:00Z",
    by: "owner",
    goal: "Mend the boiler",
    kind: "opened",
    matterId: matter.id,
    origin: "ask",
    people: [],
    primary: { at: "2026-11-10T10:00:00Z", ref: "msg:gmail|boiler" },
    projects: [],
  });
  appendMatterEvent({
    at: "2026-11-11T10:00:00Z",
    by: "owner",
    ending: "done",
    kind: "closed",
    matterId: matter.id,
    refs: [],
  });
  const reported: Record<string, unknown>[] = [];
  await correct(
    { correction: { ...reopen, note: "Not done yet." }, kind: "memory" },
    undefined,
    {
      reader: { clientId: "test", kind: "app" as const },
      report: (s) => {
        reported.push(s);
      },
    }
  );
  expect(tick).toHaveBeenCalledWith(
    ["entry_000000000001"],
    "Not done yet.",
    "undone",
    expect.any(Function)
  );
  expect(reported[0]).toMatchObject({
    plan: ["todo_items_reopened", "recorded"],
  });
  expect(readCorrections()).toMatchObject([
    {
      kind: "observations-restored",
      note: "Not done yet.",
      observations: ["obs_000000000001"],
    },
  ]);
  // Nothing ticked to untick, and the book with the line still reads it closed: refused, nothing more written.
  book.mockResolvedValue([{ ...closed, steps: closed.steps.slice(0, 1) }]);
  await expect(correct({ correction: reopen, kind: "memory" })).rejects.toThrow(
    "still reads closed"
  );
  expect(readCorrections()).toHaveLength(1);
});

// Who moves next (plan step 6, 3 Dec 2026): his "I'm handling it" holds an open matter of the matter store, his
// hand-back frees it; the same word twice writes nothing more; a bad holder, an agent or a closed matter is refused.
test("his matter-holder word holds and hands back a matter Life works on; nothing is written twice; a bad holder, an agent or a closed matter is refused", async () => {
  const { readMatterById } =
    await import("../../memory/matters/matter-index-reads");
  const { MATTER_LOG } = await import("../../memory/store/memory-paths");
  const { readFileSync } = await import("node:fs");
  rmSync(MATTER_LOG, { force: true });
  const at = "2026-11-18T10:00:00.000Z";
  seedMatterEvents([
    {
      at,
      goal: "The boiler works",
      id: matter.id,
      matterKey: matter.id,
      primary: { at, ref: "msg:gmail|c002" },
      title: "Boiler",
    },
  ]);
  const word = (holder: string) => ({
    correction: { holder, kind: "matter-holder", matter: matter.id },
    kind: "memory" as const,
  });
  const lines = () =>
    readFileSync(MATTER_LOG, "utf8").trimEnd().split("\n").length;
  const seeded = lines();
  try {
    expect(await correct(word("owner"))).toMatchObject({ done: [{}] });
    expect(readMatterById(matter.id)?.heldSince).toBeDefined();
    // Already his: nothing written, and the answer says so (his app's edit field hands back only what it took).
    expect(await correct(word("owner"))).toEqual({ done: [] });
    expect(lines()).toBe(seeded + 1);
    await correct(word("life"));
    expect(readMatterById(matter.id)?.heldSince).toBeUndefined();
    expect(lines()).toBe(seeded + 2);
    await expect(correct(word("someone"))).rejects.toThrow("`owner` or `life`");
    await expect(correct(word("owner"), "agt_000000000001")).rejects.toThrow(
      "an agent's words are not his"
    );
    book.mockResolvedValue([{ ...matter, lifecycle: "closed" }]);
    await expect(correct(word("owner"))).rejects.toThrow("is closed");
    expect(lines()).toBe(seeded + 2);
  } finally {
    rmSync(MATTER_LOG, { force: true });
  }
});

// His Later on a whole matter (4 Dec 2026): with a time, off his list until then; without, until something changes;
// its your move card hidden meanwhile. A past time, an agent or a closed matter is refused.
test("his matter-later word snoozes a matter to his time or defers it until something changes, hiding its move; a past or unreadable time, an agent or a closed matter is refused", async () => {
  const { readMatterById } =
    await import("../../memory/matters/matter-index-reads");
  const { matterGateOf, readMatterDeliveries } =
    await import("../../memory/matters/matter-delivery");
  const { MATTER_LOG } = await import("../../memory/store/memory-paths");
  rmSync(MATTER_LOG, { force: true });
  const at = "2026-11-18T10:00:00.000Z";
  seedMatterEvents([
    {
      at,
      goal: "The boiler works",
      id: matter.id,
      matterKey: matter.id,
      primary: { at, ref: "msg:gmail|c002" },
      title: "Boiler",
    },
  ]);
  const later = (until?: string) => ({
    correction: { kind: "matter-later", matter: matter.id, until },
    kind: "memory" as const,
  });
  const now = () => readMatterById(matter.id);
  const hidden = () => {
    const m = now();
    if (!m) {
      return false;
    }
    return (
      matterGateOf(
        { ...m, delivered: readMatterDeliveries()?.[m.id] },
        new Date()
      ) === "hidden"
    );
  };
  try {
    expect(hidden()).toBe(false);
    const until = new Date(Date.now() + 3_600_000).toISOString();
    await correct(later(until));
    expect(now()?.snoozedUntil).toBe(until);
    expect(hidden()).toBe(true);
    await correct(later());
    expect(now()?.deferredAt).toBeDefined();
    expect(now()?.snoozedUntil).toBeUndefined();
    expect(hidden()).toBe(true);
    await expect(correct(later("2020-01-01T00:00:00.000Z"))).rejects.toThrow(
      "a time to come"
    );
    await expect(correct(later("next week"))).rejects.toThrow("a time to come");
    await expect(correct(later(), "agt_000000000001")).rejects.toThrow(
      "an agent's words are not his"
    );
    book.mockResolvedValue([{ ...matter, lifecycle: "closed" }]);
    await expect(correct(later())).rejects.toThrow("is closed");
  } finally {
    rmSync(MATTER_LOG, { force: true });
  }
});

// his-control-in-the-log (#2443, D2): his word on a matter through `correct_memory` is one event of the matter log
// (`appendMatterEvent`), its one store since E2b-2.
test("his-control-in-the-log: his take, hand-back, Later and Mark matter done the log holds are owner events there; his take of what he holds writes nothing", async () => {
  const { readMatterById } =
    await import("../../memory/matters/matter-index-reads");
  const { readMatterLog } = await import("../../memory/matters/matter-events");
  const { MATTER_LOG } = await import("../../memory/store/memory-paths");
  const clear = () => rmSync(MATTER_LOG, { force: true });
  clear();
  const at = "2026-11-18T10:00:00.000Z";
  appendMatterEvent({
    at,
    by: "owner",
    goal: "The boiler works",
    kind: "opened",
    matterId: matter.id,
    origin: "ask",
    people: [],
    primary: { at, ref: "msg:gmail|c002" },
    projects: [],
  });
  const word = (correction: Record<string, unknown>) => ({
    correction: { ...correction, matter: matter.id },
    kind: "memory" as const,
  });
  const events = () =>
    readMatterLog(MATTER_LOG)
      .filter((e) => e.kind !== "opened")
      .map((e) => ({
        by: e.by,
        kind: e.kind,
        ...("action" in e && { action: e.action }),
        ...("ending" in e && { ending: e.ending }),
      }));
  try {
    expect(
      await correct(word({ holder: "owner", kind: "matter-holder" }))
    ).toMatchObject({ done: [{ control: "owner", lifecycle: "open" }] });
    expect(readMatterById(matter.id)?.heldSince).toBeDefined();
    expect(
      await correct(word({ holder: "owner", kind: "matter-holder" }))
    ).toEqual({ done: [] });
    await correct(word({ holder: "life", kind: "matter-holder" }));
    expect(readMatterById(matter.id)?.heldSince).toBeUndefined();
    await correct(word({ kind: "matter-later" }));
    expect(readMatterById(matter.id)?.deferredAt).toBeDefined();
    await correct(word({ kind: "outdated" }));
    expect(readMatterById(matter.id)?.closed?.ending).toBe("done");
    expect(events()).toEqual([
      { action: "take", by: "owner", kind: "control" },
      { action: "hand_back", by: "owner", kind: "control" },
      { action: "defer", by: "owner", kind: "control" },
      { by: "owner", ending: "done", kind: "closed" },
    ]);
  } finally {
    clear();
  }
});

// Regression who-card-answered-in-words: each answer the main session's door names for a who-card, in his words, writes
// the line his tap writes (`answerRequestForOwner`).
test("his words answering a who-card write his tap's line: same-person on a guess or a Contacts card, this-is on a name", async () => {
  await correctByHisWord(
    { from: "person:inf_kit", kind: "same-person", to: "person:kit" },
    "She is Kit."
  );
  await correctByHisWord(
    { from: "person:con_kit", kind: "same-person", to: "person:kit" },
    "That's Kit."
  );
  await correctByHisWord(
    { kind: "this-is", nameOrHandle: "kit", person: "person:kit" },
    "Kit is Kit Moreau."
  );
  expect(
    readCorrections().map(({ at: _at, schemaVersion: _v, ...c }) => c)
  ).toEqual([
    { from: "person:inf_kit", kind: "same-person", to: "person:kit" },
    { from: "person:con_kit", kind: "same-person", to: "person:kit" },
    { kind: "this-is", nameOrHandle: "kit", person: "person:kit" },
  ]);
});

test("partially-ended-open-reopen-noop: an open book view refuses Reopen even when the log is closed", async () => {
  appendMatterEvent({
    at: "2026-12-01T09:00:00Z",
    by: "owner",
    goal: "Fix the boiler",
    kind: "opened",
    matterId: matter.id,
    origin: "ask",
    people: [],
    primary: { at: "2026-12-01T09:00:00Z", ref: "msg:gmail|boiler" },
    projects: [],
  });
  appendMatterEvent({
    at: "2026-12-01T10:00:00Z",
    by: "owner",
    ending: "done",
    kind: "closed",
    matterId: matter.id,
    refs: [],
  });
  book.mockResolvedValue([
    {
      ...matter,
      lifecycle: "open",
      steps: [
        step("obs_000000000001", "promise"),
        step("obs_000000000004", "promise", {
          at: "2026-12-01T10:00:00Z",
          by: "record",
          why: "done",
        }),
      ],
    },
  ]);
  await expect(
    correct({
      correction: { kind: "matter-reopened", matter: matter.id },
      kind: "memory",
    })
  ).rejects.toThrow("is open");
  expect(tick).not.toHaveBeenCalled();
  expect(readCorrections()).toEqual([]);
});

test("correct_memory and recordHisCorrection refuse deleted, move-ended and observations-restored for both paired agents and owner while allowing normal corrections", async () => {
  const forbidden = [
    {
      kind: "deleted",
      refs: ["obs_000000000001"],
      said: "forget this",
      withSources: false,
    },
    {
      items: [],
      kind: "move-ended",
      matter: matter.id,
      ref: `move:${matter.id}/obs_000000000001`,
      steps: ["obs_000000000001"],
      title: "Mend the boiler",
    },
    {
      items: [],
      kind: "move-ended",
      ref: `move:${matter.id}/obs_000000000001`,
      steps: ["obs_000000000001"],
      title: "Mend the boiler",
    },
    {
      kind: "observations-restored",
      observations: ["obs_000000000001"],
    },
  ];
  for (const correction of forbidden) {
    await expect(
      correct({ correction, kind: "memory" }, "agt_000000000001")
    ).rejects.toThrow("Not done");
    await expect(correct({ correction, kind: "memory" })).rejects.toThrow(
      "Not done"
    );
    await expect(recordHisCorrection(correction)).rejects.toThrow("Not done");
  }
  expect(readCorrections()).toHaveLength(0);

  // Allowed correction kinds still succeed for both paired-agent and owner callers.
  await correct(
    {
      correction: { kind: "wrong", observations: ["obs_000000000001"] },
      kind: "memory",
    },
    "agt_000000000001"
  );
  await correct({
    correction: { kind: "outdated", observations: ["obs_000000000002"] },
    kind: "memory",
  });
  expect(readCorrections()).toMatchObject([
    { kind: "wrong", observations: ["obs_000000000001"] },
    { kind: "outdated", observations: ["obs_000000000002"] },
  ]);
});

test("closing a whole matter by the owner's words keeps those words on the closed event, and stores none when omitted (#4813)", async () => {
  const { readMatterLog } = await import("../../memory/matters/matter-events");
  const { MATTER_LOG } = await import("../../memory/store/memory-paths");
  const clear = () => rmSync(MATTER_LOG, { force: true });
  const seedOpen = () => {
    clear();
    const at = "2026-11-18T10:00:00.000Z";
    appendMatterEvent({
      at,
      by: "owner",
      goal: "The boiler works",
      kind: "opened",
      matterId: matter.id,
      origin: "ask",
      people: [],
      primary: { at, ref: `msg:gmail|${matter.id}` },
      projects: [],
    });
  };
  try {
    seedOpen();
    await correct({
      correction: {
        kind: "outdated",
        matter: matter.id,
        note: "Already paid this morning",
      },
      kind: "memory",
    });
    expect(
      readMatterLog(MATTER_LOG).filter((e) => e.kind === "closed")
    ).toMatchObject([
      {
        by: "owner",
        ending: "done",
        kind: "closed",
        matterId: matter.id,
        said: "Already paid this morning",
      },
    ]);
    seedOpen();
    await correct({
      correction: { kind: "outdated", matter: matter.id },
      kind: "memory",
    });
    const closedWithoutWords = readMatterLog(MATTER_LOG).filter(
      (e) => e.kind === "closed"
    );
    expect(closedWithoutWords).toMatchObject([
      {
        by: "owner",
        ending: "done",
        kind: "closed",
        matterId: matter.id,
      },
    ]);
    expect(closedWithoutWords[0]?.said).toBeUndefined();
  } finally {
    clear();
  }
});
