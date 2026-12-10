import { afterEach, describe, expect, it, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import {
  gateMatterFixture,
  seedMatterEvents,
} from "../../test-data/test-matters";
import { NO_DELETIONS } from "../corrections/deletions";
import { askLookOf } from "./matter-delivery";
import { readMatterByIdIndexed } from "./matter-index-reads";
import { waitingIdsOf } from "./matter-list";
import type { ObserverReaders } from "./matter-observer-readers";
import { unavailable } from "./matter-reread";
import {
  dueAtOf,
  dueMatters,
  MIN_SWEEP_MATTERS,
  quietSteplessClosuresOf,
  SWEEP_NIGHTS,
  sweepMatters,
  writeWaitChecks,
} from "./matter-sweep";
import { appendMatterEvent } from "./matter-writer";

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

const stubReaders = (over: Partial<ObserverReaders> = {}): ObserverReaders => ({
  appointments: () => Promise.resolve(unavailable({ kind: "appointments" })),
  openSteps: () => Promise.resolve(new Map()),
  payments: (req) => Promise.resolve(unavailable(req)),
  projects: () => Promise.resolve([]),
  search: (req) => Promise.resolve(unavailable(req)),
  source: () => Promise.resolve(undefined),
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
    ask: (payload) => {
      const [m] = (payload as { matters: { id: string }[] }).matters;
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
  const a1 = readMatterByIdIndexed("matter_0000000000a1", NO_DELETIONS, file);
  const a2 = readMatterByIdIndexed("matter_0000000000a2", NO_DELETIONS, file);
  // Clean no-op pushed nextLook past now; failed look pushed by 1 day retry.
  expect(Date.parse(a1?.nextLook ?? "")).toBeGreaterThan(now.getTime());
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

// Regression case: quiet-stepless-auto-close (resolved §6 decision #2), matter-wait-checks-current-state, held-check-from-new-source
test("quietSteplessClosuresOf auto-closes step-less matters quiet > 7 days and writeWaitChecks guards non-measured copies", async () => {
  const now = new Date("2026-12-15T03:00:00Z");
  const quiet = gateMatterFixture({
    at: "2026-12-01T10:00:00Z",
    id: "matter_00000000c001",
    primary: { at: "2026-12-01T09:00:00Z", ref: "msg:whatsapp|q1" },
  });
  const recent = gateMatterFixture({
    at: "2026-12-12T10:00:00Z",
    id: "matter_00000000c002",
    primary: { at: "2026-12-12T09:00:00Z", ref: "msg:whatsapp|q2" },
  });
  const withStep = gateMatterFixture({
    at: "2026-12-01T10:00:00Z",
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
        id: "matter_00000000c001",
        primary: { at: "2026-12-01T09:00:00Z", ref: "msg:whatsapp|q1" },
      },
    ],
    file
  );
  await sweepMatters({
    ask: () => Promise.resolve({ actions: [] }),
    file,
    now,
    readers: stubReaders(),
    refOf: (r) => r,
  });
  const closed = readMatterByIdIndexed(
    "matter_00000000c001",
    NO_DELETIONS,
    file
  );
  expect(closed?.lifecycle).toBe("closed");
  expect(closed?.closed?.why).toBe("quiet");

  // matter-wait-checks-current-state: writeWaitChecks refuses outside a measured copy.
  await expect(writeWaitChecks("/tmp/out.json", [quiet.id])).rejects.toThrow(
    "measured copy"
  );
});

const linesOf = async (file: string): Promise<string[]> =>
  (await Bun.file(file).text()).split("\n").filter(Boolean);
/** The log's last event, as written. */
interface WrittenEvent {
  by: string;
  kind: string;
  policyHash?: string;
}
const lastOf = async (file: string): Promise<WrittenEvent> => {
  const last: WrittenEvent = JSON.parse((await linesOf(file)).at(-1) ?? "{}");
  return last;
};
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
  it("matter-sweep-rerun-appends-nothing & matter-sweep-crash-resumes & matter-sweep-failed-look-keeps-its-hash: a failed look backs off keeping its policy hash (never an empty one); the next run looks again once, a rerun appends nothing", async () => {
    const file = tempLog();
    seedOne(file);
    const sweep = (
      ask: () => Promise<unknown>
    ): ReturnType<typeof sweepMatters> =>
      sweepMatters({
        ask,
        file,
        now: NOW,
        readers: stubReaders(),
        refOf: (r) => r,
      });
    await sweep(() => Promise.reject(new Error("model down")));
    const failed = await lastOf(file);
    expect(failed.kind).toBe("revised");
    expect(failed.policyHash).toBe("0".repeat(POLICY_HASH_DIGITS));
    const later = new Date("2026-12-11T04:00:00Z");
    const again = (): ReturnType<typeof sweepMatters> =>
      sweepMatters({
        ask: () => Promise.resolve({ actions: [] }),
        file,
        now: later,
        readers: stubReaders(),
        refOf: (r) => r,
      });
    await again();
    const afterLook = (await linesOf(file)).length;
    await again();
    expect(await linesOf(file)).toHaveLength(afterLook);
  });

  it("matter-sweep-stale-revision-dropped & observer-stale-revision-dropped: his write during a look drops the look's events", async () => {
    const file = tempLog();
    seedOne(file);
    await sweepMatters({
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
