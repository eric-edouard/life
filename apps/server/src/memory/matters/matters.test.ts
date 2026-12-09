import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, rmSync } from "node:fs";
import { appendJsonl } from "../../core/files";
import type { Matter } from "../../records/matter-version";
import { Correction, type Observation } from "../../records/observation";
import { CORRECTIONS, MATTER_LOG } from "../memory-files";
import { OWNER } from "../read-truth";
import { isMatterMoveHidden } from "./matter-delivery";
import { sourceVersionsOf } from "./matter-state";
import {
  isRunning,
  type MatterRecords,
  type MatterStepNow,
  matterEndOf,
  matterFinderOf,
} from "./matter-steps";
import { threadPlanOf } from "./matter-thread";
import {
  chosenIconsOf,
  laterMatterOf,
  matterBookOf,
  matterGatesOf,
  readLaterPins,
  readMatterPins,
} from "./matters";

const baseRecords = (): MatterRecords => ({
  directions: [],
  episodeOf: new Map(),
  icons: [],
  important: [],
  isMailer: () => false,
  ledger: [],
  observations: [],
  projects: [],
  refOf: (r) => r,
  retired: new Map(),
  todoItems: [],
});

const baseMatter = (over: Partial<Matter> = {}): Matter => ({
  areas: ["finance"],
  at: "2026-12-01T10:00:00.000Z",
  deadline: null,
  delivery: "offer",
  evidence: "strong",
  feedback: null,
  goal: "Pay the electricity invoice",
  id: "matter_111111111111",
  impact: "medium",
  materialChange: "none",
  matterKey: "invoice:electric",
  nextLook: null,
  notifiedAt: null,
  notifiedDeadline: null,
  notifiedVersions: null,
  people: ["person:p-one"],
  policyHash: "0000000000000000",
  projects: ["home"],
  rev: 1,
  schemaVersion: 1,
  snoozedUntil: null,
  sources: [
    {
      at: "2026-12-01T09:00:00.000Z",
      channel: "whatsapp",
      quote: "Please pay the electricity bill by Friday",
      sourceRef: "msg:whatsapp|m1",
    },
  ],
  state: "open",
  steps: [{ due: "2026-12-04", kind: "to_do", ref: "msg:whatsapp|m1" }],
  title: "Electricity bill",
  unknowns: [],
  ...over,
});

