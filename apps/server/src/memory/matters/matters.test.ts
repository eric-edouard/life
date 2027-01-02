import { afterEach, describe, expect, it, test } from "bun:test";
import { rmSync } from "node:fs";

import { appendJsonl } from "../../core/jsonl";
import { Correction } from "../../records/correction";
import type { MatterNow } from "../../records/matter-event";
import type { Observation } from "../../records/observation";
import { action } from "../../test-data/record-fixtures";
import type { MatterSeed } from "../../test-data/test-matters";
import {
  gateMatterFixture,
  matterNowFixture,
} from "../../test-data/test-matters";
import { todoItemsOf } from "../../todo-list/todo-items-from-ledger";
import { readCorrections } from "../corrections/corrections";
import { OWNER } from "../identity/read-truth";
import { readPeople } from "../people/read-people";
import { threadPlanOf } from "../reads/matter-thread";
import { CORRECTIONS, MATTER_LOG } from "../store/memory-paths";
import { matterGateOf, sourceVersionsOfMatter } from "./matter-delivery";
import { readMatterById } from "./matter-index-reads";
import type { MatterRecords, MatterStepNow } from "./matter-steps";
import {
  isOpenAndNotDormant,
  matterEndOf,
  matterOfSteps,
} from "./matter-steps";
import { appendMatterEvent } from "./matter-writer";
import {
  liveMatterBook,
  matterBookOf,
  matterGatesOf,
  readThreadBook,
} from "./matters";

const baseRecords = (): MatterRecords => ({
  episodeOf: new Map(),
  isMailer: () => false,
  ledger: [],
  observations: [],
  refOf: (r) => r,
  retired: new Map(),
  todoItems: [],
});

const BASE_SOURCE = {
  at: "2026-12-01T09:00:00.000Z",
  channel: "whatsapp",
  quote: "Please pay the electricity bill by Friday",
  ref: "msg:whatsapp|m1",
};

const baseSeed = (over: Partial<MatterSeed> = {}): MatterSeed => ({
  areas: ["finance"],
  at: "2026-12-01T10:00:00.000Z",
  delivery: "offer",
  evidence: "strong",
  goal: "Pay the electricity invoice",
  id: "matter_111111111111",
  impact: "medium",
  matterKey: "invoice:electric",
  people: ["person:p-one"],
  primary: BASE_SOURCE,
  projects: ["home"],
  steps: [{ due: "2026-12-04", kind: "to_do", ref: "msg:whatsapp|m1" }],
  title: "Electricity bill",
  ...over,
});

const baseMatter = (over: Partial<MatterSeed> = {}): MatterNow =>
  matterNowFixture(baseSeed(over));

