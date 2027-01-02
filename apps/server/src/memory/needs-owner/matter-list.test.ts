import { describe, expect, it, onTestFinished, spyOn, test } from "bun:test";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import { clock, DAY, HOUR } from "../../core/clock";
import { INFERRED_PREFIX } from "../../records/inferred-person";
import {
  gateMatterFixture,
  matterNowFixture,
} from "../../test-data/test-matters";
import * as corrections from "../corrections/corrections";
import { NO_DELETIONS } from "../corrections/deletions";
import * as icons from "../ledger/icon-picks";
import * as payments from "../lookups/payment-evidence";
import * as folds from "../matters/matter-folds";
import type { MatterView } from "../matters/matters";
import { nextStepNow } from "../matters/matters";
import { recordDelivered } from "../owner-requests/record-delivered";
import { projectOf } from "../pages/situation-parts";
import { knownTestOf } from "../refs/ref-kinds";
import { CORRECTIONS, OWNER_REQUESTS } from "../store/memory-paths";
import type {
  AutomaticAssignmentCandidate,
  AutomaticAssignmentFacts,
} from "./matter-list";
import {
  automaticAssignmentBlockOf,
  isInScope,
  isOneOfHis,
  isParkedMatterOf,
  namedIdOf,
  needsYouOf,
  oneMatter,
  openAgentQuestions,
  openMatters,
  readMatterProjectIds,
  waitingIdsOf,
} from "./matter-list";
import { submitOwnerRequest } from "./submit-owner-request";

/** A made-up party, named by its id. */
const party = (ref: string) => ({
  kind: "person" as const,
  name: ref.replace("person:", ""),
  ref,
});