describe("matterBookOf", () => {
  test("projects synthetic event-key steps and preserves open/status", () => {
    const m = baseMatter();
    const book = matterBookOf([m], baseRecords(), "2026-12-02");
    expect(book).toHaveLength(1);
    const [v] = book;
    expect(v?.id).toBe("matter_111111111111");
    expect(v?.open).toBe(true);
    expect(v?.status).toBe("moving");
    expect(v?.steps).toHaveLength(1);
    expect(v?.steps[0]?.ref).toBe("msg:whatsapp|m1");
    expect(v?.goal?.text).toBe("Pay the electricity invoice");
    expect(v?.with).toEqual(["person:p-one"]);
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
      sources: [
        ...baseMatter().sources,
        { ...read, sourceRef: "obs_00000000aaaa" },
      ],
      steps: [
        { due: "2026-12-04", kind: "to_do", ref: "msg:whatsapp|m1" },
        { due: "2026-11-06", kind: "to_do", ref: "obs_00000000aaaa" },
      ],
    });
    const [v] = matterBookOf([m], baseRecords(), "2026-12-02");
    expect(v?.steps.map((s) => s.ref)).toEqual(["msg:whatsapp|m1"]);

    // Its only source an observation read away: no step at all, never the goal made a to-do.
    const only = baseMatter({
      sources: [{ ...read, sourceRef: "obs_00000000aaaa" }],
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
    expect(v?.open).toBe(true);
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
    const fromMessage = baseMatter({
      people: ["unknown:stranger@example.test"],
    });
    const [stranger] = matterBookOf([fromMessage], baseRecords(), "2026-12-02");
    expect(stranger?.openSteps).toHaveLength(1);
    expect(stranger?.hasOwnOpenStep).toBe(false);
    const turn = "job_1:7@2026-12-01T09:00:00Z";
    const fromVoice = baseMatter({
      sources: [{ at: "2026-12-01T09:00:00.000Z", sourceRef: turn }],
      steps: [{ due: "2026-12-04", kind: "to_do", ref: turn }],
    });
    const [spoken] = matterBookOf([fromVoice], baseRecords(), "2026-12-02");
    expect(spoken?.openSteps).toHaveLength(1);
    expect(spoken?.hasOwnOpenStep).toBe(false);
    const fromHisAsk = baseMatter({
      sources: [
        { at: "2026-12-01T09:00:00.000Z", sourceRef: "ask_000000000001" },
      ],
      steps: [{ due: "2026-12-04", kind: "to_do", ref: "ask_000000000001" }],
    });
    const [his] = matterBookOf([fromHisAsk], baseRecords(), "2026-12-02");
    expect(his?.hasOwnOpenStep).toBe(true);
  });

  test("maps done, dismissed, probably_done and every step ended cleanly (case matter-open-after-steps-ended)", () => {
    const done = baseMatter({
      closedAt: "2026-12-02T08:00:00.000Z",
      id: "matter_222222222222",
      state: "done",
    });
    const prob = baseMatter({
      closedAt: "2026-12-02T09:00:00.000Z",
      closingRefs: ["msg:whatsapp|m2"],
      id: "matter_333333333333",
      state: "ending_unconfirmed",
    });
    // matter-open-after-steps-ended: a matter whose every step ended reads closed before its next look.
    const stepsEnded = (id: string, ending: "done" | "ending_unconfirmed") =>
      baseMatter({
        id,
        steps: [{ ending, kind: "to_do", ref: "msg:whatsapp|m1" }],
      });
    const book = matterBookOf(
      [
        done,
        prob,
        stepsEnded("matter_444444444444", "done"),
        stepsEnded("matter_666666666666", "ending_unconfirmed"),
      ],
      baseRecords(),
      "2026-12-02"
    );
    const byId = new Map(book.map((v) => [v.id, v]));
    expect(
      [byId.get("matter_444444444444"), byId.get("matter_666666666666")].map(
        (v) => [v?.open, v?.status, v?.openSteps.length]
      )
    ).toEqual([
      [false, "done", 0],
      [false, "probably_done", 0],
    ]);
    expect(byId.get("matter_222222222222")?.open).toBe(false);
    expect(byId.get("matter_222222222222")?.status).toBe("done");
    expect(byId.get("matter_333333333333")?.open).toBe(false);
    expect(byId.get("matter_333333333333")?.status).toBe("probably_done");
    expect(byId.get("matter_333333333333")?.endingRecords).toEqual([
      "msg:whatsapp|m2",
    ]);
  });

  test("life-dismissal-read-as-his-drop: only his dismissal reads as his Drop", () => {
    const closed = {
      closedAt: "2026-12-02T08:00:00.000Z",
      state: "dismissed" as const,
    };
    const his = baseMatter(closed);
    const life = baseMatter({
      ...closed,
      closedBy: "life",
      id: "matter_555555555555",
    });
    const book = matterBookOf([his, life], baseRecords(), "2026-12-02");
    expect(book.map((v) => [v.id, v.steps[0]?.ending])).toEqual([
      [
        "matter_111111111111",
        { at: closed.closedAt, by: "record", dropped: true, why: "Dismissed." },
      ],
      [
        "matter_555555555555",
        { at: closed.closedAt, by: "record", why: "Dismissed." },
      ],
    ]);
  });

  test("owner pins override model goal, important, project, and icon; important is his mark alone", () => {
    const m = baseMatter({ impact: "high" });
    const rec = baseRecords();
    expect(matterBookOf([m], rec, "2026-12-02")[0]?.important).toBe(false);
    rec.directions = [
      {
        at: "2026-12-02T11:00:00.000Z",
        by: "owner",
        goal: "Owner goal",
        matter: m.id,
        steps: ["msg:whatsapp|m1"],
      },
    ];
    rec.important = [
      {
        at: "2026-12-02T11:00:00.000Z",
        important: true,
        matter: m.id,
        steps: ["msg:whatsapp|m1"],
      },
    ];
    rec.projects = [
      {
        at: "2026-12-02T11:00:00.000Z",
        matter: m.id,
        project: "custom-proj",
        steps: ["msg:whatsapp|m1"],
      },
    ];
    const [v] = matterBookOf([m], rec, "2026-12-02");
    expect(v?.goal).toEqual({
      at: "2026-12-02T11:00:00.000Z",
      by: "owner",
      text: "Owner goal",
    });
    expect(v?.important).toBe(true);
    expect(v?.projects).toEqual(["custom-proj"]);
  });

  test("advancing m.at on non-content version does not clobber owner nextStep", () => {
    const m = baseMatter({
      at: "2026-12-03T09:00:00.000Z",
      nextStep: { kind: "do", text: "Model old next step" },
      sources: [
        {
          at: "2026-12-01T09:00:00.000Z",
          channel: "whatsapp",
          quote: "Please pay the electricity bill by Friday",
          sourceRef: "msg:whatsapp|m1",
        },
      ],
    });
    const rec = baseRecords();
    rec.directions = [
      {
        at: "2026-12-02T11:00:00.000Z",
        by: "owner",
        matter: m.id,
        nextStep: { kind: "do", text: "Owner edited next step" },
        steps: ["msg:whatsapp|m1"],
      },
    ];
    const [v] = matterBookOf([m], rec, "2026-12-03");
    expect(v?.nextStep?.by).toBe("owner");
    expect(v?.nextStep?.text).toBe("Owner edited next step");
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
    const visible = baseMatter({
      id: "matter_111111111111",
      notifiedAt: "2026-12-02T10:00:00.000Z",
      state: "offered",
    });
    const priv = baseMatter({
      delivery: "private",
      id: "matter_222222222222",
    });
    const uncertain = baseMatter({
      evidence: "uncertain",
      id: "matter_333333333333",
    });
    const low = baseMatter({ id: "matter_444444444444", impact: "low" });
    const snoozed = baseMatter({
      id: "matter_555555555555",
      snoozedUntil: "2026-12-03T09:00:00.000Z",
    });

    expect(isMatterMoveHidden(visible, now)).toBe(false);
    const gateOf = matterGatesOf([visible, priv, uncertain, low, snoozed], now);
    expect(
      [1, 2, 3, 4, 5, 9].map((n) => gateOf(`matter_${String(n).repeat(12)}`))
    ).toEqual([undefined, "quiet", "quiet", "quiet", "hidden", undefined]);
  });

  test("his Later with no time hides the move until something material changes", () => {
    const { sources } = baseMatter();
    const deferred = baseMatter({
      deferredAt: "2026-12-02T09:00:00.000Z",
      materialChange: "condition_changed",
      notifiedVersions: sourceVersionsOf(sources),
    });
    expect(isMatterMoveHidden(deferred, now)).toBe(true);
    const changed = {
      ...deferred,
      sources: [
        ...sources,
        {
          at: "2026-12-02T11:00:00.000Z",
          channel: "whatsapp" as const,
          quote: "The bill went up, pay by tomorrow",
          sourceRef: "msg:whatsapp|m2",
        },
      ],
    };
    expect(isMatterMoveHidden(changed, now)).toBe(false);
    expect(
      isMatterMoveHidden({ ...changed, materialChange: "none" }, now)
    ).toBe(true);
  });
});