describe("matterBookOf", () => {
  test("projects synthetic event-key steps and preserves lifecycle/status (case book-open-is-lifecycle)", () => {
    const m = baseMatter();
    const book = matterBookOf([m], baseRecords(), "2026-12-02");
    expect(book).toHaveLength(1);
    const [v] = book;
    expect(v?.id).toBe("matter_111111111111");
    expect(v?.lifecycle).toBe("open");
    // @ts-expect-error MatterView has no `open` boolean — lifecycle is the single source of truth (book-open-is-lifecycle).
    expect(v?.open).toBeUndefined();
    expect(v?.status).toBe("moving");
    expect(v?.steps).toHaveLength(1);
    expect(v?.steps[0]?.ref).toBe("msg:whatsapp|m1");
    expect(v?.goal?.text).toBe("Pay the electricity invoice");
    expect(v?.with).toEqual(["person:p-one"]);
  });

  test("lost-item-step-stays-open: a step whose to-do item his list only lost still shows as open; ticked, it is done", () => {
    const key = "entry_00000000e001";
    const m = baseMatter({
      followedFor: "money",
      steps: [{ kind: "todo_item", ref: key }],
    });
    const viewAfter = (after: Record<string, unknown>) => {
      const lines = [
        action({ id: key, target: "reminder:e1" }),
        action({
          after,
          at: "2026-12-02T09:00:00.000Z",
          id: "entry_00000000e002",
          kind: "edit",
          target: "reminder:e1",
        }),
      ];
      return matterBookOf(
        [m],
        { ...baseRecords(), todoItems: [...todoItemsOf(lines).values()] },
        "2026-12-02"
      )[0];
    };
    const lost = viewAfter({ lost: true });
    expect(lost?.lifecycle).toBe("open");
    expect(lost?.openSteps.map((s) => s.ref)).toEqual([key]);
    expect(viewAfter({ completed: true })?.openSteps).toEqual([]);
  });

  // stale-6-replaced-fact-as-step (#2120): the observer named a September fact, since replaced, as a to-do due in
  // September; the book made it a step from the matter's newest source, so a card quoted December words with a
  // September deadline. A step with no record and no source of its own is never made up.
  test("stale-6-replaced-fact-as-step: a step with no record and no source of its own is left out", () => {
    const m = baseMatter({
      steps: [
        { due: "2026-12-04", kind: "to_do", ref: "msg:whatsapp|m1" },
        { due: "2026-09-16", kind: "to_do", ref: "obs_000000000916" },
      ],
    });
    const [v] = matterBookOf([m], baseRecords(), "2026-12-02");
    expect(v?.steps.map((s) => [s.ref, s.when])).toEqual([
      ["msg:whatsapp|m1", "2026-12-04"],
    ]);
  });

  // stale-7-replaced-reading-as-goal-copy: a matter cites an observation as a source and a step; the night read its unit
  // again (replaced, or gone with no successor), so it is no record now. The book made it a step from its own source,
  // with the goal as its words: one more open copy of the goal that no ending reached, his card asking it for weeks.
  test("stale-7-replaced-reading-as-goal-copy: an observation with no record now is no step, even with a source of its own", () => {
    const read = {
      at: "2026-11-02T09:00:00.000Z",
      channel: "whatsapp",
      quote: "Can you post the forms by Friday?",
    };
    const m = baseMatter({
      sources: [BASE_SOURCE, { ...read, ref: "obs_00000000aaaa" }],
      steps: [
        { due: "2026-12-04", kind: "to_do", ref: "msg:whatsapp|m1" },
        { due: "2026-11-06", kind: "to_do", ref: "obs_00000000aaaa" },
      ],
    });
    const [v] = matterBookOf([m], baseRecords(), "2026-12-02");
    expect(v?.steps.map((s) => s.ref)).toEqual(["msg:whatsapp|m1"]);

    // Its only source an observation read away: no step at all, never the goal made a to-do.
    const only = baseMatter({
      primary: { ...read, ref: "obs_00000000aaaa" },
      sources: [{ ...read, ref: "obs_00000000aaaa" }],
      steps: [{ due: "2026-11-06", kind: "to_do", ref: "obs_00000000aaaa" }],
    });
    const [w] = matterBookOf([only], baseRecords(), "2026-12-02");
    expect(w?.openSteps).toEqual([]);
  });

  // observer-sees-step-words: the observer ends a step by the ref his card shows; the card read only the matter's state,
  // so an ended step stayed his move while the matter stayed open.
  test("a step the observer ended is no open step on his card, the matter still open", () => {
    const fact = (id: string, text: string) => ({
      area: null,
      at: "2026-11-16T09:00:00.000Z",
      date: "2026-11-16",
      id,
      importance: 3,
      modality: "plan" as const,
      quote: text,
      speaker: "person:me",
      subjects: [],
      text,
      type: "to_do" as const,
      unit: "unit_000000000001",
      when: null,
    });
    const records = {
      ...baseRecords(),
      observations: [
        fact("obs_00000000cake", "Order a birthday cake"),
        fact("obs_000000000dress", "Pay back the dress"),
      ],
    };
    const m = baseMatter({
      steps: [
        { ending: "done", kind: "to_do", ref: "obs_00000000cake" },
        { kind: "to_do", ref: "obs_000000000dress" },
      ],
    });
    const [v] = matterBookOf([m], records, "2026-12-02");
    expect(v?.lifecycle).toBe("open");
    expect(v?.openSteps.map((s) => s.ref)).toEqual(["obs_000000000dress"]);
  });

  // card-contradicts-itself (#2258): a step the observer ended left his card's open steps, but its people's roles and
  // whether a step was his own still came from the book's view, which never saw the ending: the promise was gone while
  // its person stayed someone he owes.
  test("card-contradicts-itself: an ended step's person leaves its roles with it; his own open step goes too", () => {
    const step = (
      id: string,
      type: "promise" | "waiting_on_someone"
    ): MatterRecords["observations"][number] => ({
      area: null,
      at: "2026-11-16T09:00:00.000Z",
      date: "2026-11-16",
      id,
      importance: 3,
      modality: "plan",
      quote: id,
      speaker: "person:me",
      subjects: ["person:p-two"],
      text: id,
      type,
      unit: "unit_000000000001",
      when: null,
    });
    const records = {
      ...baseRecords(),
      observations: [
        step("obs_000000promise", "promise"),
        step("obs_000000waiting", "waiting_on_someone"),
      ],
    };
    const matter = (ending?: "done") =>
      baseMatter({
        people: [],
        sources: [],
        steps: [
          {
            ...(ending && { ending }),
            kind: "promise",
            ref: "obs_000000promise",
          },
          {
            ...(ending && { ending }),
            kind: "waiting_on_someone",
            ref: "obs_000000waiting",
          },
        ],
      });
    const [open] = matterBookOf([matter()], records, "2026-12-02");
    expect([open?.owedTo, open?.waitingOn]).toEqual([
      ["person:p-two"],
      ["person:p-two"],
    ]);
    expect(open?.hasOwnOpenStep).toBe(true);
    const [ended] = matterBookOf([matter("done")], records, "2026-12-02");
    expect(ended?.openSteps).toEqual([]);
    expect([ended?.owedTo, ended?.waitingOn]).toEqual([[], []]);
    expect(ended?.hasOwnOpenStep).toBe(false);
  });

  // Regression case: made-up-step-has-no-owner-speaker
  test("made-up-step-has-no-owner-speaker: a step Life made from a message is not his own; one made from his own record is (#2276)", () => {
    const fromMessage = {
      ...baseMatter(),
      people: ["unknown:stranger@example.test"],
    };
    const [stranger] = matterBookOf([fromMessage], baseRecords(), "2026-12-02");
    expect(stranger?.openSteps).toHaveLength(1);
    expect(stranger?.hasOwnOpenStep).toBe(false);
    const turn = "job_1:7@2026-12-01T09:00:00Z";
    const fromVoice = baseMatter({
      primary: { at: "2026-12-01T09:00:00.000Z", ref: turn },
      sources: [{ at: "2026-12-01T09:00:00.000Z", ref: turn }],
      steps: [{ due: "2026-12-04", kind: "to_do", ref: turn }],
    });
    const [spoken] = matterBookOf([fromVoice], baseRecords(), "2026-12-02");
    expect(spoken?.openSteps).toHaveLength(1);
    expect(spoken?.hasOwnOpenStep).toBe(false);
    const fromHisAsk = baseMatter({
      primary: { at: "2026-12-01T09:00:00.000Z", ref: "ask_000000000001" },
      sources: [{ at: "2026-12-01T09:00:00.000Z", ref: "ask_000000000001" }],
      steps: [{ due: "2026-12-04", kind: "to_do", ref: "ask_000000000001" }],
    });
    const [his] = matterBookOf([fromHisAsk], baseRecords(), "2026-12-02");
    expect(his?.hasOwnOpenStep).toBe(true);
  });

  test("maps done, dismissed, closing and every step ended cleanly (case matter-open-after-steps-ended)", () => {
    const done = baseMatter({
      closed: { at: "2026-12-02T08:00:00.000Z", ending: "done" },
      id: "matter_222222222222",
    });
    const prob = baseMatter({
      closingRefs: [{ at: "2026-12-02T09:00:00.000Z", ref: "msg:whatsapp|m2" }],
      id: "matter_333333333333",
    });
    // matter-open-after-steps-ended: ending the last actionable step fold-closes the matter in the log, so book and log agree.
    const stepsEndedDone = baseMatter({
      id: "matter_444444444444",
      steps: [{ ending: "done", kind: "to_do", ref: "msg:whatsapp|m1" }],
    });
    expect(stepsEndedDone.lifecycle).toBe("closed");
    const book = matterBookOf(
      [done, prob, stepsEndedDone],
      baseRecords(),
      "2026-12-02"
    );
    const byId = new Map(book.map((v) => [v.id, v]));
    expect(
      [
        byId.get("matter_444444444444"),
        byId.get("matter_222222222222"),
        byId.get("matter_333333333333"),
      ].map((v) => [v?.lifecycle, v?.status, v?.openSteps.length])
    ).toEqual([
      ["closed", "done", 0],
      ["closed", "done", 0],
      ["closing", "closing", 0],
    ]);
    expect(byId.get("matter_333333333333")?.endingRecords).toEqual([
      "msg:whatsapp|m2",
    ]);
  });

  test("life-dismissal-read-as-his-drop: only his dismissal reads as his Drop", () => {
    const closedAt = "2026-12-02T08:00:00.000Z";
    const his = baseMatter({
      closed: { at: closedAt, by: "owner", ending: "dropped" },
    });
    const life = baseMatter({
      closed: {
        at: closedAt,
        by: "model",
        ending: "dropped",
        refs: [{ at: closedAt, ref: "msg:whatsapp|m2" }],
      },
      id: "matter_555555555555",
    });
    const book = matterBookOf([his, life], baseRecords(), "2026-12-02");
    expect(book.map((v) => [v.id, v.steps[0]?.ending])).toEqual([
      [
        "matter_111111111111",
        { at: closedAt, by: "record", dropped: true, why: "Dismissed." },
      ],
      [
        "matter_555555555555",
        { at: closedAt, by: "record", why: "Dismissed." },
      ],
    ]);
  });

  // Regression case: important-from-impact (#2905): important follows Life's high impact (after his instructions),
  // closed matters are never important, and dormant matters are not running even when high-impact.
  test("important-from-impact: important follows open && high impact (with instructions), and dormant is not running", () => {
    const high = baseMatter({ impact: "high" });
    const med = baseMatter({ id: "matter_222222222222", impact: "medium" });
    const closed = baseMatter({
      closed: { ending: "done" },
      id: "matter_333333333333",
      impact: "high",
    });
    const book = matterBookOf([high, med, closed], baseRecords(), "2026-12-02");
    expect(book.find((v) => v.id === high.id)?.important).toBe(true);
    expect(book.find((v) => v.id === med.id)?.important).toBe(false);
    expect(book.find((v) => v.id === closed.id)?.important).toBe(false);
    // His low-impact / high-impact instructions override impact at read.
    const lowered = matterBookOf([high], baseRecords(), "2026-12-02", [
      {
        at: "2026-12-02T00:00:00Z",
        effect: { about: `matter:${high.id}`, kind: "low-impact" },
      },
    ]);
    expect(lowered[0]?.important).toBe(false);
    const raised = matterBookOf([med], baseRecords(), "2026-12-02", [
      {
        at: "2026-12-02T00:00:00Z",
        effect: { about: `matter:${med.id}`, kind: "high-impact" },
      },
    ]);
    expect(raised[0]?.important).toBe(true);
    // Dormant is never running, even when high-impact.
    const [dormant] = matterBookOf(
      [
        baseMatter({
          deadline: null,
          impact: "high",
          steps: [{ kind: "to_do", ref: "msg:whatsapp|m1" }],
        }),
      ],
      baseRecords(),
      "2027-02-01"
    );
    expect(dormant?.status).toBe("dormant");
    expect(dormant && isOpenAndNotDormant(dormant)).toBe(false);
  });

  test("synthetic msg: steps render in threadPlanOf instead of returning an empty thread", () => {
    const [v] = matterBookOf([baseMatter()], baseRecords(), "2026-12-02");
    const plan = threadPlanOf(
      v?.steps ?? [],
      () => undefined,
      () => undefined,
      []
    );
    expect(plan).toHaveLength(1);
    expect(plan[0]?.kind).toBe("cited");
  });
});