test("read_matters lists the open matters, of one project when asked; read_matter opens one with its steps", async () => {
  const who = await import("../people/read-people");
  const matters = await import("../matters/matters");
  const items = await import("../lookups/read-open-items");
  const rank = spyOn(items, "rankContextOf").mockReturnValue({
    goals: [],
    levels: new Map(),
  });
  const step = (
    kind: MatterView["steps"][number]["kind"],
    text: string,
    day: string,
    ref: string
  ) => ({
    at: `${day}T10:00:00.000Z`,
    day,
    kind,
    quote: `"${text}" said Gran`,
    ref,
    text,
  });
  const view = (over: Partial<MatterView>): MatterView => ({
    areas: [],
    hasOwnOpenStep: false,
    id: "matter_000000000000",
    important: false,
    lifecycle: "open",
    name: "Matter",
    openSteps: [],
    owedTo: [],
    projects: [],
    status: "moving",
    steps: [],
    waitingOn: [],
    with: [],
    ...over,
  });
  const steps = [
    step("episode", "Gran's watch", "2026-10-02", "ep_000000000001"),
    {
      ...step("promise", "Call the shop", "2026-10-12", "obs_000000000005"),
      with: "person:partner",
    },
  ];
  const errand = view({
    goal: {
      at: "2026-10-13T02:00:00.000Z",
      by: "life",
      text: "Gran has her watch back",
    },
    id: "matter_aaaaaaaaaaaa",
    name: "Mend Gran's watch",
    newestOpenStep: steps[1],
    nextStep: {
      at: "2026-10-13T09:00:00.000Z",
      by: "life",
      kind: "wait_event",
      text: "The shop's quote",
      waitsOn: "the shop",
    },
    owedTo: ["person:gran"],
    projects: ["shop-fit-out"],
    status: "moving",
    steps,
    with: ["person:partner"],
  });
  const other = view({
    id: "matter_bbbbbbbbbbbb",
    name: "Renew the lease",
    newestOpenStep: step(
      "waiting_on_someone",
      "Landlord's reply",
      "2026-10-01",
      "obs_000000000009"
    ),
    status: "waiting_on_someone",
    steps: [],
    waitingOn: ["person:shop"],
  });
  const basePeople = await who.readPeople();
  const people = spyOn(who, "readPeople").mockResolvedValue({
    ...basePeople,
    isGuess: () => false,
    isKnownToHim: () => true,
    nameOf: (r: string) => r.replace("person:", ""),
    partyOf: (r: string) => party(r),
    truth: {
      areas: [],
      chats: [],
      me: { goals: "1. Open the shop by May (`shop-fit-out`).", text: "" },
      organizations: [],
      people: [],
      projects: [
        {
          area: "work",
          chats: [],
          deadlines: [],
          id: "shop-fit-out",
          name: "Shop fit-out",
          notes: "",
          people: [],
          repos: [],
          schemaVersion: 1,
          status: "active",
        },
      ],
    },
  });
  const book = spyOn(matters, "readMatterBook").mockResolvedValue([
    other,
    errand,
    {
      ...view({ id: "matter_cccccccccccc", name: "Old", steps: [] }),
      lifecycle: "closed",
      status: "done",
    },
  ]);
  try {
    const all = (await openMatters({})).matters;
    // Ranked, not newest first: a promise owed comes before a wait, though the wait is older; a done one is not running.
    expect(all.map((m) => m.id)).toStrictEqual([
      "matter_aaaaaaaaaaaa",
      "matter_bbbbbbbbbbbb",
    ]);
    const row = {
      goal: { by: "life", text: "Gran has her watch back" },
      id: "matter_aaaaaaaaaaaa",
      // Never the open promise: its words are still to come true (open-step-told-as-done, 23 Dec 2026).
      lastStep: { day: "2026-10-02", text: "Gran's watch" },
      lastStepAt: "2026-10-12T10:00:00.000Z",
      name: "Mend Gran's watch",
      newestOpenStep: { day: "2026-10-12", text: "Call the shop" },
      nextStep: {
        by: "life",
        kind: "wait_event",
        text: "The shop's quote",
        waitsOn: "the shop",
      },
      openedAt: "2026-10-02T10:00:00.000Z",
      people: {
        owedTo: [party("person:gran")],
        with: [party("person:partner")],
      },
      project: { id: "shop-fit-out", name: "Shop fit-out", status: "active" },
      projects: ["Shop fit-out"],
      status: "moving",
    };
    // Empty fields are left out of the JSON a model reads.
    expect(JSON.parse(JSON.stringify(all[0]))).toStrictEqual({
      control: "life",
      ...row,
    });
    expect(all[1]?.people?.waitingOn).toStrictEqual([party("person:shop")]);
    const page = await openMatters({ project: "Shop fit-out" });
    expect(page.matters.map((m) => m.id)).toStrictEqual([
      "matter_aaaaaaaaaaaa",
    ]);
    // Its page's head: the first of his goals naming it, in his words; underway, no parked count.
    expect(JSON.parse(JSON.stringify(page.project))).toStrictEqual({
      goal: "Open the shop by May.",
      id: "shop-fit-out",
      name: "Shop fit-out",
      situation: [],
      status: "active",
    });
    expect((await openMatters({})).project).toBeUndefined();
    await expect(openMatters({ project: "Nowhere" })).rejects.toThrow(
      "No project goes by that name."
    );
    const one = await oneMatter(["matter_aaaaaaaaaaaa"]);
    // A step's company as a party, as the row's people.
    expect(JSON.parse(JSON.stringify(one))).toStrictEqual({
      ...row,
      agents: [],
      communicationStyles: [
        "With gran (styleDigest: none):",
        "With partner (styleDigest: none):",
      ],
      situation: [],
      steps: [steps[0], { ...steps[1], with: party("person:partner") }],
    });
    // A step's id opens the matter holding it; anchors find it by the first that still names a step.
    expect(await oneMatter(["obs_000000000005"])).toStrictEqual(one);
    expect(await oneMatter(["obs_gone", "obs_000000000005"])).toStrictEqual(
      one
    );
    expect(await oneMatter(["matter_zzzzzzzzzzzz"])).toBeUndefined();
    // The packet reads the matter's projects by id (the row names them).
    expect(await readMatterProjectIds(["obs_000000000005"])).toStrictEqual([
      "shop-fit-out",
    ]);
    expect(await readMatterProjectIds(["matter_zzzzzzzzzzzz"])).toStrictEqual(
      []
    );
    // Host's agents on it, given the matter's id.
    expect(
      (
        await oneMatter(["obs_000000000005"], {
          agentsOf: (id) =>
            id === "matter_aaaaaaaaaaaa" ? [{ id: "agt_000000000001" }] : [],
        })
      )?.agents
    ).toStrictEqual([{ id: "agt_000000000001" }]);
    const [first] = (await openMatters({}, (id) => `agt_on_${id}`)).matters;
    expect(first?.agent).toBe(`agt_on_${first?.id}`);
    // His hold on each row, as `read_matter` gives it (long-poll-wait: his T3 trial reads holds from the list alone).
    const holds = spyOn(folds, "readOpenMatterHolders").mockReturnValue(
      new Map([
        ["matter_aaaaaaaaaaaa", "2026-12-03T12:00:00Z"],
        ["matter_bbbbbbbbbbbb", null],
      ])
    );
    expect(
      (await openMatters({})).matters.map((m) => [m.control, m.heldSince])
    ).toStrictEqual([
      ["owner", "2026-12-03T12:00:00Z"],
      ["life", undefined],
    ]);
    holds.mockRestore();
    // Icons, on a project's read too: Life's stored pick shows for each matter.
    book.mockResolvedValue([errand, { ...other, projects: ["shop-fit-out"] }]);
    const iconPickOf = (
      inputs: string,
      icon: "gift" | "home"
    ): ReturnType<typeof icons.readIconPicks> extends ReadonlyMap<
      string,
      infer V
    >
      ? V
      : never => ({
      at: "2026-10-13T02:00:00.000Z",
      icon,
      inputs,
      madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
      schemaVersion: 1,
    });
    const errandInputs = icons.iconInputsOf(icons.matterItemOf(errand));
    const otherInputs = icons.iconInputsOf(icons.matterItemOf(other));
    const picks = spyOn(icons, "readIconPicks").mockReturnValue(
      new Map([
        [errandInputs, iconPickOf(errandInputs, "gift")],
        [otherInputs, iconPickOf(otherInputs, "home")],
      ])
    );
    const giftIcon = { by: "life", key: "gift" } as const;
    expect(
      (await openMatters({ project: "shop-fit-out" })).matters.map(
        (m) => m.icon
      )
    ).toStrictEqual([giftIcon, { by: "life", key: "home" }]);
    expect(picks).toHaveBeenCalledTimes(1);
    expect((await oneMatter(["matter_aaaaaaaaaaaa"]))?.icon).toStrictEqual(
      giftIcon
    );
    expect(picks).toHaveBeenCalledTimes(2);
    picks.mockRestore();
  } finally {
    people.mockRestore();
    book.mockRestore();
    rank.mockRestore();
  }
});

