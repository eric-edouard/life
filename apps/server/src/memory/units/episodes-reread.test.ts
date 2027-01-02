import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import * as files from "../../core/jsonl";
import { readSettings, setSettings } from "../../core/settings";
import type { AskOnceOptions } from "../../models/contract/model-call";
import type { LocalPhotoCall } from "../../models/providers/local-photo";
import { madeBy, unit, verdict } from "../../test-data/record-fixtures";
import { recordCorrection } from "../corrections/record-corrections";
import { EPISODES_PROMPT, episodes } from "../episodes/episodes";
import { loadTruth } from "../identity/read-truth";
import { CORRECTIONS, EPISODES, INFERRED, MEMORY } from "../store/memory-paths";
import type { Evidence } from "./gather";
import { gather } from "./gather";
import * as memoryFiles from "./record-verdicts";
import { appendVerdicts } from "./record-verdicts";

// Regression case: empty-reread-keeps-day
test("empty-reread-keeps-day: a reread whose reply judges none of its new units fails and leaves the stored day as it was (#1852)", async () => {
  const { sources } = readSettings();
  const date = "2026-10-22";
  const a = unit({
    date,
    end: `${date}T09:00:00.000Z`,
    id: "unit_0000000000a1",
    source: "notes",
    start: `${date}T09:00:00.000Z`,
  });
  const oldMadeBy = { ...madeBy, prompt: "memory-episodes.v1" };
  const path = join(EPISODES, `${date}.jsonl`);
  const previous = `${JSON.stringify({
    copies: [],
    day: date,
    end: date,
    id: "ep_0000000000a1",
    importance: 2,
    madeBy: oldMadeBy,
    people: [],
    place: null,
    schemaVersion: 1,
    start: date,
    title: "Dinner plans",
    units: [a.id],
    what: "Booked dinner.",
    within: null,
  })}\n`;
  const llm = await import("../../models/llm");
  const ask = spyOn(llm, "askOnce").mockResolvedValue({});
  try {
    setSettings({ sources: [] });
    await Bun.write(path, previous);
    appendVerdicts([verdict(a, { madeBy: oldMadeBy })]);
    const evidence = {
      ...(await gather(
        { from: date, to: date },
        { resolve: () => null, truth: await loadTruth() },
        { files: false }
      )),
      built: [{ messages: [], text: "Booked dinner.", unit: a }],
    };
    expect(await episodes(evidence)).toMatchObject({ failed: 1, read: 0 });
    expect(await Bun.file(path).text()).toBe(previous);
    // Nor a reply judging only a unit it was shown as already judged.
    const b = { ...a, id: "unit_0000000000a2" };
    appendVerdicts([
      verdict(b, { madeBy: { ...madeBy, prompt: EPISODES_PROMPT } }),
    ]);
    ask.mockResolvedValue({
      verdicts: [{ id: b.id, importance: 2, reason: "r", type: "news" }],
    });
    const both = {
      ...evidence,
      built: [a, b].map((u) => ({ messages: [], text: "Booked.", unit: u })),
    };
    expect(await episodes(both)).toMatchObject({ failed: 1, read: 0 });
    expect(await Bun.file(path).text()).toBe(previous);
  } finally {
    ask.mockRestore();
    setSettings({ sources });
    rmSync(path, { force: true });
    rmSync(join(MEMORY, "verdicts.jsonl"), { force: true });
  }
});

/** A day of one new unit, its stored episode `id` made by `prompt`; `run` with the model's reply mocked by `reply`. */
async function oneDay(
  prompt: string,
  reply: (...args: unknown[]) => Promise<unknown>,
  run: (o: {
    evidence: Evidence;
    path: string;
    previous: string;
  }) => Promise<void>
) {
  const { sources } = readSettings();
  const date = "2026-10-23";
  const a = unit({
    date,
    end: `${date}T09:00:00.000Z`,
    id: "unit_0000000000b1",
    source: "notes",
    start: `${date}T09:00:00.000Z`,
  });
  const path = join(EPISODES, `${date}.jsonl`);
  const previous = `${JSON.stringify({
    copies: [],
    day: date,
    end: date,
    id: "ep_0000000000b1",
    importance: 2,
    madeBy: { ...madeBy, prompt },
    people: [],
    place: null,
    schemaVersion: 1,
    start: date,
    title: "Garden work",
    units: [a.id],
    what: "Mended the fence.",
    within: null,
  })}\n`;
  const llm = await import("../../models/llm");
  function answer(o: LocalPhotoCall): Promise<string>;
  function answer(o: AskOnceOptions, retried?: boolean): Promise<unknown>;
  function answer(...args: unknown[]): Promise<unknown> {
    return reply(...args);
  }
  const ask = spyOn(llm, "askOnce").mockImplementation(answer);
  try {
    setSettings({ sources: [] });
    await Bun.write(path, previous);
    const evidence = {
      ...(await gather(
        { from: date, to: date },
        { resolve: () => null, truth: await loadTruth() },
        { files: false }
      )),
      built: [{ messages: [], text: "Mended the fence.", unit: a }],
    };
    await run({ evidence, path, previous });
  } finally {
    ask.mockRestore();
    setSettings({ sources });
    for (const f of [path, join(MEMORY, "verdicts.jsonl"), CORRECTIONS]) {
      rmSync(f, { force: true });
    }
  }
}