describe("matterGatesOf", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");

  test("quiet: private, uncertain, low impact; hidden: an active snooze; none: offered strong medium", () => {
    const visible = gateMatterFixture(
      baseSeed({
        delivered: {
          at: "2026-12-02T10:00:00.000Z",
          deadline: null,
          versions: "0000000000000000",
        },
        id: "matter_111111111111",
      })
    );
    const priv = gateMatterFixture(
      baseSeed({ delivery: "private", id: "matter_222222222222" })
    );
    const uncertain = gateMatterFixture(
      baseSeed({ evidence: "uncertain", id: "matter_333333333333" })
    );
    const low = gateMatterFixture(
      baseSeed({ id: "matter_444444444444", impact: "low" })
    );
    const snoozed = gateMatterFixture(
      baseSeed({
        id: "matter_555555555555",
        snoozedUntil: "2026-12-03T09:00:00.000Z",
      })
    );

    expect(matterGateOf(visible, now)).toBeUndefined();
    const gateOf = matterGatesOf([visible, priv, uncertain, low, snoozed], now);
    expect(
      [1, 2, 3, 4, 5, 9].map((n) => gateOf(`matter_${String(n).repeat(12)}`))
    ).toEqual([undefined, "quiet", "quiet", "quiet", "hidden", undefined]);
  });

  test("his Later with no time hides the move until something material changes", () => {
    const initial = baseMatter();
    const mark = {
      at: "2026-12-02T09:00:00.000Z",
      deadline: null,
      versions: sourceVersionsOfMatter(initial),
    };
    const deferred = gateMatterFixture(
      baseSeed({
        deferredAt: "2026-12-02T09:00:00.000Z",
        delivered: mark,
        materialChange: "condition_changed",
      })
    );
    expect(matterGateOf(deferred, now)).toBe("hidden");
    const changed = {
      ...deferred,
      sources: [
        BASE_SOURCE,
        {
          at: "2026-12-02T11:00:00.000Z",
          channel: "whatsapp",
          quote: "The bill went up, pay by tomorrow",
          ref: "msg:whatsapp|m2",
        },
      ],
    };
    expect(matterGateOf(changed, now)).toBeUndefined();
    expect(matterGateOf({ ...changed, materialChange: "none" }, now)).toBe(
      "hidden"
    );
  });
});