// A matter of his (his word of 20 Nov 2026): someone he knows, or a step he said himself.
const gone = { hasOwnOpenStep: false, owedTo: [], waitingOn: [], with: [] };
const known = {
  isKnownToHim: knownTestOf([
    {
      at: "2026-11-20T09:00:00.000Z",
      kind: "this-is",
      nameOrHandle: "Dee",
      person: `person:${INFERRED_PREFIX}dee`,
      schemaVersion: 1,
    },
  ]),
};

test("a matter made only of an unknown sender's words is not one of his", () => {
  expect(
    isOneOfHis({ ...gone, owedTo: ["unknown:stranger@example.test"] }, known)
  ).toBe(false);
});

test("the same matter with a step he said himself is", () => {
  expect(
    isOneOfHis(
      {
        ...gone,
        hasOwnOpenStep: true,
        owedTo: ["unknown:stranger@example.test"],
      },
      known
    )
  ).toBe(true);
});

test("a matter with a person or an organization of his directory or of his Contacts is; one only Life inferred is not, unless his word named it", () => {
  // Directory people and organizations, and Contacts people, are `person:<id>` without Life's inferred prefix.
  expect(isOneOfHis({ ...gone, with: ["person:test-bea"] }, known)).toBe(true);
  expect(isOneOfHis({ ...gone, owedTo: ["person:test-bakery"] }, known)).toBe(
    true
  );
  expect(isOneOfHis({ ...gone, waitingOn: ["person:card-cleo"] }, known)).toBe(
    true
  );
  // Inferred, however sure, or an organization Life settled on its own (a promotional sender): not his.
  expect(
    isOneOfHis({ ...gone, with: [`person:${INFERRED_PREFIX}ana`] }, known)
  ).toBe(false);
  expect(
    isOneOfHis(
      { ...gone, owedTo: [`person:${INFERRED_PREFIX}promo-shop`] },
      known
    )
  ).toBe(false);
  // His `this-is` to an inferred one makes it someone he knows.
  expect(
    isOneOfHis({ ...gone, with: [`person:${INFERRED_PREFIX}dee`] }, known)
  ).toBe(true);
});

