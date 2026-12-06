import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAY } from "../core/clock";
import { appendJsonl } from "../core/files";
import type { AttentionMatter } from "../records/attention";
import { Correction } from "../records/observation";
import { recordAttentionControl } from "./attention-controls";
import { subjectOfMatter } from "./attention-filter";
import type { ObserverReaders } from "./attention-observer";
import { recheckOf } from "./attention-state";
import { appendAttentionMatter, readAttentionMatters } from "./attention-store";
import {
  dueAtOf,
  dueAttentionMatters,
  sweepAttentionMatters,
} from "./attention-sweep";
import { deletionsOf } from "./deletions";
import { attentionPolicyHash, attentionRulesNow } from "./instructions";
import { CORRECTIONS } from "./memory-files";

const dirs: string[] = [];
const tempFile = () => {
  const d = mkdtempSync(join(tmpdir(), "life-attn-sweep-"));
  dirs.push(d);
  return join(d, "attention-matters.jsonl");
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
  projectSituations: async (ids) => ids.map(() => ""),
  search: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
  source: async () => undefined,
  unit: async (req) => ({ fresh: {}, request: req, status: "unavailable" }),
};

const dueMatter = (): AttentionMatter => ({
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
  nextCheck: "2026-12-02T08:00:00.000Z",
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
    nextCheck: "2026-11-20T08:00:00.000Z",
    state: "ending_unconfirmed" as const,
  };
  const lapsed = {
    ...held,
    id: "matter_000000000003",
    state: "dismissed" as const,
  };
  const due = dueAttentionMatters([held, lapsed, open], {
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
    nextCheck: "2026-12-14T08:00:00.000Z",
    steps: [
      { due: "2026-11-20", kind: "to_do" as const, ref: "msg:whatsapp|m0" },
      { due: "2026-12-06", kind: "promise" as const, ref: "msg:whatsapp|m1" },
    ],
  };
  // The overdue step's ask day passed before the version: the later step's rules.
  expect(new Date(dueAtOf(owed)).toISOString()).toBe(
    "2026-12-02T00:00:00.000Z"
  );
  // Looked at since: its own check again.
  const looked = { ...owed, at: "2026-12-02T05:00:00.000Z" };
  expect(new Date(dueAtOf(looked)).toISOString()).toBe(owed.nextCheck);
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
  expect(new Date(dueAtOf(waits)).toISOString()).toBe(owed.nextCheck);
  expect(
    new Date(
      dueAtOf({ ...owed, snoozedUntil: "2026-12-10T00:00:00.000Z" })
    ).toISOString()
  ).toBe(owed.nextCheck);

  // Under the cap, ahead of an older routine recheck.
  const routine = Array.from({ length: 3 }, (_, i) => ({
    ...dueMatter(),
    id: `matter_00000000000${i}`,
    nextCheck: "2026-11-25T08:00:00.000Z",
  }));
  const tonight = dueAttentionMatters([...routine, owed], {
    cap: 1,
    now: new Date("2026-12-02T05:00:00.000Z"),
    policyHashFor: (m) => m.policyHash,
  });
  expect(tonight.map((m) => m.id)).toEqual([owed.id]);
  // Still first when its own check fell due earlier still.
  const early = { ...owed, nextCheck: "2026-11-20T08:00:00.000Z" };
  expect(
    dueAttentionMatters([...routine, early], {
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
  expect(new Date(dueAtOf(ended)).toISOString()).toBe(owed.nextCheck);
});

describe("sweepAttentionMatters (#1951)", () => {
  test("a look asked by hand (look-at) never brings back a matter he snoozed before his snooze ends", async () => {
    const file = tempFile();
    const snoozedUntil = "2026-12-09T08:00:00.000Z";
    appendAttentionMatter({ ...dueMatter(), snoozedUntil }, file);
    const res = await sweepAttentionMatters({
      ask: async () => ({ resolves: [], upserts: [] }),
      file,
      now: new Date("2026-12-02T12:00:00.000Z"),
      only: ["matter_111111111111"],
      readers: stubReaders,
      refOf: (r) => r,
    });
    expect(res.applied.map((m) => m.nextCheck)).toEqual([snoozedUntil]);
  });

  test("advances policyHash and moves a due nextCheck to its private recheck on clean no-op inspection", async () => {
    const file = tempFile();
    const now = new Date("2026-12-02T12:00:00.000Z");
    appendAttentionMatter(dueMatter(), file);

    const res = await sweepAttentionMatters({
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
    expect(applied?.nextCheck).toBe(
      applied && recheckOf({ ...applied, at: now.toISOString() })
    );
    expect(Date.parse(applied?.nextCheck ?? "")).toBeGreaterThan(now.getTime());
    expect(applied?.rev).toBe(2);

    // Second sweep sees nothing due.
    const second = await sweepAttentionMatters({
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

  test("a rejected inspection pushes nextCheck a day on instead of staying due every night", async () => {
    const file = tempFile();
    const now = new Date("2026-12-02T12:00:00.000Z");
    appendAttentionMatter(dueMatter(), file);

    const res = await sweepAttentionMatters({
      // Invalid shape triggers rejection in observeAttention.
      ask: async () => ({ resolves: [{ bad: true }], upserts: [] }),
      file,
      now,
      readers: stubReaders,
      refOf: (r) => r,
    });
    expect(res.checked).toBe(1);
    expect(res.applied).toHaveLength(1);
    const [latest] = readAttentionMatters(deletionsOf([]), undefined, file);
    expect(latest?.rev).toBe(2);
    expect(latest?.nextCheck).toBe("2026-12-03T12:00:00.000Z");
  });

  test("a matter with no nextCheck comes due 1 to 14 days after its last version, spread by id, then moves on", async () => {
    const file = tempFile();
    const base = { ...dueMatter(), nextCheck: null };
    const unscheduled = {
      ...base,
      policyHash: attentionPolicyHash(
        subjectOfMatter(base),
        attentionRulesNow()
      ),
    };
    const at = Date.parse(unscheduled.at);
    const dueAt = dueAtOf(unscheduled);
    expect(dueAt).toBeGreaterThanOrEqual(at + DAY);
    expect(dueAt).toBeLessThanOrEqual(at + 14 * DAY);
    expect(dueAtOf({ ...unscheduled, id: "matter_222222222222" })).not.toBe(
      dueAt
    );
    appendAttentionMatter(unscheduled, file);

    const sweepAt = (ms: number) =>
      sweepAttentionMatters({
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
    const second: AttentionMatter = {
      ...dueMatter(),
      at: "2026-11-30T10:00:00.000Z",
      id: "matter_222222222222",
      matterKey: "parcel:2",
      title: "Second parcel",
    };
    appendAttentionMatter(first, file);
    appendAttentionMatter(second, file);
    const shown: string[] = [];
    const res = await sweepAttentionMatters({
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
    appendAttentionMatter(m, file);
    const res = await sweepAttentionMatters({
      ask: () => {
        recordAttentionControl(m.id, { kind: "dismiss" }, { file, now });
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
    const [latest] = readAttentionMatters(deletionsOf([]), undefined, file);
    expect(latest?.state).toBe("dismissed");
    expect(latest?.title).toBe(m.title);
  });

  test("his Dismiss while a look writes two versions of the matter (an upsert, then a resolve) wins over both", async () => {
    const file = tempFile();
    const now = new Date("2026-12-02T12:00:00.000Z");
    const m = dueMatter();
    appendAttentionMatter(m, file);
    const res = await sweepAttentionMatters({
      ask: () => {
        recordAttentionControl(m.id, { kind: "dismiss" }, { file, now });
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
            text: "Parcel arriving tomorrow",
            record: "raw" as const,
          }),
      },
      refOf: (r) => r,
    });
    expect(res.applied).toEqual([]);
    const [latest] = readAttentionMatters(deletionsOf([]), undefined, file);
    expect(latest?.state).toBe("dismissed");
    expect(latest?.rev).toBe(2);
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
      appendAttentionMatter({ ...m, sources: [...m.sources, delivered] }, file);
      return sweepAttentionMatters({
        ask: async () => ({
          resolves: [{ ending: "done", id: m.id, sources: [delivered] }],
        }),
        file,
        now,
        readers: { ...stubReaders, source },
        refOf: (r) => r,
      }).then(() => readAttentionMatters(deletionsOf([]), undefined, file)[0]);
    };
    const reread: string[] = [];
    const closed = await closeOn(({ sourceRef: ref }) => {
      reread.push(ref);
      return Promise.resolve({
        text: "Parcel delivered",
        record: "raw" as const,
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
      sourceRef: "obs_000000000077",
    };
    const closeOn = (text: string | undefined) => {
      const file = tempFile();
      const m = dueMatter();
      appendAttentionMatter(m, file);
      const reread: string[] = [];
      return sweepAttentionMatters({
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
              text === undefined ? undefined : { text, record: "raw" as const }
            );
          },
        },
        refOf: (r) => r,
      }).then(() => ({
        reread,
        state: readAttentionMatters(deletionsOf([]), undefined, file)[0]?.state,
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
  const closed: AttentionMatter = { ...dueMatter(), people };
  appendAttentionMatter(closed, file);
  recordAttentionControl(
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
  const echo: AttentionMatter = {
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
  appendAttentionMatter(echo, file);
  try {
    await sweepAttentionMatters({
      ask: async () => ({ resolves: [], upserts: [] }),
      file,
      now: new Date("2026-12-02T12:00:00.000Z"),
      only: [echo.id],
      readers: stubReaders,
      refOf: (r) => r,
    });
    recordAttentionControl(
      echo.id,
      { kind: "defer" },
      { file, now: new Date("2026-12-02T13:00:00.000Z") }
    );
    const stored = readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as AttentionMatter)
      .filter((m) => m.id === echo.id);
    expect(stored.map((m) => m.rev)).toEqual([1, 2, 3]);
    expect(stored.every((m) => m.delivery === "offer")).toBe(true);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});
