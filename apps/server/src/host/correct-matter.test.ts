import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { matterFinderOf, openStepsOf } from "../memory/matters/matter-steps";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as matters from "../memory/matters/matters";
import {
  chosenIconsOf,
  directionsOf,
  importantIdsOf,
  readMatterPins,
} from "../memory/matters/matters";
import { CORRECTIONS, readCorrections } from "../memory/memory-files";
import { correct } from "../test-data/connector/correct-at-connector";
import { seedMatters } from "../test-data/test-matters";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as todo from "./change-todo-item";
import { closedStepOf, correctByHisWord, endByHisWord } from "./correct-matter";

// 19 Nov 2026 (review C, B7 and R1): the phone decided which steps were open and sent only its obs_ ones, so a
// matter's to-do items stayed open while it said "Marked as done", and one of to-do items only was refused.

const step = (ref: string, kind: string, ending?: object) => ({
  at: "2026-11-10T10:00:00.000Z",
  day: "2026-11-10",
  kind,
  quote: "it",
  ref,
  text: "it",
  ...(ending ? { ending } : {}),
});
const matter = {
  id: "matter_aaaaaaaaaaaa",
  name: "Mend the boiler",
  open: true,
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
};
let book: ReturnType<typeof spyOn>;
let tick: ReturnType<typeof spyOn>;
beforeEach(() => {
  rmSync(CORRECTIONS, { force: true });
  book = spyOn(matters, "readMatterBook").mockResolvedValue([matter] as never);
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
      report: (s) => reported.push(s),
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
  ] as never);
  tick.mockImplementation(
    (keys: string[], _said: string, _kind: string, onTicked: never) => {
      for (const [i, k] of keys.entries()) {
        (onTicked as (a: number, b: number, c: string) => void)(
          i + 1,
          keys.length,
          k
        );
      }
      return Promise.resolve([]);
    }
  );
  const reported: Record<string, unknown>[] = [];
  await correct(
    {
      correction: { kind: "outdated", matter: "matter_aaaaaaaaaaaa" },
      kind: "memory",
    },
    undefined,
    {
      reader: { clientId: "test", kind: "app" as const },
      report: (s) => reported.push(s),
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

test("his goal by a matter's id is pinned to every step it holds; a step's id, another matter or an agent's token is refused", async () => {
  await correct({
    correction: {
      goal: "The boiler works.",
      kind: "matter-direction",
      matter: "matter_aaaaaaaaaaaa",
    },
    kind: "memory",
  });
  expect(readCorrections()).toMatchObject([
    { goal: "The boiler works.", steps: matter.steps.map((s) => s.ref) },
  ]);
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
  expect(readCorrections()).toHaveLength(1);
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
    openStepsOf(matter as never, "obs_000000000002"),
    "Done on its card."
  );
  expect(tick.mock.calls.map((c: unknown[]) => c[0])).toEqual([[]]);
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
    await endByHisWord(openStepsOf(matter as never, "obs_000000000003"), "x")
  ).toEqual([]);
});