// What needs him, moved from the phone's Kit (its tests of the rule).
test("a matter needs him when its next step is his answer or only his to do, unless stuck, or a check about it blocks him", () => {
  const matterWithStep = (kind: string) => ({
    nextStep: { kind },
    status: "moving",
  });
  expect(needsYouOf(matterWithStep("do"), 1)).toBe(true);
  expect(needsYouOf(matterWithStep("wait_owner"), 0)).toBe(true);
  expect(
    nextStepNow({ steps: [{ ref: "step" }] }, [
      { question: "When?", subject: "step" },
    ])
  ).toStrictEqual({
    kind: "wait_owner_request",
    text: "When?",
    waitsOn: "his answer",
  });
  // Two matters share a step: each shows the card asked on it, and one with none shows the shared step's.
  const cards = [
    { matter: "mat_a", question: "Is this yours?", subject: "step" },
    { matter: "mat_b", question: "Any staff?", subject: "step" },
  ];
  const shown = (id: string) =>
    nextStepNow({ id, steps: [{ ref: "step" }] }, cards)?.text;
  expect(["mat_a", "mat_b", "mat_c"].map(shown)).toEqual([
    "Is this yours?",
    "Any staff?",
    "Is this yours?",
  ]);
  expect(needsYouOf(matterWithStep("wait_owner_request"), 0)).toBe(true);
  expect(needsYouOf(matterWithStep("do"), 0)).toBe(false);
  expect(needsYouOf(matterWithStep("wait_event"), 0)).toBe(false);
  expect(needsYouOf({ status: "moving" }, 0)).toBe(false);
  // A stuck matter is stuck whatever its next step says; a blocking check still counts.
  expect(
    needsYouOf({ nextStep: { kind: "wait_owner" }, status: "stuck" }, 0)
  ).toBe(false);
  expect(
    needsYouOf({ nextStep: { kind: "wait_owner" }, status: "stuck" }, 1)
  ).toBe(true);
});

// Automatic assignment's gates, in order. Made-up matters.
const matterOf = (
  id: string,
  over: Partial<AutomaticAssignmentCandidate> = {}
): AutomaticAssignmentCandidate => ({
  id,
  nextStep: {
    at: "2026-11-18T09:00:00.000Z",
    by: "life",
    kind: "do",
    text: "Do it",
  },
  projects: [],
  steps: [
    {
      at: "2026-11-18T09:00:00.000Z",
      ref: `obs_${id}`,
    },
  ],
  ...over,
});
const HELD_STUB: NonNullable<ReturnType<AutomaticAssignmentFacts["isHeld"]>> = {
  agent: "agt_000000000001",
  closedAt: null,
  matterId: "m1",
  openedBy: "agent_service",
  outcome: null,
  status: "active",
  whyNotStarted: null,
};
const open: AutomaticAssignmentFacts = {
  agentFor: () => "agt_000000000001",
  requestsForOwner: [],
  dismissed: new Set(),
  isHeld: () => undefined,
  isHis: () => true,
  isParked: () => false,
};
const gate = (over: Partial<AutomaticAssignmentFacts>, v = matterOf("m1")) =>
  automaticAssignmentBlockOf(v, { ...open, ...over });

test("a matter that passes every gate has none", () => {
  expect(gate({})).toBeNull();
});

test("a matter he holds is not assigned automatically until his hand-back, after an agent's hold and before its wait", () => {
  expect(gate({ isOwnerHolding: () => true })).toBe("owner_holds");
  expect(gate({ isHeld: () => HELD_STUB, isOwnerHolding: () => true })).toBe(
    "held"
  );
  expect(gate({ isOwnerHolding: () => true, isWaiting: () => true })).toBe(
    "owner_holds"
  );
});

// Card sort (28 Nov 2026): his own work done elsewhere, or someone else's, is never handed to an agent; no reading, no gate.
test("a matter whose your move card is hidden is not assigned automatically", () => {
  expect(gate({ isMoveHidden: () => true })).toBe("move_hidden");
  expect(gate({ isMoveHidden: () => false })).toBeNull();
});