// Regression case closed-matters-invalid-date: a closed matter whose every step is no record now (its facts read
// again) kept no instant, and `read_matters` closed failed whole with "Invalid Date". It ends when it closed.
test("closed-matters-invalid-date: a closed matter with no step left ends when it closed", () => {
  const m = baseMatter({
    closed: { at: "2026-12-03T08:00:00.000Z", ending: "done" },
    primary: { at: "2026-12-01T09:00:00.000Z", ref: "obs_00000000bbbb" },
    sources: [{ at: "2026-12-01T09:00:00.000Z", ref: "obs_00000000bbbb" }],
    steps: [{ kind: "to_do", ref: "obs_00000000bbbb" }],
  });
  const [v] = matterBookOf([m], baseRecords(), "2026-12-05");
  expect(v?.steps).toEqual([]);
  expect(v && matterEndOf(v)).toEqual({
    at: "2026-12-03T08:00:00.000Z",
    outcome: "done",
  });
});

afterEach(() => {
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});

// Regression case: owner-pin-lines-ignored (#2905)
test("owner-pin-lines-ignored: retired direction and importance corrections parse without changing the matter or book", () => {
  const id = "matter_aaaaaaaaaaaa";
  const obs: Observation = {
    area: null,
    at: "2026-10-12T10:00:00.000Z",
    confidence: 0.9,
    date: "2026-10-12",
    id: "obs_000000000005",
    importance: 3,
    madeBy: {
      engine: "claude",
      model: "m",
      prompt: "p",
      run: "r",
      unitHash: "0000000000000005",
    },
    quote: "I'll call the shop",
    schemaVersion: 1,
    source: { channel: "whatsapp", ref: "chat-1/m1" },
    speaker: OWNER,
    subjects: [OWNER, "person:gran"],
    text: "Call the shop",
    type: "promise",
    tz: "UTC",
    unit: "unit_000000000005",
    validFrom: null,
    validTo: null,
    when: null,
  };
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: "2026-10-13T09:00:00.000Z",
      goal: "Owner pinned goal",
      kind: "matter-direction",
      matter: id,
      schemaVersion: 1,
      steps: [obs.id],
    },
    {
      at: "2026-10-14T09:00:00.000Z",
      important: true,
      kind: "matter-important",
      matter: id,
      schemaVersion: 1,
      steps: [obs.id],
    },
  ]);
  expect(readCorrections()).toHaveLength(2);
  appendMatterEvent({
    at: "2026-10-12T10:00:00.000Z",
    by: "owner",
    goal: "Life's goal",
    impact: "medium",
    kind: "opened",
    matterId: id,
    origin: "inferred",
    people: ["person:gran"],
    primary: { at: "2026-10-12T10:00:00.000Z", ref: "msg:whatsapp|m1" },
    projects: [],
    title: "Watch repair",
  });
  const now = readMatterById(id);
  expect(now?.goal).toBe("Life's goal");
  const book = liveMatterBook(
    { ...baseRecords(), observations: [obs] },
    "2026-10-20"
  );
  const view = book.find((v) => v.id === id);
  expect(view?.goal).toEqual({
    at: "2026-10-12T10:00:00.000Z",
    by: "life",
    text: "Life's goal",
  });
  expect(view?.important).toBe(false);
});