// Regression case closed-matters-invalid-date: a closed matter whose every step is no record now (its facts read
// again) kept no instant, and `read_matters` closed failed whole with "Invalid Date". It ends when it closed.
test("closed-matters-invalid-date: a closed matter with no step left ends when it closed", () => {
  const m = baseMatter({
    closedAt: "2026-12-03T08:00:00.000Z",
    sources: [],
    state: "done",
    steps: [{ kind: "to_do", ref: "obs_00000000bbbb" }],
  });
  const [v] = matterBookOf([m], baseRecords(), "2026-12-05");
  expect(v?.steps).toEqual([]);
  expect(v && matterEndOf(v)).toEqual({
    at: "2026-12-03T08:00:00.000Z",
    outcome: "done",
  });
});

// His marks on a matter (20 Nov 2026), his word only, pinned to the matter's steps like his directions: important, on
// or off, and his icon, a key or null (Life picks again).

const promise = {
  area: null,
  at: "2026-10-12T10:00:00.000Z",
  date: "2026-10-12",
  id: "obs_000000000005",
  importance: 3,
  quote: "I'll call the shop",
  source: { channel: "whatsapp", ref: "chat-1/m1" },
  speaker: OWNER,
  subjects: [OWNER, "person:gran"],
  text: "Call the shop",
  type: "promise",
  unit: "unit_000000000005",
  when: null,
} as unknown as Observation;
const line = {
  areas: [],
  id: "matter_aaaaaaaaaaaa",
  name: "Mend Gran's watch",
  projects: [],
  steps: [{ ref: promise.id }],
};
/** `o` as the stored matter `id` holding it alone. */
const storedOf = (o: Observation, id: string) =>
  baseMatter({ id, projects: [], steps: [{ kind: "promise", ref: o.id }] });