test("each gate names itself, in order: not_do, project_parked, dismissed, held, not_his, no_agent", () => {
  const all = {
    dismissed: new Set(["m1"]),
    isHeld: () => HELD_STUB,
    isHis: () => false,
    isParked: () => true,
  };
  const wait = matterOf("m1", {
    nextStep: {
      at: "2026-11-18T09:00:00.000Z",
      by: "life",
      kind: "wait_event",
      text: "Wait",
    },
  });
  expect(gate(all, wait)).toBe("not_do");
  expect(gate(all)).toBe("project_parked");
  expect(gate({ ...all, isParked: () => false })).toBe("dismissed");
  expect(
    gate({
      ...all,
      dismissed: new Set(),
      isParked: () => false,
    })
  ).toBe("held");
  expect(gate({ agentFor: () => undefined, isHis: () => false })).toBe(
    "not_his"
  );
  expect(gate({ agentFor: () => undefined })).toBe("no_agent");
  // An open request on one of its steps makes its next step his answer: not to do.
  expect(
    gate({ requestsForOwner: [{ question: "Which?", subject: "obs_m1" }] })
  ).toBe("not_do");
});

const stubProject = (
  id: string,
  status: "active" | "done" | "dropped" | "parked" | "waiting",
  name = id
) => ({
  area: "work",
  chats: [],
  deadlines: [],
  id,
  name,
  notes: "",
  people: [],
  repos: [],
  schemaVersion: 1 as const,
  status,
});

test("a matter is parked when it has projects and none is underway; one with no project, or one underway, is not", () => {
  const truth = {
    projects: [
      stubProject("shop", "parked"),
      stubProject("farm", "done"),
      stubProject("bakery", "waiting"),
    ],
  };
  const isParked = isParkedMatterOf(truth);
  expect(isParked({ projects: ["shop"] })).toBe(true);
  expect(isParked({ projects: ["shop", "farm"] })).toBe(true);
  expect(isParked({ projects: ["shop", "bakery"] })).toBe(false);
  expect(isParked({ projects: [] })).toBe(false);
  // One project his directory does not hold: the matter shows under the one it does (`projectOf`), parked.
  expect(isParked({ projects: ["ghost", "shop"] })).toBe(true);
  expect(isParked({ projects: ["ghost"] })).toBe(false);
  // It shows under the one underway, else its first.
  expect(projectOf(truth)({ projects: ["shop", "bakery"] })?.id).toBe("bakery");
  expect(projectOf(truth)({ projects: ["farm", "shop"] })?.id).toBe("farm");
  expect(projectOf(truth)({ projects: ["ghost"] })).toBeUndefined();
});

test("a matter he marked important comes first, with no open step too; its parked project still sinks it, first of the parked; a parked project's page counts its matters that wait", async () => {
  const who = await import("../people/read-people");
  const matters = await import("../matters/matters");
  const items = await import("../lookups/read-open-items");
  const rank = spyOn(items, "rankContextOf").mockReturnValue({
    goals: [],
    levels: new Map(),
  });
  const view = (id: string, projects: string[], day: string): MatterView => ({
    areas: [],
    hasOwnOpenStep: false,
    id,
    important: false,
    lifecycle: "open",
    name: id,
    newestOpenStep: {
      at: `${day}T10:00:00.000Z`,
      day,
      kind: "promise",
      quote: "q",
      ref: `obs_${id}`,
      text: id,
    },
    openSteps: [],
    owedTo: ["person:gran"],
    projects,
    status: "moving",
    steps: [],
    waitingOn: [],
    with: [],
  });
  const basePeople = await who.readPeople();
  const people = spyOn(who, "readPeople").mockResolvedValue({
    ...basePeople,
    nameOf: (r: string) => r,
    partyOf: party,
    truth: {
      areas: [],
      chats: [],
      me: { text: "" },
      organizations: [],
      people: [],
      projects: [
        stubProject("shop", "parked", "Shop"),
        stubProject("farm", "active", "Farm"),
      ],
    },
  });
  const marked = (v: MatterView): MatterView => ({ ...v, important: true });
  const book = spyOn(matters, "readMatterBook").mockResolvedValue([
    view("newest-parked", ["shop"], "2026-10-12"),
    view("plain", [], "2026-10-11"),
    view("mixed", ["shop", "farm"], "2026-10-10"),
    marked(view("marked-parked", ["shop"], "2026-10-09")),
    {
      ...marked(view("marked-quiet", [], "2026-10-08")),
      newestOpenStep: undefined,
    },
  ]);
  try {
    const all = (await openMatters({})).matters;
    expect(all.map((m) => m.id)).toStrictEqual([
      "marked-quiet",
      "plain",
      "mixed",
      "marked-parked",
      "newest-parked",
    ]);
    expect(all.map((m) => [m.important, m.project?.id])).toStrictEqual([
      [true, undefined],
      [undefined, undefined],
      [undefined, "farm"],
      [true, "shop"],
      [undefined, "shop"],
    ]);
    expect((await openMatters({ project: "shop" })).project).toStrictEqual({
      goal: undefined,
      id: "shop",
      name: "Shop",
      situation: [],
      status: "parked",
    });
  } finally {
    people.mockRestore();
    book.mockRestore();
    rank.mockRestore();
  }
});

