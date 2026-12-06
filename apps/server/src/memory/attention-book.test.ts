import { describe, expect, test } from "bun:test";
import type { AttentionMatter } from "../records/attention";
import { attentionBookOf, attentionMoveHiddenOf } from "./attention-book";
import { isAttentionMoveHidden } from "./attention-delivery";
import { sourceVersionsOf } from "./attention-state";
import { matterEndOf } from "./matter-end";
import type { MatterRecords } from "./matter-read";
import { threadPlanOf } from "./matter-thread";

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

const baseAttention = (
  over: Partial<AttentionMatter> = {}
): AttentionMatter => ({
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
  nextCheck: null,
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

describe("attentionBookOf", () => {
  test("projects synthetic event-key steps and preserves open/status", () => {
    const m = baseAttention();
    const book = attentionBookOf([m], baseRecords(), "2026-12-02");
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
    const m = baseAttention({
      steps: [
        { due: "2026-12-04", kind: "to_do", ref: "msg:whatsapp|m1" },
        { due: "2026-09-16", kind: "to_do", ref: "obs_000000000916" },
      ],
    });
    const [v] = attentionBookOf([m], baseRecords(), "2026-12-02");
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
    const m = baseAttention({
      sources: [
        ...baseAttention().sources,
        { ...read, sourceRef: "obs_00000000aaaa" },
      ],
      steps: [
        { due: "2026-12-04", kind: "to_do", ref: "msg:whatsapp|m1" },
        { due: "2026-11-06", kind: "to_do", ref: "obs_00000000aaaa" },
      ],
    });
    const [v] = attentionBookOf([m], baseRecords(), "2026-12-02");
    expect(v?.steps.map((s) => s.ref)).toEqual(["msg:whatsapp|m1"]);

    // Its only source an observation read away: no step at all, never the goal made a to-do.
    const only = baseAttention({
      sources: [{ ...read, sourceRef: "obs_00000000aaaa" }],
      steps: [{ due: "2026-11-06", kind: "to_do", ref: "obs_00000000aaaa" }],
    });
    const [w] = attentionBookOf([only], baseRecords(), "2026-12-02");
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
    const m = baseAttention({
      steps: [
        { ending: "done", kind: "to_do", ref: "obs_00000000cake" },
        { kind: "to_do", ref: "obs_000000000dress" },
      ],
    });
    const [v] = attentionBookOf([m], records, "2026-12-02");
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
      baseAttention({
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
    const [open] = attentionBookOf([matter()], records, "2026-12-02");
    expect([open?.owedTo, open?.waitingOn]).toEqual([
      ["person:p-two"],
      ["person:p-two"],
    ]);
    expect(open?.hasOwnOpenStep).toBe(true);
    const [ended] = attentionBookOf([matter("done")], records, "2026-12-02");
    expect(ended?.openSteps).toEqual([]);
    expect([ended?.owedTo, ended?.waitingOn]).toEqual([[], []]);
    expect(ended?.hasOwnOpenStep).toBe(false);
  });

  test("maps done, dismissed, probably_done and every step ended cleanly (case matter-open-after-steps-ended)", () => {
    const done = baseAttention({
      closedAt: "2026-12-02T08:00:00.000Z",
      id: "matter_222222222222",
      state: "done",
    });
    const prob = baseAttention({
      closedAt: "2026-12-02T09:00:00.000Z",
      closingRefs: ["msg:whatsapp|m2"],
      id: "matter_333333333333",
      state: "ending_unconfirmed",
    });
    // matter-open-after-steps-ended: a matter whose every step ended reads closed before its next look.
    const stepsEnded = (id: string, ending: "done" | "ending_unconfirmed") =>
      baseAttention({
        id,
        steps: [{ ending, kind: "to_do", ref: "msg:whatsapp|m1" }],
      });
    const book = attentionBookOf(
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
    const his = baseAttention(closed);
    const life = baseAttention({
      ...closed,
      closedBy: "life",
      id: "matter_555555555555",
    });
    const book = attentionBookOf([his, life], baseRecords(), "2026-12-02");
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

  test("important is his mark alone, never the observer's high impact", () => {
    const [v] = attentionBookOf(
      [baseAttention({ impact: "high" })],
      baseRecords(),
      "2026-12-02"
    );
    expect(v?.important).toBe(false);
  });

  test("owner pins override model goal, important, project, and icon", () => {
    const m = baseAttention({ impact: "high" });
    const rec = baseRecords();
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
        important: false,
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
    const [v] = attentionBookOf([m], rec, "2026-12-02");
    expect(v?.goal).toEqual({
      at: "2026-12-02T11:00:00.000Z",
      by: "owner",
      text: "Owner goal",
    });
    expect(v?.important).toBe(false);
    expect(v?.projects).toEqual(["custom-proj"]);
  });

  test("advancing m.at on non-content version does not clobber owner nextStep", () => {
    const m = baseAttention({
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
    const [v] = attentionBookOf([m], rec, "2026-12-03");
    expect(v?.nextStep?.by).toBe("owner");
    expect(v?.nextStep?.text).toBe("Owner edited next step");
  });

  test("synthetic msg: steps render in threadPlanOf instead of returning an empty thread", () => {
    const [v] = attentionBookOf([baseAttention()], baseRecords(), "2026-12-02");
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

describe("attentionMoveHiddenOf", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");

  test("hides private, uncertain, low impact, and active snooze; shows offered strong medium", () => {
    const visible = baseAttention({
      id: "matter_111111111111",
      notifiedAt: "2026-12-02T10:00:00.000Z",
      state: "offered",
    });
    const priv = baseAttention({
      delivery: "private",
      id: "matter_222222222222",
    });
    const uncertain = baseAttention({
      evidence: "uncertain",
      id: "matter_333333333333",
    });
    const low = baseAttention({ id: "matter_444444444444", impact: "low" });
    const snoozed = baseAttention({
      id: "matter_555555555555",
      snoozedUntil: "2026-12-03T09:00:00.000Z",
    });

    expect(isAttentionMoveHidden(visible, now)).toBe(false);
    const isHidden = attentionMoveHiddenOf(
      [visible, priv, uncertain, low, snoozed],
      now
    );
    expect(isHidden("matter_111111111111")).toBe(false);
    expect(isHidden("matter_222222222222")).toBe(true);
    expect(isHidden("matter_333333333333")).toBe(true);
    expect(isHidden("matter_444444444444")).toBe(true);
    expect(isHidden("matter_555555555555")).toBe(true);
    expect(isHidden("matter_999999999999")).toBe(false);
  });

  test("his Later with no time hides the move until something material changes", () => {
    const { sources } = baseAttention();
    const deferred = baseAttention({
      deferredAt: "2026-12-02T09:00:00.000Z",
      materialChange: "condition_changed",
      notifiedVersions: sourceVersionsOf(sources),
    });
    expect(isAttentionMoveHidden(deferred, now)).toBe(true);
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
    expect(isAttentionMoveHidden(changed, now)).toBe(false);
    expect(
      isAttentionMoveHidden({ ...changed, materialChange: "none" }, now)
    ).toBe(true);
  });
});

// Regression case closed-matters-invalid-date: a closed matter whose every step is no record now (its facts read
// again) kept no instant, and `read_matters` closed failed whole with "Invalid Date". It ends when it closed.
test("closed-matters-invalid-date: a closed matter with no step left ends when it closed", () => {
  const m = baseAttention({
    closedAt: "2026-12-03T08:00:00.000Z",
    sources: [],
    state: "done",
    steps: [{ kind: "to_do", ref: "obs_00000000bbbb" }],
  });
  const [v] = attentionBookOf([m], baseRecords(), "2026-12-05");
  expect(v?.steps).toEqual([]);
  expect(v && matterEndOf(v)).toEqual({
    at: "2026-12-03T08:00:00.000Z",
    outcome: "done",
  });
});