const judged = {
  verdicts: [
    { id: "unit_0000000000b1", importance: 2, reason: "r", type: "news" },
  ],
};

// Regression case: episodes-reply-without-episodes-refused (#2581): a reply with no `episodes` read as none, so a day
// read again under a new prompt was replaced by nothing.
test("episodes-reply-without-episodes-refused: a reply with verdicts and no episodes fails and leaves the day as it was", async () => {
  await oneDay(
    "memory-episodes.v1",
    () => Promise.resolve(judged),
    async ({ evidence, path, previous }) => {
      expect(await episodes(evidence)).toMatchObject({ failed: 1, read: 0 });
      expect(await Bun.file(path).text()).toBe(previous);
    }
  );
});

// Regression case: episodes-people-inferred-before-verdicts (#2581): the verdicts mark the day read, so a failure
// between them and the people lost the day's people for good.
test("episodes-people-inferred-before-verdicts: the day's people are written before its verdicts", async () => {
  const fileOf = spyOn(files, "appendJsonl");
  const marking = spyOn(memoryFiles, "appendVerdicts").mockImplementation(
    () => {
      throw new Error("disk full");
    }
  );
  try {
    await oneDay(
      "memory-episodes.v1",
      () => Promise.resolve({ ...judged, episodes: [] }),
      async ({ evidence }) => {
        await expect(episodes(evidence)).rejects.toThrow("disk full");
      }
    );
    expect(fileOf.mock.calls.map(([f]) => f)).toContain(INFERRED);
  } finally {
    fileOf.mockRestore();
    marking.mockRestore();
  }
});

// Regression case: episodes-corrections-read-at-write (#2581): his corrections were read before the model call, so an
// episode he hid during it was dropped as `gone`, and his hide lost what it points at.
test("episodes-corrections-read-at-write: an episode he hides during the model call stays in the day's file", async () => {
  await oneDay(
    EPISODES_PROMPT,
    async () => {
      await recordCorrection({
        kind: "not-important",
        observations: ["ep_0000000000b1"],
      });
      return { ...judged, episodes: [], gone: ["ep_0000000000b1"] };
    },
    async ({ evidence, path }) => {
      expect(await episodes(evidence)).toMatchObject({ read: 1 });
      expect(await Bun.file(path).text()).toContain("ep_0000000000b1");
    }
  );
});

// Regression case: episodes-earlier-sees-fresh-corrections: `earlier` was built from his corrections read once before
// the run, so an episode he hid while day 1 was read was still shown to day 2's call as standing.
test("episodes-earlier-sees-fresh-corrections: an episode he hides while one day is read is not shown to the next day's call", async () => {
  const day2 = "2026-10-24";
  const b = unit({
    date: day2,
    end: `${day2}T09:00:00.000Z`,
    id: "unit_0000000000b2",
    source: "notes",
    start: `${day2}T09:00:00.000Z`,
  });
  const calls: unknown[][] = [];
  await oneDay(
    EPISODES_PROMPT,
    async (...args: unknown[]) => {
      calls.push(args);
      if (calls.length === 1) {
        await recordCorrection({
          kind: "not-important",
          observations: ["ep_0000000000b1"],
        });
        return { ...judged, episodes: [] };
      }
      return {
        episodes: [],
        verdicts: [{ id: b.id, importance: 2, reason: "r", type: "news" }],
      };
    },
    async ({ evidence }) => {
      const both = {
        ...evidence,
        built: [
          ...evidence.built,
          { messages: [], text: "Watered the roses.", unit: b },
        ],
      };
      try {
        expect(await episodes(both)).toMatchObject({ read: 2 });
        expect(calls).toHaveLength(2);
        expect(JSON.stringify(calls[1])).not.toContain("ep_0000000000b1");
      } finally {
        rmSync(join(EPISODES, `${day2}.jsonl`), { force: true });
      }
    }
  );
});

test("bounded episodes resume at the next unread day", async () => {
  const date = "2026-10-24";
  const b = unit({ date, id: "unit_0000000000c2", source: "notes" });
  let calls = 0;
  await oneDay(
    EPISODES_PROMPT,
    () =>
      Promise.resolve({
        episodes: [],
        verdicts:
          calls++ === 0
            ? judged.verdicts
            : [{ ...judged.verdicts[0], id: b.id }],
      }),
    async ({ evidence }) => {
      const both = {
        ...evidence,
        built: [
          ...evidence.built,
          { messages: [], text: "Watered the roses.", unit: b },
        ],
      };
      try {
        for (const read of [1, 1, 0]) {
          expect(await episodes(both, 1)).toMatchObject({ failed: 0, read });
        }
        expect(calls).toBe(2);
      } finally {
        rmSync(join(EPISODES, `${date}.jsonl`), { force: true });
      }
    }
  );
});