// A step made from a message was given the matter's goal as its words: a sent invoice read as one received (23 Dec 2026).
test.each([
  ["done", { day: "2026-12-01", text: "Send the invoice" }],
  ["dropped", undefined],
] as const)(
  "goal-told-as-done: beside an open step, a message step %s says its own words, never the goal",
  async (ending, lastStep) => {
    const matters = await import("../matters/matters");
    const at = "2026-12-01T09:00:00.000Z";
    const sent = { at, ref: "msg:whatsapp|m1" };
    const received = { at, ref: "msg:whatsapp|m2" };
    const matter = matterNowFixture({
      at,
      goal: "The shop has received the invoice",
      id: "matter_111111111111",
      primary: sent,
      sources: [sent, received],
      steps: [
        { ending, kind: "to_do", ref: sent.ref, text: "Send the invoice" },
        { kind: "to_do", ref: received.ref, text: "Ask whether it came" },
      ],
      title: "Shop invoice",
    });
    const views = matters.matterBookOf(
      [matter],
      {
        episodeOf: new Map(),
        isMailer: () => false,
        ledger: [],
        observations: [],
        refOf: (r) => r,
        retired: new Map(),
        todoItems: [],
      },
      "2026-12-02"
    );
    const book = spyOn(matters, "readMatterBook").mockResolvedValue(views);
    onTestFinished(() => book.mockRestore());
    const [row] = (await openMatters({})).matters;
    expect(row?.lastStep).toEqual(lastStep);
    expect(row?.newestOpenStep?.text).toBe("Ask whether it came");
  }
);

// Beside open steps alone a row told no event at all (23 Dec 2026).
test("last-words-told: a row gives the newest quoted words it rests on, never ones he deleted", async () => {
  const matters = await import("../matters/matters");
  const at = "2026-12-01T09:00:00.000Z";
  // His ask of Life stores no sender: the words are his.
  const asked = { at, quote: "Is Friday fine?", ref: "entry_111111111111" };
  const agreed = {
    at: "2026-12-02T09:00:00.000Z",
    by: "unknown:Ana",
    quote: "Yes, Friday works",
    ref: "msg:whatsapp|m2",
  };
  // An observation may have been corrected since: never quoted.
  const noted = {
    at: "2026-12-03T10:00:00.000Z",
    quote: "Friday at ten",
    ref: "obs_111111111111",
  };
  const unquoted = { at: "2026-12-03T09:00:00.000Z", ref: "msg:whatsapp|m3" };
  const matter = matterNowFixture({
    at,
    goal: "The shop is met",
    id: "matter_111111111111",
    primary: asked,
    sources: [agreed, unquoted, noted, asked],
    steps: [{ kind: "to_do", ref: asked.ref, text: "Meet the shop" }],
    title: "Shop visit",
  });
  const views = matters.matterBookOf(
    [matter],
    {
      episodeOf: new Map(),
      isMailer: () => false,
      ledger: [],
      observations: [],
      refOf: (r) => r,
      retired: new Map(),
      todoItems: [],
    },
    "2026-12-03"
  );
  const book = spyOn(matters, "readMatterBook").mockResolvedValue(views);
  onTestFinished(() => book.mockRestore());
  const wordsNow = async () => (await openMatters({})).matters[0]?.lastWords;
  expect(await wordsNow()).toEqual({
    by: "Ana",
    day: "2026-12-02",
    text: "Yes, Friday works",
  });
  const gone = spyOn(corrections, "deletionsNow").mockReturnValue({
    ...NO_DELETIONS,
    refs: new Set([agreed.ref]),
  });
  onTestFinished(() => gone.mockRestore());
  expect(await wordsNow()).toEqual({
    by: "Test Owner",
    day: "2026-12-01",
    text: "Is Friday fine?",
  });
});

