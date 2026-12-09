import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAY } from "../../core/clock";
import { appendJsonl } from "../../core/files";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import type { Matter } from "../../records/matter-version";
import { Correction } from "../../records/observation";
import { seedMatters } from "../../test-data/test-matters";
import { deletionsOf } from "../deletions";
import { matterPolicyHash, matterRulesNow } from "../instructions";
import { CORRECTIONS } from "../memory-files";
import { recordMatterControl } from "./matter-controls";
import { readMatterLog } from "./matter-events";
import { subjectOfMatter } from "./matter-filter";
import type { ObserverReaders } from "./matter-observer-readers";
import { recheckOf } from "./matter-state";
import { readMattersNow } from "./matter-store";
import {
  dueAtOf,
  dueMatters,
  SWEEP_NIGHTS,
  sweepMatters,
} from "./matter-sweep";

const dirs: string[] = [];
const tempFile = () => {
  const d = mkdtempSync(join(tmpdir(), "life-attn-sweep-"));
  dirs.push(d);
  return join(d, "matter-log.jsonl");
};

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, { force: true, recursive: true });
  }
});

const stubReaders: ObserverReaders = {
  appointments: async () => ({
    fresh: {},
    request: { kind: "appointments" },
    status: "unavailable",
  }),
  openSteps: async () => new Map(),
  payments: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
  projects: async () => [],
  search: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
  source: async () => undefined,
  unit: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
};

const dueMatter = (): Matter => ({
  areas: [],
  at: "2026-12-01T10:00:00.000Z",
  deadline: null,
  delivery: "offer",
  evidence: "strong",
  feedback: null,
  goal: "Follow up on parcel",
  id: "matter_111111111111",
  impact: "medium",
  materialChange: "none",
  matterKey: "parcel:1",
  nextLook: "2026-12-02T08:00:00.000Z",
  notifiedAt: null,
  notifiedDeadline: null,
  notifiedVersions: null,
  people: [],
  policyHash: "aaaaaaaaaaaaaaaa",
  projects: [],
  rev: 1,
  schemaVersion: 1,
  snoozedUntil: null,
  sources: [
    {
      at: "2026-12-01T10:00:00.000Z",
      channel: "whatsapp",
      quote: "Parcel arriving tomorrow",
      sourceRef: "msg:whatsapp|m1",
    },
  ],
  state: "open",
  steps: [{ kind: "waiting_on_someone", ref: "msg:whatsapp|m1" }],
  title: "Parcel delivery",
  unknowns: [],
});

// ending-asked-on-own-line: a matter Life holds "probably done" stays watched, looked at after the open ones; one it
// closed or let lapse is not.
test("a held matter is due like an open one, after the open ones; a closed one is not", () => {
  const open = { ...dueMatter(), id: "matter_000000000001" };
  const held = {
    ...dueMatter(),
    closedAt: "2026-12-01T11:00:00.000Z",
    closedBy: "life" as const,
    id: "matter_000000000002",
    nextLook: "2026-11-30T08:00:00.000Z",
    state: "ending_unconfirmed" as const,
  };
  const lapsed = {
    ...held,
    id: "matter_000000000003",
    state: "dismissed" as const,
  };
  const due = dueMatters([held, lapsed, open], {
    now: new Date("2026-12-02T09:00:00.000Z"),
    policyHashFor: (m) => m.policyHash,
  });
  expect(due.map((m) => m.id)).toEqual([open.id, held.id]);
});