const step = (
  ref: string,
  at: string,
  over: Partial<MatterStepNow> = {}
): MatterStepNow => ({
  at,
  day: at.slice(0, 10),
  kind: "to_do",
  quote: "",
  ref,
  text: "",
  ...over,
});

test("a closed matter ends when its last step ended, or with its last step when done by quiet; open ones have no end", () => {
  const done = step("a", "2026-10-01T10:00:00.000Z", {
    ending: { at: "2026-10-03T10:00:00.000Z", by: "todo_item" },
  });
  const later = step("b", "2026-10-04T10:00:00.000Z", { kind: "episode" });
  const closed = {
    lifecycle: "closed" as const,
    openSteps: [],
    status: "done" as const,
  };
  expect(matterEndOf({ ...closed, steps: [done, later] })).toEqual({
    at: "2026-10-03T10:00:00.000Z",
    outcome: "done",
  });
  expect(matterEndOf({ ...closed, steps: [later] })).toEqual({
    at: "2026-10-04T10:00:00.000Z",
    outcome: "done",
  });
  expect(
    matterEndOf({
      ...closed,
      lifecycle: "open",
      status: "moving",
      steps: [later],
    })
  ).toBeUndefined();
  // Read over by Life with a step still open: it ends at its last step.
  const open = step("c", "2026-10-02T10:00:00.000Z");
  expect(
    matterEndOf({
      ...closed,
      lifecycle: "closing",
      openSteps: [open],
      status: "closing",
      steps: [done, open, later],
    })
  ).toEqual({ at: "2026-10-04T10:00:00.000Z", outcome: "closing" });
});