// A replaced plan ended without happening: beside the open plan that took its place, it read as the latest event (23 Dec 2026).
test("replaced-plan-told-as-done: a plan a newer one replaced is not the last thing that happened", async () => {
  const matters = await import("../matters/matters");
  const plan = (id: string, date: string, text: string) => ({
    area: null,
    at: `${date}T09:00:00.000Z`,
    date,
    id,
    importance: 3,
    modality: "plan" as const,
    quote: text,
    speaker: "person:me",
    subjects: ["person:p-two"],
    text,
    type: "promise" as const,
    unit: "unit_000000000001",
    when: null,
  });
  const old = plan("obs_00000tuesday", "2026-12-01", "Meet the shop Tuesday");
  const now = plan("obs_000000friday", "2026-12-02", "Meet the shop Friday");
  const matter = matterNowFixture({
    at: now.at,
    goal: "The shop's order is agreed",
    id: "matter_111111111111",
    primary: { at: old.at, ref: old.id },
    sources: [],
    steps: [
      { kind: "promise", ref: old.id },
      { kind: "promise", ref: now.id },
    ],
    title: "Shop order",
  });
  const views = matters.matterBookOf(
    [matter],
    {
      episodeOf: new Map(),
      isMailer: () => false,
      ledger: [],
      observations: [old, now],
      refOf: (r) => r,
      retired: new Map([
        [old.id, { at: now.at, replacedBy: now.id, why: now.text }],
      ]),
      todoItems: [],
    },
    "2026-12-02"
  );
  const book = spyOn(matters, "readMatterBook").mockResolvedValue(views);
  onTestFinished(() => book.mockRestore());
  const [row] = (await openMatters({})).matters;
  expect(row?.newestOpenStep?.text).toBe("Meet the shop Friday");
  expect(row?.lastStep).toBeUndefined();
});

test("a scope holds the matters of an area, of a project, or of an area in no project: the one rule of the list and the chips' counts", () => {
  const truth: Parameters<typeof isInScope>[0] = {
    projects: [stubProject("shop", "active"), stubProject("old", "active")],
  };
  const home = { areas: ["home"], projects: [] as string[] };
  const homeShop = { areas: ["home"], projects: ["shop"] };
  const work = { areas: ["work"], projects: [] as string[] };
  const unknown = { areas: ["home"], projects: ["not-in-directory"] };
  const all = [home, homeShop, work, unknown];
  const of = (s: Parameters<typeof isInScope>[1]) =>
    all.filter(isInScope(truth, s));
  expect(of({})).toStrictEqual(all);
  expect(of({ area: "home" })).toStrictEqual([home, homeShop, unknown]);
  expect(of({ project: "shop" })).toStrictEqual([homeShop]);
  expect(of({ area: "home", noProject: true })).toStrictEqual([home, unknown]);
});