// His Drop (21 Nov 2026): its to-do items removed from his list, never ticked; its observations outdated as dropped.
test("his Drop removes the step's to-do items and records the observations as dropped", async () => {
  await endByHisWord(
    openStepsOf(matter as never),
    "Drop on its card.",
    undefined,
    true
  );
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

// His important mark (20 Nov 2026): his word only, by a matter's id; the line written is the new state, for his toast.
test("his important mark by a matter's id is pinned to every step and answers with the new state; an agent, or no matter id, is refused", async () => {
  const mark = (important: boolean, id?: string) => ({
    correction: { important, kind: "matter-important", matter: id },
    kind: "memory" as const,
  });
  expect(await correct(mark(true, matter.id))).toMatchObject({
    done: [{ important: true, kind: "matter-important" }],
  });
  // Undo is the opposite word.
  expect(await correct(mark(false, matter.id))).toMatchObject({
    done: [{ important: false }],
  });
  expect(readCorrections()).toMatchObject([
    { important: true, steps: matter.steps.map((s) => s.ref) },
    { important: false, steps: matter.steps.map((s) => s.ref) },
  ]);
  await expect(
    correct(mark(true, matter.id), "agt_000000000001")
  ).rejects.toThrow("an agent's words are not his");
  // Pinned straight to steps, by an agent or by him: refused, never recorded.
  const bySteps = {
    correction: {
      important: true,
      kind: "matter-important",
      steps: ["obs_000000000001"],
    },
    kind: "memory" as const,
  };
  await expect(correct(bySteps, "agt_000000000001")).rejects.toThrow(
    "an agent's words are not his"
  );
  await expect(correct(bySteps)).rejects.toThrow("give a matter's id");
  expect(readCorrections()).toHaveLength(2);
});

// His icon (20 Nov 2026): his word only, by a matter's id; null gives it back to Life.
test("his icon by a matter's id is pinned to every step; null gives it back; an unknown key or an agent is refused before anything is written", async () => {
  const pick = (icon: string | null) => ({
    correction: { icon, kind: "matter-icon", matter: matter.id },
    kind: "memory" as const,
  });
  expect(await correct(pick("tools"))).toMatchObject({
    done: [{ icon: "tools", kind: "matter-icon" }],
  });
  expect(await correct(pick(null))).toMatchObject({ done: [{ icon: null }] });
  await expect(correct(pick("papers"))).rejects.toThrow();
  await expect(correct(pick("tools"), "agt_000000000001")).rejects.toThrow(
    "an agent's words are not his"
  );
  await expect(
    correct(
      {
        correction: {
          icon: "tools",
          kind: "matter-icon",
          steps: ["obs_000000000001"],
        },
        kind: "memory",
      },
      "agt_000000000001"
    )
  ).rejects.toThrow("an agent's words are not his");
  expect(readCorrections()).toMatchObject([
    { icon: "tools", steps: matter.steps.map((s) => s.ref) },
    { icon: null, steps: matter.steps.map((s) => s.ref) },
  ]);
  expect(readCorrections()).toHaveLength(2);
});

// #743's verdict: two matters read from one episode both show it as their step; a pin by steps alone went to the first.
test("a pin on the second of two matters holding the same step lands on it, and its reset too: icon, important mark and goal", async () => {
  const one = (id: string) => ({
    id,
    name: id,
    open: true,
    steps: [step("ep_000000000009", "episode")],
  });
  const list = [one("matter_aaaaaaaaaaaa"), one("matter_bbbbbbbbbbbb")];
  book.mockResolvedValue(list as never);
  const say = (said: object) =>
    correct({
      correction: { ...said, matter: "matter_bbbbbbbbbbbb" },
      kind: "memory",
    });
  const rows = () => {
    const find = matterFinderOf(list);
    const pins = readMatterPins();
    const icons = chosenIconsOf(find, pins.icons);
    const marked = importantIdsOf(find, pins.important);
    const goals = directionsOf(find, pins.directions);
    return list.map((v) => [
      icons.get(v.id) ?? null,
      marked.has(v.id),
      goals.get(v)?.goal?.text ?? null,
    ]);
  };
  await say({ icon: "paper", kind: "matter-icon" });
  await say({ important: true, kind: "matter-important" });
  await say({ goal: "The quote is signed.", kind: "matter-direction" });
  expect(rows()).toEqual([
    [null, false, null],
    ["paper", true, "The quote is signed."],
  ]);
  await say({ icon: null, kind: "matter-icon" });
  await say({ important: false, kind: "matter-important" });
  expect(rows()).toEqual([
    [null, false, null],
    [null, false, "The quote is signed."],
  ]);
});

// life#817: his next step may carry a context, a card's Markdown with live `life:` links.
test("his next step's context is kept with it; one without keeps it while the kind and wait stay, has none once they change (life#1005); a dead life: link is refused before anything is written", async () => {
  const next = (nextStep: object) =>
    correct({
      correction: { kind: "matter-direction", matter: matter.id, nextStep },
      kind: "memory",
    });
  const contextNow = () =>
    directionsOf(
      matterFinderOf([matter] as never),
      readMatterPins().directions
    ).get(matter as never)?.nextStep?.context;
  await next({
    context: "He said so [here](life:matter_aaaaaaaaaaaa).",
    kind: "do",
    text: "Call the plumber",
  });
  expect(contextNow()).toBe("He said so [here](life:matter_aaaaaaaaaaaa).");
  await next({ kind: "do", text: "Call the plumber today" });
  expect(contextNow()).toBe("He said so [here](life:matter_aaaaaaaaaaaa).");
  await next({ kind: "wait_owner", text: "Pay the plumber", waitsOn: "cash" });
  expect(contextNow()).toBeUndefined();
  await expect(
    next({
      context: "See [this](life:unit_0000000000ff).",
      kind: "do",
      text: "Call again",
    })
  ).rejects.toThrow("the link life:unit_0000000000ff opens nothing");
  // The cap is checked before any link is opened.
  await expect(
    next({
      context: `[this](life:unit_0000000000ff) ${"x".repeat(20_000)}`,
      kind: "do",
      text: "Call again",
    })
  ).rejects.toThrow("20000");
  expect(readCorrections()).toHaveLength(3);
});

// His yes of 22 Nov 2026: Reopen on a closed matter, by its id. Refused while open; else its ticked to-do items are
// unticked and one `matter-reopened` pins every step; one that would still read closed is refused, nothing written.
test("a closed matter reopened by its id: its ticked to-do items unticked, then one matter-reopened on all its steps", async () => {
  const reopen = { kind: "matter-reopened", matter: "matter_aaaaaaaaaaaa" };
  await expect(correct({ correction: reopen, kind: "memory" })).rejects.toThrow(
    "is open"
  );
  const closed = {
    ...matter,
    open: false,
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
  const reported: Record<string, unknown>[] = [];
  await correct(
    { correction: { ...reopen, note: "Not done yet." }, kind: "memory" },
    undefined,
    {
      reader: { clientId: "test", kind: "app" as const },
      report: (s) => reported.push(s),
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
      kind: "matter-reopened",
      matter: "matter_aaaaaaaaaaaa",
      note: "Not done yet.",
      steps: ["obs_000000000001", "entry_000000000001", "entry_000000000002"],
    },
  ]);
  // Nothing ticked to untick, and the book with the line still reads it closed: refused, nothing more written.
  book.mockResolvedValue([{ ...closed, steps: closed.steps.slice(0, 1) }]);
  await expect(correct({ correction: reopen, kind: "memory" })).rejects.toThrow(
    "nothing of matter_aaaaaaaaaaaa can reopen"
  );
  expect(readCorrections()).toHaveLength(1);
});

// Who moves next (plan step 6, 3 Dec 2026): his "I'm handling it" holds an open matter of the matter store, his
// hand-back frees it; the same word twice writes nothing more; a bad holder, an agent or a closed matter is refused.
test("his matter-holder word holds and hands back a matter Life works on; nothing is written twice; a bad holder, an agent or a closed matter is refused", async () => {
  const { findMatter } = await import("../memory/matters/matter-store");
  const { MATTER_LOG } = await import("../memory/memory-files");
  const { readFileSync } = await import("node:fs");
  rmSync(MATTER_LOG, { force: true });
  const at = "2026-11-18T10:00:00.000Z";
  seedMatters([
    {
      areas: [],
      at,
      deadline: null,
      delivery: "offer",
      evidence: "strong",
      feedback: null,
      goal: "The boiler works",
      id: matter.id,
      impact: "medium",
      materialChange: "none",
      matterKey: matter.id,
      nextLook: null,
      notifiedAt: null,
      notifiedDeadline: null,
      notifiedVersions: null,
      people: [],
      policyHash: "0123456789abcdef",
      projects: [],
      rev: 1,
      schemaVersion: 1,
      snoozedUntil: null,
      sources: [{ at, sourceRef: "msg:gmail|c002" }],
      state: "open",
      steps: [],
      title: "Boiler",
      unknowns: [],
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
    expect(findMatter(matter.id)?.ownerHoldsSince).toBeDefined();
    // Already his: nothing written, and the answer says so (his app's edit field hands back only what it took).
    expect(await correct(word("owner"))).toEqual({ done: [] });
    expect(lines()).toBe(seeded + 1);
    await correct(word("life"));
    expect(findMatter(matter.id)?.ownerHoldsSince).toBeUndefined();
    expect(lines()).toBe(seeded + 2);
    await expect(correct(word("someone"))).rejects.toThrow("`owner` or `life`");
    await expect(correct(word("owner"), "agt_000000000001")).rejects.toThrow(
      "an agent's words are not his"
    );
    book.mockResolvedValue([{ ...matter, open: false }] as never);
    await expect(correct(word("owner"))).rejects.toThrow("is closed");
    expect(lines()).toBe(seeded + 2);
  } finally {
    rmSync(MATTER_LOG, { force: true });
  }
});

test("his matter-feedback word marks a matter useful or not, or takes the mark back; nothing is written twice; a bad mark is refused", async () => {
  const { findMatter } = await import("../memory/matters/matter-store");
  const { MATTER_LOG } = await import("../memory/memory-files");
  rmSync(MATTER_LOG, { force: true });
  const at = "2026-11-18T10:00:00.000Z";
  seedMatters([
    {
      areas: [],
      at,
      deadline: null,
      delivery: "offer",
      evidence: "strong",
      feedback: null,
      goal: "The boiler works",
      id: matter.id,
      impact: "medium",
      materialChange: "none",
      matterKey: matter.id,
      nextLook: null,
      notifiedAt: null,
      notifiedDeadline: null,
      notifiedVersions: null,
      people: [],
      policyHash: "0123456789abcdef",
      projects: [],
      rev: 1,
      schemaVersion: 1,
      snoozedUntil: null,
      sources: [{ at, sourceRef: "msg:gmail|c002" }],
      state: "open",
      steps: [],
      title: "Boiler",
      unknowns: [],
    },
  ]);
  const word = (feedback: unknown) => ({
    correction: { feedback, kind: "matter-feedback", matter: matter.id },
    kind: "memory" as const,
  });
  try {
    expect(await correct(word("not_useful"))).toMatchObject({ done: [{}] });
    expect(findMatter(matter.id)?.feedback).toBe("not_useful");
    expect(await correct(word("not_useful"))).toEqual({ done: [] });
    await correct(word(null));
    expect(findMatter(matter.id)?.feedback).toBeNull();
    await expect(correct(word("great"))).rejects.toThrow("`useful`");
  } finally {
    rmSync(MATTER_LOG, { force: true });
  }
});

// His Later on a whole matter (4 Dec 2026): with a time, off his list until then; without, until something changes;
// its your move card hidden meanwhile. A past time, an agent or a closed matter is refused.
test("his matter-later word snoozes a matter to his time or defers it until something changes, hiding its move; a past or unreadable time, an agent or a closed matter is refused", async () => {
  const { findMatter } = await import("../memory/matters/matter-store");
  const { isMatterMoveHidden } = await import(
    "../memory/matters/matter-delivery"
  );
  const { MATTER_LOG } = await import("../memory/memory-files");
  rmSync(MATTER_LOG, { force: true });
  const at = "2026-11-18T10:00:00.000Z";
  seedMatters([
    {
      areas: [],
      at,
      deadline: null,
      delivery: "offer",
      evidence: "strong",
      feedback: null,
      goal: "The boiler works",
      id: matter.id,
      impact: "medium",
      materialChange: "none",
      matterKey: matter.id,
      nextLook: null,
      notifiedAt: null,
      notifiedDeadline: null,
      notifiedVersions: null,
      people: [],
      policyHash: "0123456789abcdef",
      projects: [],
      rev: 1,
      schemaVersion: 1,
      snoozedUntil: null,
      sources: [{ at, sourceRef: "msg:gmail|c002" }],
      state: "open",
      steps: [],
      title: "Boiler",
      unknowns: [],
    },
  ]);
  const later = (until?: string) => ({
    correction: { kind: "matter-later", matter: matter.id, until },
    kind: "memory" as const,
  });
  const now = () => findMatter(matter.id);
  const hidden = () => {
    const m = now();
    return m ? isMatterMoveHidden(m, new Date()) : false;
  };
  try {
    expect(hidden()).toBe(false);
    const until = new Date(Date.now() + 3_600_000).toISOString();
    await correct(later(until));
    expect(now()?.snoozedUntil).toBe(until);
    expect(hidden()).toBe(true);
    await correct(later());
    expect(now()?.deferredAt).toBeDefined();
    expect(now()?.snoozedUntil).toBeNull();
    expect(hidden()).toBe(true);
    await expect(correct(later("2020-01-01T00:00:00.000Z"))).rejects.toThrow(
      "a time to come"
    );
    await expect(correct(later("next week"))).rejects.toThrow("a time to come");
    await expect(correct(later(), "agt_000000000001")).rejects.toThrow(
      "an agent's words are not his"
    );
    book.mockResolvedValue([{ ...matter, open: false }] as never);
    await expect(correct(later())).rejects.toThrow("is closed");
  } finally {
    rmSync(MATTER_LOG, { force: true });
  }
});

// his-control-in-the-log (#2443, D2): his word on a matter through `correct_memory` is one event of the matter log
// (`appendMatterEvent`), its one store since E2b-2.
test("his-control-in-the-log: his take, hand-back, Later and Mark as done on a matter the log holds are owner events there; his take of what he holds writes nothing", async () => {
  const { findMatter } = await import("../memory/matters/matter-store");
  const { appendMatterEvent, readMatterLog } = await import(
    "../memory/matters/matter-events"
  );
  const { MATTER_LOG } = await import("../memory/memory-files");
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
    expect(findMatter(matter.id)?.ownerHoldsSince).toBeDefined();
    expect(
      await correct(word({ holder: "owner", kind: "matter-holder" }))
    ).toEqual({ done: [] });
    await correct(word({ holder: "life", kind: "matter-holder" }));
    expect(findMatter(matter.id)?.ownerHoldsSince).toBeUndefined();
    await correct(word({ kind: "matter-later" }));
    expect(findMatter(matter.id)?.deferredAt).toBeDefined();
    await correct(word({ kind: "outdated" }));
    expect(findMatter(matter.id)?.state).toBe("done");
    expect(events()).toEqual([
      { action: "take", by: "owner", kind: "control" },
      { action: "hand_back", by: "owner", kind: "control" },
      // His Later marks what he was shown, so a change since brings it back.
      { by: "code", kind: "notified" },
      { action: "defer", by: "owner", kind: "control" },
      { by: "owner", ending: "done", kind: "closed" },
    ]);
  } finally {
    clear();
  }
});

// Regression who-card-answered-in-words: each answer the main session's door names for a who-card, in his words, writes
// the line his tap writes (`answerDecision`).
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
