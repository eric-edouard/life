import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DAY } from "../../core/clock";
import type { MatterFollowedFor } from "../../records/matter-event";
import type { MatterSeed } from "../../test-data/test-matters";
import {
  gateMatterFixture,
  seedMatterEvents,
} from "../../test-data/test-matters";
import { NO_DELETIONS } from "../corrections/deletions";
import { readMatterById } from "../matters/matter-index-reads";
import { appendMatterEvents } from "../matters/matter-writer";
import { observeMatter } from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";
import { unavailable } from "./matter-reread";
import { dueMatters, sweepMatters } from "./matter-sweep";

// The night's look leaves nothing stuck and lets optional matters go (plan 2026-12-22-quiet-attention, PR 3). Made-up chats.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const ID = "matter_0000000e0001";
const NOW = new Date("2026-12-20T03:00:00Z");
const RAISED = {
  at: "2026-12-01T09:00:00Z",
  channel: "whatsapp",
  quote: "Can you look at the shelf?",
  ref: "msg:whatsapp|e1",
};
const CLUE = {
  at: "2026-12-05T09:00:00Z",
  channel: "whatsapp",
  quote: "I think that is sorted",
  ref: "msg:whatsapp|e2",
};
/** Two spoken turns; the first one's stored quote runs over both. */
const turnOf = (n: number, text: string) => ({
  at: `2026-12-01T09:00:0${n}.000Z`,
  ref: `00000000-0000-4000-8000-000000000001:${n}@2026-12-01T09:00:0${n}.000Z`,
  text,
});
const TURNS = [
  turnOf(1, "The shelf needs fixing"),
  turnOf(2, "before your sister comes over"),
];
const ACROSS = {
  at: TURNS[0]?.at ?? "",
  channel: "voice",
  quote: TURNS.map((t) => t.text).join(" "),
  ref: TURNS[0]?.ref ?? "",
};
const readers: ObserverReaders = {
  appointments: () => Promise.resolve(unavailable({ kind: "appointments" })),
  openSteps: () => Promise.resolve(new Map()),
  payments: (req) => Promise.resolve(unavailable(req)),
  projects: () => Promise.resolve([]),
  search: (req) => Promise.resolve(unavailable(req)),
  source: ({ ref }) =>
    Promise.resolve(
      [...[RAISED, CLUE].map((r) => ({ ...r, text: r.quote })), ...TURNS]
        .filter((r) => r.ref === ref)
        .map(({ text }) => ({ text }))[0]
    ),
  turnsNear: () => Promise.resolve(TURNS),
  unit: (req) =>
    Promise.resolve({
      fresh: {
        [CLUE.ref]: { text: CLUE.quote },
        ...Object.fromEntries(TURNS.map(({ ref, text }) => [ref, { text }])),
      },
      payload: CLUE.quote,
      request: req,
      status: "ok",
    }),
};

const seedOf = (over: Partial<MatterSeed> = {}): MatterSeed => ({
  at: "2026-12-01T10:00:00Z",
  goal: "The shelf is fixed",
  id: ID,
  origin: "inferred",
  primary: RAISED,
  steps: [{ kind: "to_do", ref: RAISED.ref }],
  title: "Fix the shelf",
  ...over,
});

