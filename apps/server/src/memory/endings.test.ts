import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { appendJsonl } from "../core/files";
import { FactCheck } from "../records/fact-check";
import { LinkBatch } from "../records/link";
import { checksNow } from "./checks";
import { endingsRead } from "./endings";
import { recordFactCheckAnswer } from "./fact-checks";
import {
  answeredFactChecks,
  FACT_CHECK_ANSWERS,
  FACT_CHECKS,
  LINKS,
  readCorrections,
  readFactChecks,
} from "./memory-files";
import { OWNER } from "./read-truth";

const pad = (n: number) => String(n).padStart(12, "0");
const promise = (n: number) => `obs_${pad(n)}`;
const later = (n: number) => `ep_${pad(n)}`;

const reset = () => {
  for (const f of [FACT_CHECKS, FACT_CHECK_ANSWERS, LINKS]) {
    rmSync(f, { force: true });
  }
};
/** One batch: each promise 1..n ended by the episode 100 + n. */
const linked = (n: number) =>
  appendJsonl(LINKS, LinkBatch, [
    {
      at: "2026-11-10T00:00:00.000Z",
      links: Array.from({ length: n }, (_, i) => ({
        earlier: promise(i + 1),
        later: later(100 + i + 1),
        quote: `done ${i + 1}`,
        relation: "ends" as const,
      })),
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: "memory-links.v2",
        run: "r",
      },
      offered: Array.from({ length: n }, (_, i) => later(100 + i + 1)),
      open: Array.from({ length: n }, (_, i) => promise(i + 1)),
      schemaVersion: 1,
      subject: "matter_000000000001",
    },
  ]);

/** Makes `n` open promises each ended by a link current for `readMatterRecords`; returns what undoes it. */
async function ended(n: number, hisLater = false) {
  const matters = await import("./matters");
  const records = spyOn(matters, "readMatterRecords").mockResolvedValue({
    directions: [],
    episodeOf: new Map(),
    episodes: [],
    icons: [],
    important: [],
    linkEndings: new Map(
      Array.from({ length: n }, (_, i) => [
        promise(i + 1),
        {
          at: `2026-11-10T00:00:0${i}.000Z`,
          earlier: promise(i + 1),
          later: later(100 + i + 1),
          quote: `done ${i + 1}`,
          relation: "ends" as const,
        },
      ])
    ),
    observations: [
      ...(hisLater
        ? [{ id: later(101), source: { channel: "whatsapp" }, speaker: OWNER }]
        : []),
      ...Array.from({ length: n }, (_, i) => ({
        date: "2026-11-01",
        id: promise(i + 1),
        importance: 3,
        modality: "plan",
        source: { channel: "whatsapp" },
        subjects: ["person:gran"],
        text: `Call the shop ${i + 1}`,
        unit: "unit_000000000001",
      })),
    ],
    projects: [],
    retired: new Map(),
    todoItems: [],
  } as never);
  return () => records.mockRestore();
}

test("an answer to an ending writes its check first, then the answer; a second answer is refused", async () => {
  reset();
  const undo = await ended(2);
  const files = await import("../core/files");
  const append = spyOn(files, "appendJsonl");
  try {
    await recordFactCheckAnswer(promise(1), "outdated");
    await expect(
      recordFactCheckAnswer(promise(1), "false", "changed my mind")
    ).rejects.toThrow("no open ending check");
  } finally {
    undo();
  }
  const written = append.mock.calls.map(([path]) => path);
  append.mockRestore();
  expect(written).toEqual([FACT_CHECKS, FACT_CHECK_ANSWERS]);
  expect(readFactChecks().map((s) => [s.ref, s.text, s.endedBy])).toEqual([
    [promise(1), "Life thinks this is done: Call the shop 1", later(101)],
  ]);
  reset();
});

test("an ending resting on his own later words gets no answer, and nothing is written", async () => {
  reset();
  const undo = await ended(1, true);
  const files = await import("../core/files");
  const append = spyOn(files, "appendJsonl");
  try {
    await expect(recordFactCheckAnswer(promise(1), "outdated")).rejects.toThrow(
      "no open ending check"
    );
  } finally {
    undo();
  }
  expect(append.mock.calls).toEqual([]);
  append.mockRestore();
});

test("an old unanswered doubt line on the same ref gets no ending answer, and never an eval fact from one", async () => {
  reset();
  appendJsonl(FACT_CHECKS, FactCheck, [
    {
      at: "2026-10-01T10:00:00.000Z",
      date: "2026-09-30",
      group: "episodes",
      kind: "fact",
      ref: promise(1),
      schemaVersion: 1,
      source: "whatsapp",
      text: "Call the shop 1",
      units: ["unit_000000000001"],
    },
  ]);
  const undo = await ended(1);
  try {
    await expect(recordFactCheckAnswer(promise(1), "false")).rejects.toThrow(
      "no open ending check"
    );
    expect((await checksNow(null)).some((c) => c.ref === promise(1))).toBe(
      false
    );
  } finally {
    undo();
  }
  expect(answeredFactChecks()).toEqual([]);
  reset();
});

test("wrong removes those two ids' link for good and ends the step no more; right retires it", async () => {
  reset();
  linked(2);
  const undo = await ended(2);
  await recordFactCheckAnswer(promise(1), "false");
  await recordFactCheckAnswer(promise(2), "outdated");
  undo();
  // A later batch ties the same ids again: still refused, and ends the step no more.
  linked(1);
  const { linkEndings, moves, refusedAt } = endingsRead(
    new Set([promise(1), promise(2), later(101), later(102)]),
    new Map([
      [later(101), "2026-11-10T00:00:00Z"],
      [later(102), "2026-11-10T00:00:00Z"],
    ]),
    new Map()
  );
  expect(linkEndings.has(promise(1))).toBe(false);
  expect(moves.has(promise(1))).toBe(false);
  expect(refusedAt.get(promise(1))).toBeTruthy();
  expect([...linkEndings.keys()]).toEqual([promise(2)]);
  // His right is the existing outdated word on the open step; his wrong corrects nothing.
  expect(
    readCorrections().map((c) => [
      c.kind,
      "observations" in c ? c.observations : [],
    ])
  ).toEqual([["outdated", [promise(2)]]]);
  reset();
});

test("a reread inherits the earlier step, but stale supporting evidence cannot end it", () => {
  reset();
  linked(2);
  const current = new Set([promise(3), promise(2), later(101), later(103)]);
  const times = new Map(
    [later(101), later(102), later(103)].map((id) => [
      id,
      "2026-11-10T00:00:00Z",
    ])
  );
  const successors = new Map([
    [promise(1), [promise(3)]],
    [later(102), [later(103)]],
  ]);
  expect([
    ...endingsRead(current, times, new Map(), successors).linkEndings.keys(),
  ]).toEqual([promise(3)]);
  reset();
});