const pin = (day: string, important: boolean) => ({
  at: `2026-10-${day}T09:00:00.000Z`,
  important,
  steps: [promise.id],
});
const bookOf = (
  important: MatterRecords["important"],
  {
    directions = [] as MatterRecords["directions"],
    icons = [] as MatterRecords["icons"],
    id = line.id,
    projects = [] as MatterRecords["projects"],
    retired = new Map(),
    today = "2026-10-20",
  } = {}
) =>
  matterBookOf(
    [storedOf(promise, id)],
    {
      directions,
      episodeOf: new Map(),
      icons,
      important,
      isMailer: () => false,
      ledger: [],
      observations: [promise],
      projects,
      refOf: (r) => r,
      retired,
      todoItems: [],
    },
    today
  )[0];

test("the latest mark for a matter wins, by instant, whatever the order written", () => {
  expect(bookOf([])?.important).toBe(false);
  expect(bookOf([pin("13", true)])?.important).toBe(true);
  expect(bookOf([pin("14", false), pin("13", true)])?.important).toBe(false);
  expect(
    bookOf([pin("13", false), pin("15", true), pin("14", false)])?.important
  ).toBe(true);
});

test("a re-group keeps the mark: it finds its matter by its steps", () => {
  expect(
    bookOf([pin("13", true)], { id: "matter_bbbbbbbbbbbb" })?.important
  ).toBe(true);
});

test("a done matter reads unmarked; a marked dormant one stays running", () => {
  const done = new Map([
    [promise.id, { at: "2026-10-19T09:00:00Z", why: "outdated" }],
  ]);
  const ended = bookOf([pin("13", true)], { retired: done });
  expect(ended?.open).toBe(false);
  expect(ended?.important).toBe(false);
  const quiet = bookOf([], { today: "2027-01-20" });
  expect(quiet?.status).toBe("dormant");
  expect(isRunning(quiet as NonNullable<typeof quiet>)).toBe(false);
  const kept = bookOf([pin("13", true)], { today: "2027-01-20" });
  expect(kept?.status).toBe("dormant");
  expect(isRunning(kept as NonNullable<typeof kept>)).toBe(true);
});

const iconPin = (
  day: string,
  icon: MatterRecords["icons"][number]["icon"]
) => ({
  at: `2026-10-${day}T09:00:00.000Z`,
  icon,
  steps: [promise.id],
});

