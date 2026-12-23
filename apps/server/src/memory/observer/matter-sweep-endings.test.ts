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
const readers: ObserverReaders = {
  appointments: () => Promise.resolve(unavailable({ kind: "appointments" })),
  openSteps: () => Promise.resolve(new Map()),
  payments: (req) => Promise.resolve(unavailable(req)),
  projects: () => Promise.resolve([]),
  search: (req) => Promise.resolve(unavailable(req)),
  source: ({ ref }) =>
    Promise.resolve(
      [RAISED, CLUE].flatMap((r) =>
        r.ref === ref ? [{ text: r.quote }] : []
      )[0]
    ),
  unit: (req) => Promise.resolve(unavailable(req)),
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

/** A log holding one matter, swept night after night. */
const nightsOf = (over: Partial<MatterSeed> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "life-endings-"));
  dirs.push(dir);
  const file = join(dir, "matter-log.jsonl");
  seedMatterEvents([seedOf(over)], file);
  return {
    now: () => {
      const m = readMatterById(ID, NO_DELETIONS, file);
      if (!m) {
        throw new Error("missing fixture matter");
      }
      return m;
    },
    /** The night `n` days after `NOW`: how many looks it made, each answering `turn`. */
    night: async (n: number, turn: object = { actions: [] }) => {
      let calls = 0;
      await sweepMatters({
        ask: () => {
          calls += 1;
          return Promise.resolve(turn);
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
const nextMove = (source: typeof RAISED) => ({
  actions: [
    {
      action: "revise",
      id: ID,
      nextLook: "2026-12-24T09:00:00.000Z",
      nextStep: { kind: "do", text: "Ask Sam about the shelf" },
      sources: [source],
    },
  ],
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

  it("sweep-none-comes-back: judged optional and kept, or answered unusably, it is looked at again in a week", async () => {
    for (const turn of [
      { actions: [] },
      { actions: [{ action: "nonsense" }] },
    ]) {
      const m = nightsOf();
      await m.night(0, { actions: [], followedFor: "none" });
      expect([
        await m.night(1, turn),
        await m.night(2, turn),
        await m.night(8, turn),
      ]).toEqual([1, 0, 1]);
      expect(m.now().lifecycle).toBe("open");
    }
  });

  it("sweep-none-raised: judged again as one of the four, it is not dropped by that answer, even on a new line", async () => {
    const m = nightsOf({ followedFor: "none" });
    await m.night(0, { ...drop, followedFor: "legal" });
    expect(m.now()).toMatchObject({ followedFor: "legal", lifecycle: "open" });
  });

  it("sweep-asked-is-never-none: what he asked for, himself or through an agent, is judged asked, never optional", async () => {
    const revised = {
      actions: [
        { action: "revise", followedFor: "none", id: ID, sources: [RAISED] },
      ],
    };
    for (const origin of ["ask", "agent"] as const) {
      for (const turn of [{ actions: [], followedFor: "none" }, revised]) {
        const m = nightsOf({ origin });
        await m.night(0, turn);
        expect(m.now().followedFor).toBe("asked");
      }
    }
    const inferred = nightsOf();
    await inferred.night(0, revised);
    expect(inferred.now().followedFor).toBe("none");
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
      await m.night(7, { actions: [], followedFor: "asked" }),
    ]).toEqual([1, 0, 1]);
    expect(m.now().followedFor).toBe("asked");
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
    for (const kind of ["asked", "instruction", "none", undefined] as const) {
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