/** A log holding one matter (and any `others`), swept night after night. */
const nightsOf = (
  over: Partial<MatterSeed> = {},
  others: readonly MatterSeed[] = []
) => {
  const dir = mkdtempSync(join(tmpdir(), "life-endings-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  seedMatterEvents([seedOf(over), ...others], file);
  return {
    file,
    now: (id = ID) => {
      const m = readMatterById(id, NO_DELETIONS, file);
      if (!m) {
        throw new Error("missing fixture matter");
      }
      return m;
    },
    /** The night `n` days after `NOW`: how many looks it made, each answering `turn`. */
    night: async (
      n: number,
      turn: object | Error | ((round: number) => object) = { actions: [] }
    ) => {
      let calls = 0;
      await sweepMatters({
        ask: (_, round) => {
          calls += round === 1 ? 1 : 0;
          if (turn instanceof Error) {
            return Promise.reject(turn);
          }
          return Promise.resolve(
            typeof turn === "function" ? turn(round) : turn
          );
        },
        file,
        mayStart: () => Promise.resolve(true),
        now: new Date(NOW.getTime() + n * DAY),
        readers,
        refOf: (r) => r,
      });
      return calls;
    },
  };
};
const watchUntil = (until: string): MatterSeed["watch"] => ({
  ends: false,
  expects: "Sam confirms the shelf",
  triggers: [{ person: "person:test-sam" }],
  until,
});
const drop = {
  actions: [{ action: "close", ending: "dropped", id: ID, refs: [CLUE] }],
};
const dropOnRaisingLine = {
  actions: [{ action: "close", ending: "dropped", id: ID, refs: [RAISED] }],
};
/** A next step, with no look of its own. */
const withoutLook = (source: typeof RAISED) => ({
  action: "revise",
  id: ID,
  nextStep: { kind: "do", text: "Ask Sam about the shelf" },
  sources: [source],
});
const nextMove = (source: typeof RAISED) => ({
  actions: [{ ...withoutLook(source), nextLook: "2026-12-24T09:00:00.000Z" }],
});
const askHim = {
  actions: [{ action: "closing", ask: true, id: ID, refs: [CLUE] }],
};

describe("nothing stuck", () => {
  it("sweep-held-without-look-due: a held matter with no next look is looked at, then rests a week", async () => {
    const m = nightsOf({ closingRefs: [CLUE], followedFor: "money" });
    expect(await m.night(0)).toBe(1);
    expect(m.now().lifecycle).toBe("closing");
    expect([await m.night(1), await m.night(6), await m.night(7)]).toEqual([
      0, 0, 1,
    ]);
  });

  it("sweep-passed-until-looked-once: a passed wait is looked at once, and a new wait's date again", async () => {
    const m = nightsOf({
      followedFor: "money",
      watch: watchUntil("2026-12-19T09:00:00Z"),
    });
    expect([await m.night(0), await m.night(1), await m.night(9)]).toEqual([
      1, 0, 0,
    ]);
    expect(m.now().watch?.until).toBe("2026-12-19T09:00:00Z");

    // Life's own waits: one of his (a seed's) is never Life's to change.
    const again = nightsOf({
      followedFor: "money",
      nextLook: "2026-12-19T09:00:00Z",
    });
    const waitAgain = (until: string) => ({
      actions: [
        {
          action: "revise",
          id: ID,
          sources: [RAISED],
          watch: watchUntil(until),
        },
      ],
    });
    await again.night(0, waitAgain("2026-12-24T09:00:00Z"));
    expect([
      await again.night(1),
      await again.night(5, waitAgain("2026-12-28T09:00:00Z")),
      await again.night(6),
      await again.night(9),
    ]).toEqual([0, 1, 0, 1]);
  });

  it("sweep-passed-until-looked-once: a wait still ahead is not looked at", async () => {
    const m = nightsOf({
      followedFor: "money",
      watch: watchUntil("2026-12-30T09:00:00Z"),
    });
    expect([await m.night(0), await m.night(11)]).toEqual([0, 1]);
  });

  it("sweep-unusable-answer-retried-once: an answer Life can't use is asked again the next night only", async () => {
    const m = nightsOf({
      followedFor: "money",
      nextLook: "2026-12-19T09:00:00Z",
    });
    const unusable = { actions: [{ action: "nonsense" }] };
    expect([
      await m.night(0, unusable),
      await m.night(1, unusable),
      await m.night(2, unusable),
      await m.night(7, unusable),
      await m.night(8, unusable),
    ]).toEqual([1, 1, 0, 0, 1]);
  });

  it("sweep-refused-write-comes-back: a passed wait answered only with a next step and a next look keeps both", async () => {
    const m = nightsOf({
      followedFor: "money",
      watch: watchUntil("2026-12-19T09:00:00Z"),
    });
    await m.night(0, nextMove(RAISED));
    expect(m.now()).toMatchObject({
      nextLook: "2026-12-24T09:00:00.000Z",
      nextStep: { text: "Ask Sam about the shelf" },
    });
    expect([await m.night(1), await m.night(5)]).toEqual([0, 1]);
  });

  it("sweep-refused-write-comes-back: a write the writer refused is asked again once, then in a week", async () => {
    // Its one source can't be read any more, so nothing raw holds the write.
    const gone = { ...RAISED, ref: "msg:whatsapp|gone" };
    const m = nightsOf({
      followedFor: "money",
      primary: gone,
      watch: watchUntil("2026-12-19T09:00:00Z"),
    });
    const answer = nextMove(gone);
    expect([
      await m.night(0, answer),
      await m.night(1, answer),
      await m.night(2, answer),
      await m.night(8, answer),
    ]).toEqual([1, 1, 0, 1]);
    expect(m.now().nextStep).toBeUndefined();
  });

  describe("sweep-part-unusable: a passed wait is not cleared by an answer Life could use only in part, or not at all", () => {
    const passed = {
      followedFor: "money",
      watch: watchUntil("2026-12-19T09:00:00Z"),
    } as const;
    const nonsense = { action: "nonsense" };
    const isBackTomorrow = async (
      m: ReturnType<typeof nightsOf>,
      turn: object
    ) => {
      await m.night(0, turn);
      return m.now().nextLook === "2026-12-21T03:00:00.000Z";
    };

    it("a last round that still asks to read, or an empty answer", async () => {
      const stillAsks = { need: [{ kind: "appointments" }] };
      for (const beside of [{}, { actions: [] }, { followedFor: "money" }]) {
        expect(
          await isBackTomorrow(nightsOf(passed), { ...stillAsks, ...beside })
        ).toBe(true);
      }
      expect(await isBackTomorrow(nightsOf(passed), {})).toBe(true);
      // No action at all is an answer.
      const m = nightsOf(passed);
      expect(await isBackTomorrow(m, { actions: [] })).toBe(false);
      expect(await m.night(9)).toBe(0);
    });

    it("a rejected action beside a write on another matter", async () => {
      const other = seedOf({
        followedFor: "money",
        id: "matter_0000000e0002",
        nextLook: "2026-12-19T09:00:00Z",
      });
      const m = nightsOf(passed, [other]);
      const [write] = nextMove(RAISED).actions;
      const turn = { actions: [{ ...write, id: other.id }, nonsense] };
      expect(await isBackTomorrow(m, turn)).toBe(true);
      expect(m.now(other.id).nextStep?.text).toBe("Ask Sam about the shelf");
    });

    it("a rejected action beside a write on the same matter", async () => {
      const m = nightsOf(passed);
      // The look it set stands, and an empty answer the next night can't clear it.
      await m.night(0, { actions: [...nextMove(RAISED).actions, nonsense] });
      expect(await m.night(1, { actions: [] })).toBe(0);
      expect(m.now()).toMatchObject({
        nextLook: "2026-12-24T09:00:00.000Z",
        nextStep: { text: "Ask Sam about the shelf" },
      });
    });

    it("a step he reopened, which Life may not end, beside a write that went in", async () => {
      const m = nightsOf({
        ...passed,
        steps: [
          { kind: "to_do", ref: RAISED.ref },
          { kind: "to_do", ref: CLUE.ref },
        ],
      });
      const step = m.now().steps[0]?.id ?? "";
      const his = {
        at: "2026-12-10T09:00:00Z",
        by: "owner",
        matterId: ID,
      } as const;
      expect(
        appendMatterEvents(
          [
            { ...his, ending: "done", kind: "step_ended", refs: [], step },
            { ...his, kind: "step_reopened", step },
          ],
          { d: NO_DELETIONS, file: m.file }
        ).refused
      ).toEqual([]);
      const write = withoutLook(CLUE);
      const ends = [{ ending: "done", kind: "to_do", ref: RAISED.ref }];
      expect(
        await isBackTomorrow(m, { actions: [{ ...write, steps: ends }] })
      ).toBe(true);
      expect(m.now().nextStep?.text).toBe("Ask Sam about the shelf");
      expect(m.now().steps[0]?.ending).toBeUndefined();
    });
  });

  it("sweep-look-keeps-later-date: a look made for another reason keeps the look still ahead", async () => {
    const m = nightsOf({ nextLook: "2027-01-05T09:00:00Z" });
    await m.night(0, { actions: [], followedFor: "health" });
    expect(m.now()).toMatchObject({
      followedFor: "health",
      nextLook: "2027-01-05T09:00:00Z",
    });
  });
});

describe("why it is followed", () => {
  it("sweep-judges-then-lets-go: judged optional one night, let go the next, never in one look", async () => {
    const m = nightsOf();
    expect(
      await m.night(0, { ...dropOnRaisingLine, followedFor: "none" })
    ).toBe(1);
    expect(m.now()).toMatchObject({ followedFor: "none", lifecycle: "open" });
    expect(await m.night(1, dropOnRaisingLine)).toBe(1);
    expect(m.now().closed?.ending).toBe("dropped");
  });

  it("sweep-judges-then-lets-go: a second line it already cites lets nothing go in the look that judges it", async () => {
    const dropStep = {
      actions: [
        {
          action: "revise",
          id: ID,
          sources: [CLUE],
          steps: [{ ending: "dropped", kind: "to_do", ref: RAISED.ref }],
        },
      ],
    };
    for (const turn of [drop, dropStep]) {
      const m = nightsOf({ sources: [RAISED, CLUE] });
      await m.night(0, { ...turn, followedFor: "none" });
      expect(m.now()).toMatchObject({ followedFor: "none", lifecycle: "open" });
      expect(m.now().steps[0]?.ending).toBeUndefined();
      await m.night(1, turn);
      expect(m.now().lifecycle).toBe("closed");

      // Nor does it prove one of the four over: only a line it did not have does.
      const money = nightsOf({
        followedFor: "money",
        nextLook: "2026-12-19T09:00:00Z",
        sources: [RAISED, CLUE],
      });
      await money.night(0, turn);
      expect(money.now().lifecycle).toBe("open");
      expect(money.now().steps[0]?.ending).toBeUndefined();
    }
  });

  it("sweep-judges-then-lets-go: a line only a step cites proves nothing either, until the look opens its unit", async () => {
    const stepped: Partial<MatterSeed> = {
      followedFor: "money",
      nextLook: "2026-12-19T09:00:00Z",
      steps: [{ kind: "to_do", ref: CLUE.ref }],
    };
    const m = nightsOf(stepped);
    await m.night(0, drop);
    expect(m.now().lifecycle).toBe("open");
    const read = nightsOf(stepped);
    await read.night(0, {
      ...drop,
      need: [{ kind: "unit", unitId: "unit_000000000001" }],
    });
    expect(read.now().closed?.ending).toBe("dropped");
  });

  it("sweep-judges-then-lets-go: a turn beside a line it already cites, found only by that line's own quote, proves nothing until the look reads it", async () => {
    const seed: Partial<MatterSeed> = {
      followedFor: "money",
      nextLook: "2026-12-19T09:00:00Z",
      primary: ACROSS,
      steps: [{ kind: "to_do", ref: ACROSS.ref }],
    };
    const close = {
      actions: [{ action: "close", ending: "dropped", id: ID, refs: [ACROSS] }],
    };
    const m = nightsOf(seed);
    await m.night(0, close);
    expect(m.now().lifecycle).toBe("open");
    const read = nightsOf(seed);
    await read.night(0, {
      ...close,
      need: [{ kind: "unit", unitId: "unit_000000000001" }],
    });
    expect(read.now().closed?.ending).toBe("dropped");
  });

  it("sweep-none-snoozed: one with no step isn't closed as quiet before the snooze ends", async () => {
    const m = nightsOf({
      followedFor: "none",
      snoozedUntil: "2027-01-05T09:00:00Z",
      steps: [],
    });
    await m.night(0);
    expect(m.now().lifecycle).toBe("open");
  });

  it("sweep-none-snoozed: one he snoozed waits until the snooze ends", async () => {
    const m = nightsOf({
      followedFor: "none",
      snoozedUntil: "2027-01-05T09:00:00Z",
    });
    expect([await m.night(0), await m.night(10), await m.night(17)]).toEqual([
      0, 0, 1,
    ]);
  });

  it("sweep-mark-is-no-activity: a weekly look never keeps an optional matter with no step from closing as quiet", async () => {
    const m = nightsOf({
      at: "2026-12-14T10:00:00Z",
      followedFor: "none",
      steps: [],
    });
    await m.night(0);
    expect(m.now()).toMatchObject({
      lastEventAt: "2026-12-14T10:00:00Z",
      lifecycle: "open",
      lookedAt: NOW.toISOString(),
    });
    await m.night(5);
    expect(m.now().closed?.ending).toBe("done");
  });

  it("sweep-mark-is-no-activity: an ask look is still made once", async () => {
    const m = nightsOf({
      delivery: "offer",
      followedFor: "money",
      steps: [{ due: "2026-12-22", kind: "to_do", ref: RAISED.ref }],
    });
    expect([await m.night(0), await m.night(1), await m.night(2)]).toEqual([
      1, 0, 0,
    ]);
  });

  it("sweep-none-comes-back: judged optional and kept, or answered unusably, it is looked at again in a week", async () => {
    for (const [turn, expected] of [
      [{ actions: [] }, [1, 0, 1, 0]],
      [{ actions: [{ action: "nonsense" }] }, [1, 1, 0, 1]],
    ] as const) {
      const m = nightsOf();
      await m.night(0, { actions: [], followedFor: "none" });
      expect([
        await m.night(1, turn),
        await m.night(2, turn),
        await m.night(8, turn),
        await m.night(9, turn),
      ]).toEqual([...expected]);
      expect(m.now().lifecycle).toBe("open");
    }
  });

  it("sweep-none-raised: judged again as one of the four, it is not dropped by that answer, even on a new line", async () => {
    const m = nightsOf({ followedFor: "none" });
    await m.night(0, { ...drop, followedFor: "legal" });
    expect(m.now()).toMatchObject({ followedFor: "legal", lifecycle: "open" });
  });

  it("sweep-instruction-raised: one followed for an instruction is stored as legal once a look says so, and not dropped by that answer", async () => {
    for (const actions of [[], dropOnRaisingLine.actions]) {
      const m = nightsOf({
        followedFor: "instruction",
        nextLook: "2026-12-19T09:00:00Z",
      });
      await m.night(0, { actions, followedFor: "legal" });
      expect(m.now()).toMatchObject({
        followedFor: "legal",
        lifecycle: "open",
      });
    }
  });

  it("sweep-asked-is-never-none: what he asked for, himself or through an agent, is never judged optional, nor looked at forever for a reason", async () => {
    const revised = {
      actions: [
        { action: "revise", followedFor: "none", id: ID, sources: [RAISED] },
      ],
    };
    for (const origin of ["ask", "agent"] as const) {
      for (const turn of [{ actions: [], followedFor: "none" }, revised]) {
        const m = nightsOf({ origin });
        await m.night(0, turn);
        expect(m.now().followedFor).toBeUndefined();
        expect([await m.night(1), await m.night(8)]).toEqual([0, 0]);
      }
      const m = nightsOf({ origin });
      await m.night(0, { actions: [], followedFor: "money" });
      expect(m.now().followedFor).toBe("money");
    }
    const inferred = nightsOf();
    await inferred.night(0, revised);
    expect(inferred.now().followedFor).toBe("none");
  });

  it("sweep-owner-step-stays-asked: a matter the owner step look opened with no reason is never judged optional or an instruction, nor looked at forever for a reason", async () => {
    const asked = { matterKey: "owner-step:obs_h" };
    const own = (over: object) => ({
      actions: [{ action: "revise", id: ID, sources: [RAISED], ...over }],
    });
    for (const turn of [
      { actions: [], followedFor: "none" },
      { actions: [], followedFor: "instruction", instruction: "ins_1" },
      own({ followedFor: "none" }),
      own({ followedFor: "instruction", instruction: "ins_1" }),
      // Nor by a new key first.
      own({ followedFor: "none", matterKey: "shelf" }),
    ]) {
      const m = nightsOf(asked);
      expect(await m.night(0, turn)).toBe(1);
      expect([await m.night(1), await m.night(8)]).toEqual([0, 0]);
      expect(m.now()).toMatchObject({ ...asked, lifecycle: "open" });
      expect(m.now().followedFor).toBeUndefined();
    }
    const m = nightsOf(asked);
    await m.night(0, { actions: [], followedFor: "health" });
    expect(m.now().followedFor).toBe("health");
  });

  it("sweep-owner-step-can-end: protected as asked, it still closes on proof, and only on proof", async () => {
    for (const ending of ["done", "dropped"]) {
      const m = nightsOf({ matterKey: "owner-step:obs_h" });
      const close = (ref: typeof RAISED) => ({
        actions: [{ action: "close", ending, id: ID, refs: [ref] }],
      });
      await m.night(0, close(RAISED));
      expect(m.now().lifecycle).toBe("open");
      const proven = nightsOf({ matterKey: "owner-step:obs_h" });
      await proven.night(0, close(CLUE));
      expect(proven.now()).toMatchObject({
        closed: { ending },
        lifecycle: "closed",
      });
    }
  });

  it("sweep-judges-then-lets-go: judged one of the four, it stays and is not looked at again", async () => {
    const m = nightsOf();
    await m.night(0, { actions: [], followedFor: "legal" });
    expect(await m.night(1, dropOnRaisingLine)).toBe(0);
    expect(m.now()).toMatchObject({ followedFor: "legal", lifecycle: "open" });
  });

  it("sweep-judges-then-lets-go: a reason already judged is never replaced by a look", async () => {
    const m = nightsOf({
      followedFor: "promise",
      nextLook: "2026-12-19T09:00:00Z",
    });
    await m.night(0, { actions: [], followedFor: "none" });
    expect(m.now().followedFor).toBe("promise");
  });

  it("sweep-unjudged-rests: an answer without a reason is asked again in a week, and a bad one costs only itself", async () => {
    const m = nightsOf();
    expect([
      await m.night(0, { actions: [], followedFor: "leisure" }),
      await m.night(1),
      await m.night(7, { actions: [], followedFor: "health" }),
    ]).toEqual([1, 0, 1]);
    expect(m.now().followedFor).toBe("health");
  });

  it("sweep-instruction-needs-its-line: a look says instruction only for a reply owed, or naming one it was shown", async () => {
    const turn = {
      actions: [],
      followedFor: "instruction",
      instruction: "ins_0000000000aa",
    };
    const m = nightsOf();
    expect([await m.night(0, turn), await m.night(1, turn)]).toEqual([1, 1]);
    expect(await m.night(2, turn)).toBe(0);
    expect(m.now().followedFor).toBeUndefined();
    const reply = nightsOf({ matterKey: "reply:whatsapp:chat-1" });
    await reply.night(0, { actions: [], followedFor: "instruction" });
    expect(reply.now().followedFor).toBe("instruction");
  });

  it("sweep-second-ask: a refused part put right the same night needs no retry, and one look makes at most five calls", async () => {
    const seed = {
      followedFor: "money",
      nextLook: "2026-12-19T09:00:00Z",
    } as const;
    const bad = { action: "nonsense" };
    const m = nightsOf(seed);
    await m.night(0, (round) => ({
      actions: [round === 1 ? bad : { ...withoutLook(RAISED), part: "p1" }],
    }));
    expect(m.now().nextStep?.text).toBe("Ask Sam about the shelf");
    expect(await m.night(1)).toBe(0);

    let calls = 0;
    const need = [{ kind: "appointments" }];
    const never = nightsOf(seed);
    await never.night(0, (round) => {
      calls = round;
      return { actions: [bad], need };
    });
    expect(calls).toBe(5);
    expect(await never.night(1, { actions: [bad] })).toBe(1);
    expect(await never.night(2)).toBe(0);
  });

  it("sweep-second-ask: a drop refused for being judged the same night is not asked about again", async () => {
    let calls = 0;
    const m = nightsOf();
    await m.night(0, (round) => {
      calls = round;
      return { ...dropOnRaisingLine, followedFor: "none" };
    });
    expect(calls).toBe(1);
  });

  it("sweep-second-ask: a second answer that raises it to one of the four takes back the first one's drop", async () => {
    const end = { ending: "dropped", kind: "to_do", ref: RAISED.ref };
    for (const letGo of [
      dropOnRaisingLine.actions[0],
      { action: "revise", id: ID, sources: [RAISED], steps: [end] },
    ]) {
      const m = nightsOf({
        followedFor: "none",
        nextLook: "2026-12-19T09:00:00Z",
      });
      await m.night(0, (round) =>
        round === 1
          ? { actions: [letGo, { action: "nonsense" }] }
          : { actions: [], followedFor: "legal" }
      );
      expect(m.now()).toMatchObject({
        followedFor: "legal",
        lifecycle: "open",
      });
      expect(m.now().steps[0]?.ending).toBeUndefined();
    }
  });

  it("sweep-second-ask: a reason the second answer puts right needs no retry", async () => {
    const looksAfter = async (second: object) => {
      const m = nightsOf();
      await m.night(0, (round) =>
        round === 1
          ? {
              actions: [{ action: "nonsense" }],
              followedFor: "instruction",
              instruction: "ins_0000000000aa",
            }
          : { actions: [{ ...withoutLook(RAISED), part: "p1" }], ...second }
      );
      return [m.now().followedFor, await m.night(1)];
    };
    expect(await looksAfter({ followedFor: "health" })).toEqual(["health", 0]);
    expect(await looksAfter({})).toEqual([undefined, 1]);
  });

  it("sweep-judges-only-its-own: a look judges optional the matter it looks at, never another", async () => {
    const other = "matter_0000000e0002";
    const m = nightsOf({}, [seedOf({ at: "2026-12-19T10:00:00Z", id: other })]);
    const turn = {
      actions: [ID, other].map((id) => ({
        ...withoutLook(RAISED),
        followedFor: "none",
        id,
      })),
    };
    expect(await m.night(0, turn)).toBe(1);
    expect(m.now().followedFor).toBe("none");
    expect(m.now(other).nextStep?.text).toBe("Ask Sam about the shelf");
    expect(m.now(other).followedFor).toBeUndefined();
  });

  it("sweep-asked-for-shown: the look is told he asked for the matter, and only then", async () => {
    const shown: unknown[] = [];
    for (const origin of ["ask", "inferred"] as const) {
      await observeMatter(
        { items: [], matters: [gateMatterFixture(seedOf({ origin }))] },
        {
          ask: (payload) => {
            shown.push(payload);
            return Promise.resolve({ actions: [] });
          },
          now: NOW,
          readers,
        }
      );
    }
    expect(shown[0]).toMatchObject({ matters: [{ askedFor: true }] });
    expect(JSON.stringify(shown[1])).not.toContain("askedFor");
  });

  it("sweep-unjudged-within-cap: matters not judged yet fill the night after what is due, a seventh at a time", () => {
    const hex = (n: number) => `matter_${n.toString(16).padStart(12, "0")}`;
    const unjudged = Array.from({ length: 210 }, (_, i) =>
      gateMatterFixture(seedOf({ id: hex(i + 1) }))
    );
    const due = gateMatterFixture(
      seedOf({
        followedFor: "money",
        id: hex(999),
        nextLook: "2026-12-19T09:00:00Z",
      })
    );
    const tonight = dueMatters([...unjudged, due], {
      now: NOW,
      policyHashFor: () => "0".repeat(16),
    });
    expect(tonight[0]?.id).toBe(due.id);
    expect(tonight.length).toBe(31);
    // A held matter that is due comes before every open one only to be judged.
    const held = gateMatterFixture(
      seedOf({
        closingRefs: [CLUE],
        followedFor: "money",
        id: hex(998),
        nextLook: "2026-12-19T09:00:00Z",
      })
    );
    expect(
      dueMatters([...unjudged, held], {
        now: NOW,
        policyHashFor: () => "0".repeat(16),
      })[0]?.id
    ).toBe(held.id);
  });
});

describe("what he is asked", () => {
  const askedAs = async (
    followedFor: MatterFollowedFor | undefined,
    judged?: MatterFollowedFor
  ) => {
    const m = nightsOf({ followedFor, nextLook: "2026-12-19T09:00:00Z" });
    await m.night(0, { ...askHim, ...(judged && { followedFor: judged }) });
    expect(m.now().lifecycle).toBe("closing");
    return m.now().closingAskedAt !== undefined;
  };

  it("sweep-asks-only-the-four: money, legal, health or a promise is asked about, judged in the same look too", async () => {
    for (const kind of ["money", "legal", "health", "promise"] as const) {
      expect(await askedAs(kind)).toBe(true);
    }
    expect(await askedAs(undefined, "health")).toBe(true);
  });

  it("sweep-asks-only-the-four: anything else is held without asking", async () => {
    for (const kind of ["instruction", "none", undefined] as const) {
      expect(await askedAs(kind)).toBe(false);
    }
  });

  it("sweep-asks-only-the-four: proof still ends one of the four", async () => {
    const m = nightsOf({
      followedFor: "money",
      nextLook: "2026-12-19T09:00:00Z",
    });
    await m.night(0, drop);
    expect(m.now().closed?.ending).toBe("dropped");
  });
});

describe("sweep-next-look-table: whatever a look answers, the matter comes back, and never every night", () => {
  const settled = { nothing: { actions: [] }, refusedDrop: dropOnRaisingLine };
  const unsettled = {
    empty: {},
    half: { actions: [withoutLook(RAISED), { action: "nonsense" }] },
    refused: {
      actions: [withoutLook({ ...RAISED, ref: "msg:whatsapp|gone" })],
    },
    throws: new Error("model down"),
    unusable: { actions: [{ action: "nonsense" }] },
  };
  const passed = { watch: watchUntil("2026-12-19T09:00:00Z") };
  const ahead = { nextLook: "2026-12-26T09:00:00Z" };
  const snoozed = { snoozedUntil: "2026-12-26T09:00:00Z" };
  const money = { followedFor: "money" } as const;
  const none = { followedFor: "none" } as const;
  // The nights it is looked at when each look says: nothing to change, a drop on the line that raised it (refused, or let
  // go), or any answer Life can't use whole. Nothing to change is final only on a matter already judged and not held.
  const again = "0 1 8 9 16 17";
  const againAfter = "0 7 8 15 16";
  const weekly = "0 7 14";
  const table: [string, Partial<MatterSeed>, string, string, string][] = [
    ["not judged", {}, weekly, weekly, again],
    ["not judged, look ahead", ahead, weekly, weekly, againAfter],
    ["not judged, snoozed", snoozed, weekly, weekly, againAfter],
    ["none", none, weekly, "0", again],
    ["none, look ahead", { ...none, ...ahead }, weekly, "0", againAfter],
    ["none, snoozed", { ...none, ...snoozed }, "7 14", "7", "7 8 15 16"],
    ["instruction", { followedFor: "instruction", ...passed }, "0", "0", again],
    ["asked by him", { origin: "ask" }, "0", weekly, again],
    [
      "asked by him, wait passed",
      { origin: "ask", ...passed },
      "0",
      weekly,
      again,
    ],
    ["money", { ...money, ...passed }, "0", weekly, again],
    [
      "money, look ahead",
      { ...money, ...passed, ...ahead },
      "0 7",
      weekly,
      againAfter,
    ],
    [
      "money, snoozed",
      { ...money, ...passed, ...snoozed },
      "0 7",
      weekly,
      againAfter,
    ],
    [
      "money, new rules",
      { ...money, at: "2026-12-19T10:00:00Z" },
      "0",
      weekly,
      again,
    ],
    ["held", { ...money, closingRefs: [CLUE] }, weekly, weekly, again],
    [
      "held, wait passed",
      { ...money, ...passed, closingRefs: [CLUE] },
      weekly,
      weekly,
      again,
    ],
  ];
  for (const [name, seed, nothing, refusedDrop, bad] of table) {
    it(
      name,
      async () => {
        const looksOf = async (turn: object | Error) => {
          const m = nightsOf(seed);
          const looks: number[] = [];
          for (let n = 0; n < 18; n += 1) {
            // One night after the other, on one log.
            if ((await m.night(n, turn)) > 0) {
              looks.push(n);
            }
          }
          return looks.join(" ");
        };
        expect(await looksOf(settled.nothing)).toBe(nothing);
        expect(await looksOf(settled.refusedDrop)).toBe(refusedDrop);
        for (const [answer, turn] of Object.entries(unsettled)) {
          expect([answer, await looksOf(turn)]).toEqual([answer, bad]);
        }
      },
      60_000
    );
  }

  // A good look that itself picks the very date a retry would get.
  const tomorrow = {
    actions: [{ ...withoutLook(RAISED), nextLook: "2026-12-21T03:00:00.000Z" }],
  };
  const down = unsettled.throws;
  const { unusable } = unsettled;
  const due = { ...money, nextLook: "2026-12-19T09:00:00Z" };

  it("a good look, then two bad: the first bad one is retried, the second rests a week", async () => {
    for (const bad of [down, unusable]) {
      const m = nightsOf(due);
      const looks = [await m.night(0, tomorrow)];
      for (let n = 1; n < 12; n += 1) {
        looks.push(await m.night(n, bad));
      }
      expect(looks).toEqual([1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 0]);
    }
  });

  it("a retry that runs a night late and fails still rests a week", async () => {
    for (const bad of [down, unusable]) {
      const m = nightsOf(due);
      expect([
        await m.night(0, bad),
        await m.night(2.1, bad),
        await m.night(3.1, bad),
        await m.night(8.1, bad),
        await m.night(9.1, bad),
      ]).toEqual([1, 1, 0, 0, 1]);
    }
  });
});