test("his latest icon wins over older keys, by instant; a null gives it back to Life; a later pick wins again", () => {
  expect(bookOf([])?.ownerIcon).toBeUndefined();
  expect(
    bookOf([], { icons: [iconPin("14", "tools"), iconPin("13", "key")] })
      ?.ownerIcon
  ).toBe("tools");
  expect(
    bookOf([], { icons: [iconPin("13", "tools"), iconPin("14", null)] })
      ?.ownerIcon
  ).toBeUndefined();
  expect(
    bookOf([], {
      icons: [
        iconPin("15", "gift"),
        iconPin("13", "tools"),
        iconPin("14", null),
      ],
    })?.ownerIcon
  ).toBe("gift");
  // A re-group keeps it.
  expect(
    bookOf([], { icons: [iconPin("13", "tools")], id: "matter_bbbbbbbbbbbb" })
      ?.ownerIcon
  ).toBe("tools");
});

test("his project for a matter is its one project, the latest by instant; a re-group keeps it", () => {
  const projectPin = (day: string, project: string) => ({
    at: `2026-10-${day}T09:00:00.000Z`,
    project,
    steps: [promise.id],
  });
  const filed = { ...promise, subjects: [...promise.subjects, "project:shop"] };
  const of = (projects: MatterRecords["projects"], id = line.id) =>
    matterBookOf(
      [storedOf(filed, id)],
      {
        directions: [],
        episodeOf: new Map(),
        icons: [],
        important: [],
        isMailer: () => false,
        ledger: [],
        observations: [filed],
        projects,
        refOf: (r) => r,
        retired: new Map(),
        todoItems: [],
      },
      "2026-10-20"
    )[0]?.projects;
  expect(of([])).toEqual(["shop"]);
  expect(of([projectPin("14", "growth"), projectPin("13", "admin")])).toEqual([
    "growth",
  ]);
  expect(of([projectPin("13", "growth")], "matter_bbbbbbbbbbbb")).toEqual([
    "growth",
  ]);
});

afterEach(() => {
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});

// The matter records leave the matter log out (`MATTER_RECORD_READS`): only his Later keys through it.
test("the matter pins never read the matter log; his Later does", () => {
  appendFileSync(MATTER_LOG, "not json\n");
  expect(readMatterPins().directions).toEqual([]);
  expect(() => readLaterPins()).toThrow(MATTER_LOG);
});

test("one read of his corrections gives every pin: his partial direction, a false mark, his icons; never the legacy drafts", () => {
  const at = (day: string) => `2026-10-${day}T09:00:00.000Z`;
  const steps = [promise.id];
  // Written out of order: the instants decide, never the order of the lines.
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: at("16"),
      icon: "tools",
      kind: "matter-icon",
      schemaVersion: 1,
      steps,
    },
    {
      at: at("13"),
      goal: "Gran wears it again",
      kind: "matter-direction",
      schemaVersion: 1,
      steps,
    },
    {
      at: at("15"),
      important: true,
      kind: "matter-important",
      schemaVersion: 1,
      steps,
    },
    { at: at("14"), icon: null, kind: "matter-icon", schemaVersion: 1, steps },
    {
      at: at("17"),
      important: false,
      kind: "matter-important",
      schemaVersion: 1,
      steps,
    },
    {
      at: at("18"),
      kind: "matter-project",
      project: "watches",
      schemaVersion: 1,
      steps,
    },
  ]);
  const pins = readMatterPins();
  expect(pins.directions.map((d) => [d.by, d.goal, d.nextStep?.text])).toEqual([
    ["owner", "Gran wears it again", undefined],
  ]);
  expect(pins.important.map((p) => p.important)).toEqual([true, false]);
  expect(pins.icons.map((p) => p.icon)).toEqual(["tools", null]);
  expect(pins.projects.map((p) => p.project)).toEqual(["watches"]);
  const v = bookOf(pins.important, { ...pins, id: "matter_bbbbbbbbbbbb" });
  expect(v?.goal).toMatchObject({ by: "owner", text: "Gran wears it again" });
  expect(v?.important).toBe(false);
  expect(v?.ownerIcon).toBe("tools");
  expect(v?.projects).toEqual(["watches"]);
});

