import { afterEach, describe, expect, it, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import type { MatterFollowedFor } from "../../records/matter-event";
import { countReads, rowsFrom } from "../../test-data/read-counter";
import {
  gateMatterFixture,
  matterNowFixture,
  seedMatterEvents,
} from "../../test-data/test-matters";
import { NO_DELETIONS } from "../corrections/deletions";
import { askLookOf } from "../matters/matter-delivery";
import { readMatterById, readOpenMatters } from "../matters/matter-index-reads";
import { appendMatterEvent } from "../matters/matter-writer";
import { waitingIdsOf } from "../needs-owner/matter-list";
import type { ObserverAsk } from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";
import { unavailable } from "./matter-reread";
import {
  dueAtOf,
  dueMatters,
  MIN_SWEEP_MATTERS,
  quietSteplessClosuresOf,
  SWEEP_NIGHTS,
  sweepMatters,
} from "./matter-sweep";

const dirs: string[] = [];
const tempLog = () => {
  const dir = mkdtempSync(join(tmpdir(), "life-sweep-"));
  dirs.push(dir);
  return join(dir, "matter-log.jsonl");
};
afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const anytime = () => Promise.resolve(true);
const stubReaders = (over: Partial<ObserverReaders> = {}): ObserverReaders => ({
  appointments: () => Promise.resolve(unavailable({ kind: "appointments" })),
  openSteps: () => Promise.resolve(new Map()),
  payments: (req) => Promise.resolve(unavailable(req)),
  projects: () => Promise.resolve([]),
  search: (req) => Promise.resolve(unavailable(req)),
  source: () => Promise.resolve(undefined),
  turnsNear: () => Promise.resolve([]),
  unit: (req) => Promise.resolve(unavailable(req)),
  ...over,
});

// Regression case: quiet-matter-backs-off (#2398), sweep-update-on-stored-raw
test("quiet-matter-backs-off & sweep-update-on-stored-raw: clean no-op advances nextLook via back-off; failed look retries after 1 day", async () => {
  const file = tempLog();
  const now = new Date("2026-12-10T03:00:00Z");
  seedMatterEvents(
    [
      {
        at: "2026-12-01T10:00:00Z",
        goal: "Wait for landlord deposit",
        id: "matter_0000000000a1",
        nextLook: "2026-12-09T09:00:00Z",
        primary: {
          at: "2026-12-01T09:00:00Z",
          quote: "Return deposit",
          ref: "msg:whatsapp|m1",
        },
        steps: [{ kind: "to_do", ref: "msg:whatsapp|m1" }],
        title: "Landlord deposit",
      },
      {
        at: "2026-12-01T10:00:00Z",
        goal: "Check plumber quote",
        id: "matter_0000000000a2",
        nextLook: "2026-12-09T09:00:00Z",
        primary: {
          at: "2026-12-01T09:00:00Z",
          quote: "Plumber quote",
          ref: "msg:whatsapp|m2",
        },
        steps: [{ kind: "to_do", ref: "msg:whatsapp|m2" }],
        title: "Plumber quote",
      },
    ],
    file
  );
  const res = await sweepMatters({
    mayStart: anytime,
    ask: (payload) => {
      const [m] = z
        .object({ matters: z.array(z.object({ id: z.string() })) })
        .parse(payload).matters;
      if (m?.id === "matter_0000000000a2") {
        return Promise.reject(new Error("model down"));
      }
      return Promise.resolve({ actions: [] });
    },
    file,
    now,
    readers: stubReaders(),
    refOf: (r) => r,
  });
  expect(res.checked).toBe(2);
  expect(res.failed).toEqual(["matter_0000000000a2"]);
  const a1 = readMatterById("matter_0000000000a1", NO_DELETIONS, file);
  const a2 = readMatterById("matter_0000000000a2", NO_DELETIONS, file);
  // Clean no-op clears nextLook (no synthetic 14/30/90d recheck); failed look retries after 1 day.
  expect(a1?.nextLook).toBeNull();
  expect(a2?.nextLook).toBe("2026-12-11T03:00:00.000Z");
});

// Regression case: sweep-cap-drains-queue, look-1-asked-before-looked, observer-wait-only-due
test("sweep-cap-drains-queue & look-1-asked-before-looked: cap scales to drain within SWEEP_NIGHTS and askLookOf pulls due ahead of ask day", () => {
  const now = new Date("2026-12-10T03:00:00Z");
  const many = Array.from(
    { length: MIN_SWEEP_MATTERS * SWEEP_NIGHTS + 14 },
    (_, i) =>
      gateMatterFixture({
        at: "2026-12-01T10:00:00Z",
        id: `matter_${(i + 1).toString(16).padStart(12, "0")}`,
        nextLook: "2026-12-09T09:00:00Z",
      })
  );
  const selected = dueMatters(many, {
    now,
    policyHashFor: () => "0".repeat(16),
  });
  expect(selected.length).toBe(Math.ceil(many.length / SWEEP_NIGHTS));

  // look-1-asked-before-looked: an owed step due on 2026-12-12 pulls askLookOf ahead of ask day (unless move is hidden).
  const dueSoon = gateMatterFixture({
    at: "2026-12-01T10:00:00Z",
    delivery: "offer",
    evidence: "strong",
    id: "matter_00000000b001",
    impact: "high",
    nextLook: "2026-12-30T09:00:00Z",
    steps: [{ due: "2026-12-12", kind: "to_do", ref: "msg:whatsapp|due1" }],
  });
  expect(askLookOf(dueSoon)).toBeLessThanOrEqual(now.getTime());
  const hidden = gateMatterFixture({
    at: "2026-12-01T10:00:00Z",
    delivery: "private",
    evidence: "uncertain",
    id: "matter_00000000b002",
    impact: "low",
    nextLook: "2026-12-30T09:00:00Z",
    steps: [{ due: "2026-12-12", kind: "to_do", ref: "msg:whatsapp|due2" }],
  });
  expect(askLookOf(hidden)).toBeUndefined();
});

describe("owed asks", () => {
  it("waiting-and-sweep-share-due-look: the waiting list and the sweep read one owed-ask instant for the same matter and prefs", () => {
    const now = new Date("2026-12-10T03:00:00Z");
    const watch = {
      ends: false,
      expects: "The reply",
      since: "2026-12-01T10:00:00Z",
      triggers: [{ person: "person:p-one" }],
    };
    const matters = ["2026-12-12", "2027-02-01"].map((due, i) =>
      Object.assign(
        gateMatterFixture({
          at: "2026-12-01T10:00:00Z",
          delivery: "offer",
          evidence: "strong",
          id: `matter_00000000c00${i}`,
          impact: "high",
          nextLook: "2026-12-30T09:00:00Z",
          steps: [{ due, kind: "to_do", ref: `msg:whatsapp|due${i}` }],
        }),
        { watch }
      )
    );
    const waiting = waitingIdsOf(matters, now);
    expect(matters.map((m) => waiting.has(m.id))).toStrictEqual(
      matters.map((m) => dueAtOf(m, PREFERENCE_DEFAULTS) > now.getTime())
    );
    expect(waiting.size).toBe(1);
  });
});

// Regression case: quiet-stepless-auto-close (resolved §6 decision #2), held-check-from-new-source
test("quietSteplessClosuresOf auto-closes step-less matters quiet > 7 days", async () => {
  const now = new Date("2026-12-15T03:00:00Z");
  const quiet = gateMatterFixture({
    at: "2026-12-01T10:00:00Z",
    followedFor: "none",
    id: "matter_00000000c001",
    primary: { at: "2026-12-01T09:00:00Z", ref: "msg:whatsapp|q1" },
  });
  const recent = gateMatterFixture({
    at: "2026-12-12T10:00:00Z",
    followedFor: "none",
    id: "matter_00000000c002",
    primary: { at: "2026-12-12T09:00:00Z", ref: "msg:whatsapp|q2" },
  });
  const withStep = gateMatterFixture({
    at: "2026-12-01T10:00:00Z",
    followedFor: "none",
    id: "matter_00000000c003",
    steps: [{ kind: "to_do", ref: "msg:whatsapp|q3" }],
  });
  const closures = quietSteplessClosuresOf([quiet, recent, withStep], now);
  expect(closures.map((c) => c.matterId)).toEqual(["matter_00000000c001"]);
  expect(closures[0]).toMatchObject({
    by: "code",
    ending: "done",
    kind: "closed",
    why: "quiet",
  });

  // Auto-close persists cleanly through sweepMatters onto the event log.
  const file = tempLog();
  seedMatterEvents(
    [
      {
        at: "2026-12-01T10:00:00Z",
        followedFor: "none",
        id: "matter_00000000c001",
        primary: { at: "2026-12-01T09:00:00Z", ref: "msg:whatsapp|q1" },
      },
    ],
    file
  );
  await sweepMatters({
    mayStart: anytime,
    ask: () => Promise.resolve({ actions: [] }),
    file,
    now,
    readers: stubReaders(),
    refOf: (r) => r,
  });
  const closed = readMatterById("matter_00000000c001", NO_DELETIONS, file);
  expect(closed?.lifecycle).toBe("closed");
  expect(closed?.closed?.why).toBe("quiet");
});

test("quiet-closure-spares-protected: silence never closes money, legal, health, a promise or a matter not judged yet", () => {
  const now = new Date("2026-12-15T03:00:00Z");
  const closedFor = (followedFor: MatterFollowedFor | undefined) =>
    quietSteplessClosuresOf(
      [
        matterNowFixture({
          at: "2026-12-01T10:00:00Z",
          followedFor,
          id: "matter_00000000c004",
        }),
      ],
      now
    ).length;
  expect(
    (["money", "legal", "health", "promise", undefined] as const).map(closedFor)
  ).toEqual([0, 0, 0, 0, 0]);
  expect((["instruction", "none"] as const).map(closedFor)).toEqual([1, 1]);
});

const linesOf = async (file: string): Promise<string[]> =>
  (await Bun.file(file).text()).split("\n").filter(Boolean);
/** The log's last event, as written. */
interface WrittenEvent {
  by: string;
  kind: string;
  policyHash?: string;
}
const WrittenEventSchema = z.object({
  by: z.string(),
  kind: z.string(),
  policyHash: z.string().optional(),
});
const lastOf = async (file: string): Promise<WrittenEvent> =>
  WrittenEventSchema.parse(JSON.parse((await linesOf(file)).at(-1) ?? "{}"));
const seedOne = (file: string): void => {
  seedMatterEvents(
    [
      {
        at: "2026-12-01T10:00:00Z",
        goal: "Wait for landlord deposit",
        id: "matter_0000000000b1",
        nextLook: "2026-12-09T09:00:00Z",
        primary: {
          at: "2026-12-01T09:00:00Z",
          quote: "Return deposit",
          ref: "msg:whatsapp|m1",
        },
        steps: [{ kind: "to_do", ref: "msg:whatsapp|m1" }],
        title: "Landlord deposit",
      },
    ],
    file
  );
};
const NOW = new Date("2026-12-10T03:00:00Z");
const POLICY_HASH_DIGITS = 16;

describe("sweep passes", () => {
  it("matter-sweep-rerun-appends-nothing & matter-sweep-crash-resumes & matter-sweep-failed-look-keeps-its-hash: a failed look backs off under the current rules' hash (never an empty one); the next run looks again once, a rerun appends nothing", async () => {
    const file = tempLog();
    seedOne(file);
    const sweep = (
      ask: () => Promise<unknown>
    ): ReturnType<typeof sweepMatters> =>
      sweepMatters({
        mayStart: anytime,
        ask,
        file,
        now: NOW,
        readers: stubReaders(),
        refOf: (r) => r,
      });
    const paused = Object.assign(new Error("waiting"), {
      name: "model_paused",
    });
    const before = await lastOf(file);
    await expect(sweep(() => Promise.reject(paused))).rejects.toBe(paused);
    expect(await lastOf(file)).toEqual(before);
    await sweep(() => Promise.reject(new Error("model down")));
    const failed = await lastOf(file);
    expect(failed.kind).toBe("revised");
    expect(failed.policyHash).toHaveLength(POLICY_HASH_DIGITS);
    const later = new Date("2026-12-11T04:00:00Z");
    const again = (): ReturnType<typeof sweepMatters> =>
      sweepMatters({
        mayStart: anytime,
        ask: () => Promise.resolve({ actions: [] }),
        file,
        now: later,
        readers: stubReaders(),
        refOf: (r) => r,
      });
    await again();
    expect((await lastOf(file)).policyHash).toBe(failed.policyHash);
    const afterLook = (await linesOf(file)).length;
    await again();
    expect(await linesOf(file)).toHaveLength(afterLook);
  });

  it("matter-sweep-stale-revision-dropped & observer-stale-revision-dropped: his write during a look drops the look's events", async () => {
    const file = tempLog();
    seedOne(file);
    await sweepMatters({
      mayStart: anytime,
      ask: () => {
        appendMatterEvent(
          {
            action: "take",
            at: NOW.toISOString(),
            by: "owner",
            kind: "control",
            matterId: "matter_0000000000b1",
          },
          { d: NO_DELETIONS, file }
        );
        return Promise.resolve({ actions: [] });
      },
      file,
      now: NOW,
      readers: stubReaders(),
      refOf: (r) => r,
    });
    const last = await lastOf(file);
    expect([last.by, last.kind]).toStrictEqual(["owner", "control"]);
  });
});

test("refused-drop-backs-off: a drop refused as protected is looked at again after a week, never every night", async () => {
  const file = tempLog();
  seedOne(file);
  let asked = 0;
  const sweepAt = (now: Date) =>
    sweepMatters({
      ask: () => {
        asked += 1;
        return Promise.resolve({
          actions: [
            {
              action: "close",
              ending: "dropped",
              id: "matter_0000000000b1",
              refs: [
                {
                  at: "2026-12-01T09:00:00Z",
                  quote: "Return deposit",
                  ref: "msg:whatsapp|m1",
                },
              ],
            },
          ],
        });
      },
      file,
      mayStart: anytime,
      now,
      readers: stubReaders({
        source: () => Promise.resolve({ text: "Return deposit" }),
      }),
      refOf: (r) => r,
    });
  await sweepAt(NOW);
  const left = readMatterById("matter_0000000000b1", NO_DELETIONS, file);
  expect(left?.lifecycle).toBe("open");
  expect(left?.nextLook).toBe("2026-12-17T03:00:00.000Z");
  await sweepAt(new Date("2026-12-11T03:00:00Z"));
  expect(asked).toBe(1);
});

const LOOKUP_MATTER = "matter_0000000000b2";
const LOOKUP_REF = "msg:whatsapp|m2";
const LOOKUP_QUOTE = "Plumber? Friday";
const seedOther = (file: string): void => {
  seedMatterEvents(
    [
      {
        at: "2026-12-01T10:00:00Z",
        goal: "Book the plumber",
        id: LOOKUP_MATTER,
        matterKey: "plumber-visit",
        nextLook: "2026-12-30T09:00:00Z",
        primary: {
          at: "2026-12-01T09:00:00Z",
          quote: "Plumber?",
          ref: LOOKUP_REF,
        },
        steps: [{ kind: "to_do", ref: LOOKUP_REF }],
        title: "Plumber",
      },
    ],
    file
  );
};
/** The look: a search first, then a revise of the other matter, which he takes while it runs. */
const lookOf =
  (file: string): ObserverAsk =>
  (_input: unknown, round: number): Promise<unknown> => {
    if (round === 1) {
      return Promise.resolve({
        need: [{ kind: "search", query: "plumber" }],
      });
    }
    appendMatterEvent(
      {
        action: "take",
        at: NOW.toISOString(),
        by: "owner",
        kind: "control",
        matterId: LOOKUP_MATTER,
      },
      { d: NO_DELETIONS, file }
    );
    return Promise.resolve({
      actions: [
        {
          action: "revise",
          id: LOOKUP_MATTER,
          sources: [
            {
              at: "2026-12-01T09:00:00Z",
              quote: LOOKUP_QUOTE,
              ref: LOOKUP_REF,
            },
          ],
          title: "Plumber on Friday",
        },
      ],
    });
  };
const lookupReaders = stubReaders({
  search: (req) =>
    Promise.resolve({
      fresh: { [LOOKUP_REF]: { text: LOOKUP_QUOTE } },
      payload: `${LOOKUP_REF}: ${LOOKUP_QUOTE}`,
      request: req,
      status: "ok",
    }),
  source: (r) =>
    Promise.resolve(r.ref === LOOKUP_REF ? { text: LOOKUP_QUOTE } : undefined),
});

describe("matter-sweep-lookup-stale-revision-dropped", () => {
  it("his write during a look, to a matter the look found by lookup, drops the look's events on it", async () => {
    const file = tempLog();
    seedOne(file);
    seedOther(file);
    const before = (await linesOf(file)).length;
    await sweepMatters({
      mayStart: anytime,
      ask: lookOf(file),
      file,
      now: NOW,
      only: ["matter_0000000000b1"],
      readers: lookupReaders,
      refOf: (r: string): string => r,
    });
    const onOther = (await linesOf(file))
      .slice(before)
      .filter((l: string): boolean => l.includes(LOOKUP_MATTER));
    expect(
      onOther.map((l: string): boolean => l.includes('"by":"owner"'))
    ).toStrictEqual([true]);
  });
});

describe("matter-sweep-read-budget", () => {
  const few = 2;
  const many = 200;
  const firstOld = 0xd0_00;
  const hex = 16;
  const idDigits = 12;
  /** Rows of the matter index a sweep reads, with `closed` matters closed long before `NOW` beside an open one. */
  const readsWith = async (closed: number): Promise<number> => {
    const file = tempLog();
    seedOne(file);
    seedMatterEvents(
      Array.from({ length: closed }, (_, i) => ({
        at: "2026-01-01T10:00:00Z",
        closed: { at: "2026-01-02T10:00:00Z", ending: "done" as const },
        goal: `Old errand ${i}`,
        id: `matter_${(firstOld + i).toString(hex).padStart(idDigits, "0")}`,
        primary: {
          at: "2026-01-01T09:00:00Z",
          quote: "Old",
          ref: `msg:whatsapp|old${i}`,
        },
        title: `Old ${i}`,
      })),
      file
    );
    readOpenMatters(NO_DELETIONS, file);
    const count = await countReads(() =>
      sweepMatters({
        mayStart: anytime,
        ask: () => Promise.resolve({ actions: [] }),
        file,
        now: NOW,
        persist: false,
        readers: stubReaders(),
        refOf: (r: string): string => r,
      })
    );
    return rowsFrom(count, "matters");
  };

  it("a sweep reads its open matters and the recently closed, never the closed history", async () => {
    expect(await readsWith(many)).toBe(await readsWith(few));
  });
});

test("sweep-reserve-stops-calls: a no looks at no matter and leaves it due", async () => {
  const file = tempLog();
  const nextLook = "2026-12-09T09:00:00Z";
  seedMatterEvents(
    [
      {
        at: "2026-12-01T10:00:00Z",
        goal: "Wait for landlord deposit",
        id: "matter_0000000000a1",
        nextLook,
        primary: {
          at: "2026-12-01T09:00:00Z",
          quote: "Return deposit",
          ref: "msg:whatsapp|m1",
        },
        steps: [{ kind: "to_do", ref: "msg:whatsapp|m1" }],
        title: "Landlord deposit",
      },
    ],
    file
  );
  let calls = 0;
  await sweepMatters({
    ask: () => {
      calls += 1;
      return Promise.resolve({ actions: [] });
    },
    file,
    mayStart: () => Promise.resolve(false),
    now: new Date("2026-12-10T03:00:00Z"),
    readers: stubReaders(),
    refOf: (r) => r,
  });
  expect(calls).toBe(0);
  expect(
    readMatterById("matter_0000000000a1", NO_DELETIONS, file)?.nextLook
  ).toBe(nextLook);
});