// look-1-asked-before-looked: the 4 Dec rebuild spread first looks over 14 days, so a step due Friday asked him from
// Tuesday while its matter waited its turn, though his reply that it was done sat in Life. The night before a step he
// owes starts asking him, the observer looks first, ahead of routine rechecks under the cap; once looked, once only.
test("look-1-asked-before-looked: the observer looks the night before his step asks him", () => {
  const owed = {
    ...dueMatter(),
    nextLook: "2026-12-14T08:00:00.000Z",
    steps: [
      { due: "2026-11-20", kind: "to_do" as const, ref: "msg:whatsapp|m0" },
      { due: "2026-12-06", kind: "promise" as const, ref: "msg:whatsapp|m1" },
    ],
  };
  // The overdue step's ask day passed before the version: the later step's rules.
  expect(new Date(dueAtOf(owed)).toISOString()).toBe(
    "2026-12-02T00:00:00.000Z"
  );
  // preferences-ask-within-days: his `askWithinDays` of 2 asks a day later, so the look moves with it.
  expect(
    new Date(
      dueAtOf(owed, { ...PREFERENCE_DEFAULTS, askWithinDays: 2 })
    ).toISOString()
  ).toBe("2026-12-03T00:00:00.000Z");
  // Looked at since: its own check again.
  const looked = { ...owed, at: "2026-12-02T05:00:00.000Z" };
  expect(new Date(dueAtOf(looked)).toISOString()).toBe(owed.nextLook);
  // A wait on someone never asks him; a snoozed card asks nobody then.
  const waits = {
    ...owed,
    steps: [
      {
        due: "2026-12-06",
        kind: "waiting_on_someone" as const,
        ref: "msg:whatsapp|m1",
      },
    ],
  };
  expect(new Date(dueAtOf(waits)).toISOString()).toBe(owed.nextLook);
  expect(
    new Date(
      dueAtOf({ ...owed, snoozedUntil: "2026-12-10T00:00:00.000Z" })
    ).toISOString()
  ).toBe(owed.nextLook);

  // Under the cap, ahead of an older routine recheck.
  const routine = Array.from({ length: 3 }, (_, i) => ({
    ...dueMatter(),
    id: `matter_00000000000${i}`,
    nextLook: "2026-11-30T08:00:00.000Z",
  }));
  const tonight = dueMatters([...routine, owed], {
    cap: 1,
    now: new Date("2026-12-02T05:00:00.000Z"),
    policyHashFor: (m) => m.policyHash,
  });
  expect(tonight.map((m) => m.id)).toEqual([owed.id]);
  // Still first when its own check fell due earlier still.
  const early = { ...owed, nextLook: "2026-11-20T08:00:00.000Z" };
  expect(
    dueMatters([...routine, early], {
      cap: 1,
      now: new Date("2026-12-02T05:00:00.000Z"),
      policyHashFor: (m) => m.policyHash,
    }).map((m) => m.id)
  ).toEqual([owed.id]);
  // A step that ended (his Mark as done) pulls nothing.
  const ended = {
    ...owed,
    steps: owed.steps.map((x) => ({ ...x, ending: "done" as const })),
  };
  expect(new Date(dueAtOf(ended)).toISOString()).toBe(owed.nextLook);
});

// Regression case sweep-cap-drains-queue: the cap was recomputed each night from the queue left, so 206 matters due
// together, no arrivals, got 182 looks in 7 nights at most; the rest waited on. A matter due 6 days ago is owed tonight.
test("sweep-cap-drains-queue: 206 due at once are all looked at within SWEEP_NIGHTS", () => {
  const start = Date.parse("2026-12-06T02:00:00.000Z");
  let pool = Array.from({ length: 206 }, (_, i) => ({
    ...dueMatter(),
    id: `matter_${String(i).padStart(12, "0")}`,
    nextLook: new Date(start).toISOString(),
  }));
  const looked = new Set<string>();
  for (let night = 0; night < SWEEP_NIGHTS; night += 1) {
    const now = new Date(start + night * DAY);
    const tonight = new Set(
      dueMatters(pool, { now, policyHashFor: (m) => m.policyHash }).map(
        (m) => m.id
      )
    );
    for (const id of tonight) {
      looked.add(id);
    }
    // A look moves its next look past the window.
    pool = pool.map((m) =>
      tonight.has(m.id)
        ? { ...m, at: now.toISOString(), nextLook: "2027-01-01T00:00:00.000Z" }
        : m
    );
  }
  expect(looked.size).toBe(206);
});