// Regression case closed-matters-invalid-date: a closed matter with no step left and no close instant has no `at`, never "",
// which the closed list's sort read as a date and threw on.
test("closed-matters-invalid-date: a closed matter with nothing to date it has no end instant", () => {
  const end = matterEndOf({
    lifecycle: "closed",
    openSteps: [],
    status: "done",
    steps: [],
  });
  expect(end).toEqual({ outcome: "done" });
  expect(() => new Date(end?.at ?? 0).toISOString()).not.toThrow();
});

describe("matters-bounded-passes", () => {
  const seedThreads = (): string[] => {
    const { at } = BASE_SOURCE;
    const shared = "entry_111111111111";
    const ids = [
      "matter_aaaaaaaaaaaa",
      "matter_bbbbbbbbbbbb",
      "matter_cccccccccccc",
    ];
    for (const [i, matterId] of ids.entries()) {
      const primary = { at, ref: i === 2 ? "entry_222222222222" : shared };
      appendMatterEvent({
        at,
        by: "owner",
        goal: "Follow up",
        kind: "opened",
        matterId,
        origin: "ask",
        people: [],
        primary,
        projects: [],
      });
      if (i === 0) {
        appendMatterEvent({
          at,
          by: "owner",
          kind: "revised",
          matterId,
          refs: [BASE_SOURCE],
          title: "Two sources",
        });
      }
    }
    return ids;
  };
  it("thread lookup projects just the holders and prefers the one with fewer steps", async () => {
    const ids = seedThreads();
    const shared = "entry_111111111111";
    const people = await readPeople();
    const read = (id: string): ReturnType<typeof readThreadBook> =>
      readThreadBook(id, people, "2026-12-02");
    const held = await read(shared);
    expect(held?.book.map((m) => m.id)).toStrictEqual(ids.slice(0, 2));
    expect(matterOfSteps(held?.book ?? [], [shared])?.id).toBe(ids[1]);
    expect(
      (await read("matter_cccccccccccc"))?.book.map((m) => m.id)
    ).toStrictEqual(ids.slice(2));
    expect(await read("matter_dddddddddddd")).toBeUndefined();
  });
});