// #743's confirm round: the matter's id stored with a pin breaks a tie only, never outweighs its steps.
test("a pin goes to the matter holding the most of its steps; its stored matter id only breaks a tie", () => {
  const picked = {
    at: "2026-10-13T09:00:00.000Z",
    icon: "paper" as const,
    matter: "matter_aaaaaaaaaaaa",
    steps: ["ep_000000000001", "obs_000000000001", "obs_000000000002"],
  };
  const iconsOf = (book: { id: string; steps: { ref: string }[] }[]) =>
    chosenIconsOf(matterFinderOf(book), [picked]);
  const steps = (...refs: string[]) => refs.map((ref) => ({ ref }));
  // A re-group left the episode in the picked matter and both observations in another: the steps win.
  expect([
    ...iconsOf([
      { id: "matter_aaaaaaaaaaaa", steps: steps("ep_000000000001") },
      {
        id: "matter_bbbbbbbbbbbb",
        steps: steps("obs_000000000001", "obs_000000000002"),
      },
    ]),
  ]).toEqual([["matter_bbbbbbbbbbbb", "paper"]]);
  // As many of its steps each: the one picked, though it is the bigger.
  expect([
    ...iconsOf([
      { id: "matter_bbbbbbbbbbbb", steps: steps("ep_000000000001") },
      {
        id: "matter_aaaaaaaaaaaa",
        steps: steps("ep_000000000001", "obs_000000000009"),
      },
    ]),
  ]).toEqual([["matter_aaaaaaaaaaaa", "paper"]]);
});

const step = (ref: string, at: string, over: Partial<MatterStepNow> = {}) =>
  ({
    at,
    day: at.slice(0, 10),
    kind: "to_do",
    quote: "",
    ref,
    text: "",
    ...over,
  }) as MatterStepNow;

test("a closed matter ends when its last step ended, or with its last step when done by quiet; open ones have no end", () => {
  const done = step("a", "2026-10-01T10:00:00.000Z", {
    ending: { at: "2026-10-03T10:00:00.000Z", by: "todo_item" },
  });
  const later = step("b", "2026-10-04T10:00:00.000Z", { kind: "episode" });
  const closed = { open: false, openSteps: [], status: "done" as const };
  expect(matterEndOf({ ...closed, steps: [done, later] })).toEqual({
    at: "2026-10-03T10:00:00.000Z",
    outcome: "done",
  });
  expect(matterEndOf({ ...closed, steps: [later] })).toEqual({
    at: "2026-10-04T10:00:00.000Z",
    outcome: "done",
  });
  expect(
    matterEndOf({ ...closed, open: true, status: "moving", steps: [later] })
  ).toBeUndefined();
  // Read over by Life with a step still open: it ends at its last step.
  const open = step("c", "2026-10-02T10:00:00.000Z");
  expect(
    matterEndOf({
      ...closed,
      openSteps: [open],
      status: "probably_done",
      steps: [done, open, later],
    })
  ).toEqual({ at: "2026-10-04T10:00:00.000Z", outcome: "probably_done" });
});

// Regression case closed-matters-invalid-date: a closed matter with no step left and no close instant has no `at`, never "",
// which the closed list's sort read as a date and threw on.
test("closed-matters-invalid-date: a closed matter with nothing to date it has no end instant", () => {
  const end = matterEndOf({
    open: false,
    openSteps: [],
    status: "done",
    steps: [],
  });
  expect(end).toEqual({ outcome: "done" });
  expect(() => new Date(end?.at ?? 0).toISOString()).not.toThrow();
});

test("his Later on a new matter check, from before its line named a matter, holds the matter it was folded into", () => {
  const folded = new Map([["matter_aaaaaaaaaaaa", "matter_bbbbbbbbbbbb"]]);
  const matterNow = <T extends string | undefined>(id: T) =>
    (folded.get(id ?? "") ?? id) as T;
  expect(laterMatterOf("matter_aaaaaaaaaaaa", matterNow)).toBe(
    "matter_bbbbbbbbbbbb"
  );
  expect(laterMatterOf("matter_cccccccccccc", matterNow)).toBe(
    "matter_cccccccccccc"
  );
});