describe("sweepMatters (#1951)", () => {
  test("sweep-cap-drains-queue: a look that throws waits a day, never the first slot every night", async () => {
    const file = tempFile();
    const now = new Date("2026-12-02T12:00:00.000Z");
    seedMatters([dueMatter()], file);
    const res = await sweepMatters({
      ask: () => Promise.reject(new Error("provider down")),
      file,
      now,
      readers: stubReaders,
      refOf: (r) => r,
    });
    expect(res.failed).toEqual(["matter_111111111111"]);
    expect(res.applied.map((m) => m.nextLook)).toEqual([
      new Date(now.getTime() + DAY).toISOString(),
    ]);
  });

  test("a look asked by hand (look-at) never brings back a matter he snoozed before his snooze ends", async () => {
    const file = tempFile();
    const snoozedUntil = "2026-12-09T08:00:00.000Z";
    seedMatters([{ ...dueMatter(), snoozedUntil }], file);
    const res = await sweepMatters({
      ask: async () => ({ resolves: [], upserts: [] }),
      file,
      now: new Date("2026-12-02T12:00:00.000Z"),
      only: ["matter_111111111111"],
      readers: stubReaders,
      refOf: (r) => r,
    });
    expect(res.applied.map((m) => m.nextLook)).toEqual([snoozedUntil]);
  });

  test("advances policyHash and moves a due nextLook to its private recheck on clean no-op inspection", async () => {
    const file = tempFile();
    const now = new Date("2026-12-02T12:00:00.000Z");
    const [seeded] = seedMatters([dueMatter()], file);

    const res = await sweepMatters({
      ask: async () => ({ resolves: [], upserts: [] }),
      file,
      now,
      readers: stubReaders,
      refOf: (r) => r,
    });
    expect(res.checked).toBe(1);
    expect(res.failed).toEqual([]);
    expect(res.applied).toHaveLength(1);
    const [applied] = res.applied;
    expect(applied?.nextLook).toBe(
      applied && recheckOf({ ...applied, at: now.toISOString() })
    );
    expect(Date.parse(applied?.nextLook ?? "")).toBeGreaterThan(now.getTime());
    expect(applied?.rev).toBeGreaterThan(seeded?.rev ?? 0);

    // Second sweep sees nothing due.
    const second = await sweepMatters({
      ask: () =>
        Promise.reject(
          new Error("should not inspect clean no-op matter again")
        ),
      file,
      now: new Date("2026-12-02T13:00:00.000Z"),
      readers: stubReaders,
      refOf: (r) => r,
    });
    expect(second.checked).toBe(0);
  });

  test("a rejected inspection pushes nextLook a day on instead of staying due every night", async () => {
    const file = tempFile();
    const now = new Date("2026-12-02T12:00:00.000Z");
    const [seeded] = seedMatters([dueMatter()], file);

    const res = await sweepMatters({
      // Invalid shape triggers rejection in observeMatter.
      ask: async () => ({ resolves: [{ bad: true }], upserts: [] }),
      file,
      now,
      readers: stubReaders,
      refOf: (r) => r,
    });
    expect(res.checked).toBe(1);
    expect(res.applied).toHaveLength(1);
    const [latest] = readMattersNow(deletionsOf([]), undefined, file);
    expect(latest?.rev).toBeGreaterThan(seeded?.rev ?? 0);
    expect(latest?.nextLook).toBe("2026-12-03T12:00:00.000Z");
  });

  test("a matter with no nextLook comes due 1 to 14 days after its last version, spread by id, then moves on", async () => {
    const file = tempFile();
    const base = { ...dueMatter(), nextLook: null };
    const unscheduled = {
      ...base,
      policyHash: matterPolicyHash(subjectOfMatter(base), matterRulesNow()),
    };
    const at = Date.parse(unscheduled.at);
    const dueAt = dueAtOf(unscheduled);
    expect(dueAt).toBeGreaterThanOrEqual(at + DAY);
    expect(dueAt).toBeLessThanOrEqual(at + 14 * DAY);
    expect(dueAtOf({ ...unscheduled, id: "matter_222222222222" })).not.toBe(
      dueAt
    );
    seedMatters([unscheduled], file);

    const sweepAt = (ms: number) =>
      sweepMatters({
        ask: async () => ({ resolves: [], upserts: [] }),
        file,
        now: new Date(ms),
        readers: stubReaders,
        refOf: (r) => r,
      });
    expect((await sweepAt(dueAt - 1000)).checked).toBe(0);
    expect((await sweepAt(dueAt)).checked).toBe(1);
    // The clean look bumped its version: it is not due again the same night.
    expect((await sweepAt(dueAt + 1000)).checked).toBe(0);
  });

  test("a matter revised by an earlier look in the same sweep is not looked at again from its stale version", async () => {
    const file = tempFile();
    const now = new Date("2026-12-02T12:00:00.000Z");
    const first = dueMatter();
    const second: Matter = {
      ...dueMatter(),
      at: "2026-11-30T10:00:00.000Z",
      id: "matter_222222222222",
      matterKey: "parcel:2",
      title: "Second parcel",
    };
    seedMatters([first], file);
    seedMatters([second], file);
    const shown: string[] = [];
    const res = await sweepMatters({
      ask: (input) => {
        const { matters } = input as { matters: { id: string }[] };
        shown.push(...matters.map((m) => m.id));
        return Promise.resolve({
          upserts: [
            {
              evidence: "strong",
              goal: "Follow up on the second parcel",
              id: second.id,
              impact: "medium",
              matterKey: second.matterKey,
              sources: second.sources,
              title: "Second parcel, chased",
              wait: {
                events: [{ person: "person:p-one" }],
                expects: "Confirmation from the other party",
              },
            },
          ],
        });
      },
      file,
      now,
      readers: stubReaders,
      refOf: (r) => r,
    });
    expect(shown).toHaveLength(1);
    expect(res.applied.map((m) => m.id)).toEqual([second.id]);
  });

  // Regression case attention-stale-write-over-his-control: a 30-290 s look wrote back over his Dismiss.
  test("his Dismiss while the observer looks wins: the look's stale version is dropped", async () => {
    const file = tempFile();
    const now = new Date("2026-12-02T12:00:00.000Z");
    const m = dueMatter();
    seedMatters([m], file);
    const res = await sweepMatters({
      ask: () => {
        recordMatterControl(m.id, { kind: "dismiss" }, { file, now });
        return Promise.resolve({
          upserts: [
            {
              evidence: "strong",
              goal: m.goal,
              id: m.id,
              impact: "medium",
              matterKey: m.matterKey,
              sources: m.sources,
              title: "Parcel delivery, chased",
              wait: {
                events: [{ person: "person:p-one" }],
                expects: "Confirmation from the other party",
              },
            },
          ],
        });
      },
      file,
      now,
      readers: stubReaders,
      refOf: (r) => r,
    });
    expect(res.applied).toEqual([]);
    const [latest] = readMattersNow(deletionsOf([]), undefined, file);
    expect(latest?.state).toBe("dismissed");
    expect(latest?.title).toBe(m.title);
  });

  test("his Dismiss while a look writes two versions of the matter (an upsert, then a resolve) wins over both", async () => {
    const file = tempFile();
    const now = new Date("2026-12-02T12:00:00.000Z");
    const m = dueMatter();
    seedMatters([m], file);
    let dismissedRev = 0;
    const res = await sweepMatters({
      ask: () => {
        dismissedRev =
          recordMatterControl(m.id, { kind: "dismiss" }, { file, now })?.now
            .revision ?? 0;
        return Promise.resolve({
          resolves: [{ ending: "done", id: m.id, sources: m.sources }],
          upserts: [
            {
              evidence: "strong",
              goal: m.goal,
              id: m.id,
              impact: "medium",
              matterKey: m.matterKey,
              sources: m.sources,
              title: "Parcel delivery, chased",
              wait: {
                events: [{ person: "person:p-one" }],
                expects: "Confirmation from the other party",
              },
            },
          ],
        });
      },
      file,
      now,
      readers: {
        ...stubReaders,
        source: () =>
          Promise.resolve({
            record: "raw" as const,
            text: "Parcel arriving tomorrow",
          }),
      },
      refOf: (r) => r,
    });
    expect(res.applied).toEqual([]);
    const [latest] = readMattersNow(deletionsOf([]), undefined, file);
    expect(latest?.state).toBe("dismissed");
    expect(latest?.rev).toBe(dismissedRev);
  });

  // Regression case attention-closure-on-stored-text: a closure rested on a cited source's stored quote.
  test("a closure on a source the matter cites reads it again first, and is refused when it no longer reads", async () => {
    const now = new Date("2026-12-02T12:00:00.000Z");
    // The courier's later line, already cited: newer than the line that raised the matter.
    const delivered = {
      at: "2026-12-01T18:00:00.000Z",
      channel: "whatsapp",
      quote: "Parcel delivered",
      sourceRef: "msg:whatsapp|m2",
    };
    const closeOn = (source: ObserverReaders["source"]) => {
      const file = tempFile();
      const m = dueMatter();
      seedMatters([{ ...m, sources: [...m.sources, delivered] }], file);
      return sweepMatters({
        ask: async () => ({
          resolves: [{ ending: "done", id: m.id, sources: [delivered] }],
        }),
        file,
        now,
        readers: { ...stubReaders, source },
        refOf: (r) => r,
      }).then(() => readMattersNow(deletionsOf([]), undefined, file)[0]);
    };
    const reread: string[] = [];
    const closed = await closeOn(({ sourceRef: ref }) => {
      reread.push(ref);
      return Promise.resolve({
        record: "raw" as const,
        text: "Parcel delivered",
      });
    });
    expect(reread).toEqual(["msg:whatsapp|m2"]);
    expect(closed?.state).toBe("done");
    const gone = await closeOn(() => Promise.resolve(undefined));
    expect(gone?.state).toBe("open");
  });

  // Regression case observer-cites-what-it-searched: the model closed on what a search showed it (an observation, an
  // episode, a quote a summary cut with "…"), never read in the run nor cited by the matter, and every closure was refused.
  test("a closure on a ref the run only searched is read again, its cut quote checked on the words before the cut", async () => {
    const now = new Date("2026-12-02T12:00:00.000Z");
    const proof = {
      at: "2026-12-01T21:08:00.000Z",
      quote: "Met Ana at the cafe, we agreed on the plan, then…",
      // A raw line: the log closes only on raw words, never on Life's reading alone.
      sourceRef: "msg:whatsapp|m77",
    };
    const closeOn = (text: string | undefined) => {
      const file = tempFile();
      const m = dueMatter();
      seedMatters([m], file);
      const reread: string[] = [];
      return sweepMatters({
        ask: async () => ({
          resolves: [{ ending: "done", id: m.id, sources: [proof] }],
        }),
        file,
        now,
        readers: {
          ...stubReaders,
          source: ({ sourceRef }) => {
            reread.push(sourceRef);
            return Promise.resolve(
              text === undefined ? undefined : { record: "raw" as const, text }
            );
          },
        },
        refOf: (r) => r,
      }).then(() => ({
        reread,
        state: readMattersNow(deletionsOf([]), undefined, file)[0]?.state,
      }));
    };
    // Across two lines of its unit, the words before the cut.
    const read = await closeOn(
      "Met Ana at the cafe,\nwe agreed on the plan, then we left."
    );
    expect(read).toEqual({ reread: [proof.sourceRef], state: "done" });
    expect((await closeOn("Met Ana at the bar")).state).toBe("open");
    expect((await closeOn(undefined)).state).toBe("open");
  });
});