test("a project is found by its id or its name, accents and case aside", () => {
  const list = [{ id: "cafe-co", name: "Café Co" }];
  expect(namedIdOf(list, "Cafe co")).toBe("cafe-co");
  expect(namedIdOf(list, "cafe-co")).toBe("cafe-co");
  expect(namedIdOf(list, "CAFE-CO")).toBe("cafe-co");
  expect(namedIdOf(list, "Cafe-Co")).toBe("cafe-co");
  expect(namedIdOf(list, "nope")).toBeUndefined();
  // An exact id beats another project's name that reads alike.
  const two = [
    { id: "a", name: "Cafe" },
    { id: "cafe", name: "Other" },
  ];
  expect(namedIdOf(two, "cafe")).toBe("cafe");
});
describe("waiting (finding 11d)", () => {
  it("matter-waiting-excludes-closing: a step already ended (an unconfirmed ending included) gives no due: the matter waits as if the step had no date", () => {
    const now = new Date("2026-12-03T10:00:00.000Z");
    const seed = (step: { due?: string; ending?: "done" }) =>
      gateMatterFixture({
        at: "2026-12-03T09:00:00.000Z",
        id: "matter_0000000000e1",
        steps: [
          { ref: "msg:whatsapp|w-due", ...step },
          { ref: "msg:whatsapp|w-open", text: "Still open, no date" },
        ],
        watch: {
          ends: false,
          expects: "Their reply",
          triggers: [{ person: "person:p-one" }],
          until: "2026-12-20T00:00:00.000Z",
        },
      });
    const ended = waitingIdsOf(
      [seed({ due: "2026-12-01", ending: "done" })],
      now
    );
    expect(ended).toStrictEqual(waitingIdsOf([seed({ ending: "done" })], now));
    expect(ended.has("matter_0000000000e1")).toBe(true);
  });
});

test("matter-row-visibility: a row waits on his answer to a card its page shows; never one he deleted, still one he put off (DRAFT_READERS.matterRow)", async () => {
  onTestFinished(() => {
    rmSync(OWNER_REQUESTS, { force: true });
    rmSync(CORRECTIONS, { force: true });
  });
  const { id } = await submitOwnerRequest("agent_service", {
    context: "A made-up reason to ask.",
    deadline: new Date(clock().getTime() + 2 * DAY).toISOString(),
    onSilence: null,
    options: [
      { id: "yes", label: "Yes" },
      { icon: "drop", id: "no", label: "No" },
    ],
    question: "Order the cake?",
    title: "Order the cake",
  });
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" });
  const ids = () => openAgentQuestions().map((d) => d.id);
  expect(ids()).toContain(id);
  // Put off: its page keeps it with when it comes back, so its row still waits on him.
  appendFileSync(
    CORRECTIONS,
    `${JSON.stringify({ at: clock().toISOString(), kind: "deferred", ref: id, schemaVersion: 1, until: new Date(clock().getTime() + HOUR).toISOString() })}\n`
  );
  expect(ids()).toContain(id);
  const deletedSpy = spyOn(corrections, "deletionsNow").mockReturnValue({
    ...NO_DELETIONS,
    refs: new Set([id]),
  });
  try {
    expect(ids()).not.toContain(id);
  } finally {
    deletedSpy.mockRestore();
  }
});

test("matter-row-unsafe-and-step: a row never waits on a payment card whose evidence no longer holds, nor on a card on a step he deleted", async () => {
  onTestFinished(() => rmSync(OWNER_REQUESTS, { force: true }));
  const { id } = await submitOwnerRequest("agent_service", {
    context: "A made-up reason to ask.",
    deadline: new Date(clock().getTime() + 2 * DAY).toISOString(),
    onSilence: null,
    options: [
      { id: "yes", label: "Yes" },
      { icon: "drop", id: "no", label: "No" },
    ],
    question: "Pay the cake deposit?",
    title: "Cake deposit",
  });
  // The card rests on a made-up step (no matter here to hold one, so it is written into its stored line).
  writeFileSync(
    OWNER_REQUESTS,
    readFileSync(OWNER_REQUESTS, "utf8").replace(
      `"id":"${id}",`,
      `"id":"${id}","subject":"obs_0000000000c8",`
    )
  );
  recordDelivered(id, { rules: ["good moment"], verdict: "deliver" });
  const ids = () => openAgentQuestions().map((d) => d.id);
  expect(ids()).toContain(id);
  const unsafe = spyOn(payments, "readPaymentEvidenceProblem").mockReturnValue(
    "the cited message was deleted"
  );
  try {
    expect(ids()).not.toContain(id);
  } finally {
    unsafe.mockRestore();
  }
  const stepGone = spyOn(corrections, "deletionsNow").mockReturnValue({
    ...NO_DELETIONS,
    refs: new Set(["obs_0000000000c8"]),
  });
  try {
    expect(ids()).not.toContain(id);
  } finally {
    stepGone.mockRestore();
  }
});