// Regression case attention-private-mark-stored (round 5, gap 1): the hidden closure's `private` is a read-time mark; the
// sweep's re-check and his control copied it into the versions they stored, so the matter stayed silent for good.
test("a hidden closure's private mark is never stored: the sweep's version and his control keep the model's delivery", async () => {
  const file = tempFile();
  const people = ["person:ana-test"];
  const closed: Matter = { ...dueMatter(), people };
  seedMatters([closed], file);
  recordMatterControl(
    closed.id,
    { kind: "handled" },
    { file, now: new Date("2026-12-01T11:00:00.000Z") }
  );
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: "2026-12-01T12:00:00.000Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["msg:whatsapp|m1"],
      said: "delete that",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  const echo: Matter = {
    ...dueMatter(),
    at: "2026-12-02T10:00:00.000Z",
    id: "matter_222222222222",
    people,
    sources: [
      {
        at: "2026-12-02T10:00:00.000Z",
        channel: "whatsapp",
        quote: "Parcel again",
        sourceRef: "msg:whatsapp|m2",
      },
    ],
    steps: [{ kind: "waiting_on_someone", ref: "msg:whatsapp|m2" }],
  };
  seedMatters([echo], file);
  try {
    await sweepMatters({
      ask: async () => ({ resolves: [], upserts: [] }),
      file,
      now: new Date("2026-12-02T12:00:00.000Z"),
      only: [echo.id],
      readers: stubReaders,
      refOf: (r) => r,
    });
    recordMatterControl(
      echo.id,
      { kind: "defer" },
      { file, now: new Date("2026-12-02T13:00:00.000Z") }
    );
    // No event of the log ever stored the read-time `private` mark.
    const stored = readMatterLog(file).filter((e) => e.matterId === echo.id);
    expect(
      stored.some((e) => "delivery" in e && e.delivery === "private")
    ).toBe(false);
    expect(
      readMattersNow(deletionsOf([]), undefined, file).find(
        (m) => m.id === echo.id
      )?.delivery
    ).toBe("offer");
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});
