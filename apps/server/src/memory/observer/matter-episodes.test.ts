import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Episode } from "../../records/episode";
import { seedMatterEvents } from "../../test-data/test-matters";
import { NO_DELETIONS } from "../corrections/deletions";
import * as episodeFiles from "../episodes/read-episodes";
import { readMatterById, readOpenMatters } from "../matters/matter-index-reads";
import { showEpisodesToMatters } from "./matter-episodes";
import type { ObserverReaders } from "./matter-observer-readers";
import { unavailable } from "./matter-reread";

// A made-up shop: the plumber was to be paid in cash; the lines read as they arrived stopped at "how much is it?".
const NOW = new Date("2026-12-02T18:00:00.000Z");
const PAY = "matter_0000000000a1";
const TURN = "pendant-9:4@2026-12-02T11:20:00.000Z";
const NEXT_LOOK = "2026-12-20T09:00:00.000Z";
const PAID = "There you go, three hundred, count it.";
const DAY = { from: "2026-12-02", to: "2026-12-02" };
const episode = (what: string): Episode => ({
  copies: [],
  day: "2026-12-02",
  end: "2026-12-02 12:00",
  id: "ep_0000000000e1",
  importance: 2,
  madeBy: {
    engine: "openrouter",
    model: "made-up",
    prompt: "memory-episodes.v11",
    run: "2026-12-02T12-30-00.000Z",
  },
  people: [{ ref: "person:p-one", role: "with" }],
  place: null,
  schemaVersion: 1,
  start: "2026-12-02 11:00",
  title: "The plumber at the shop",
  units: ["unit_333333333333"],
  what,
  within: null,
});
const people = {
  nameOf: () => "P One",
  refOf: (ref: string) => ref,
};
const readers: ObserverReaders = {
  appointments: () => Promise.resolve(unavailable({ kind: "appointments" })),
  openSteps: () => Promise.resolve(new Map()),
  payments: (req) => Promise.resolve(unavailable(req)),
  projects: () => Promise.resolve([]),
  search: (req) => Promise.resolve(unavailable(req)),
  source: () => Promise.resolve(undefined),
  turnsNear: () => Promise.resolve([]),
  unit: (req) =>
    Promise.resolve({
      fresh: { [TURN]: { text: PAID } },
      payload: { text: PAID },
      request: req,
      status: "ok",
    }),
};

let dir = "";
let told = "";
let restore: () => void;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "life-matter-episodes-"));
  told = "P One fixed the leak and was paid 300 euros in cash.";
  const read = spyOn(episodeFiles, "readEpisodeFiles").mockImplementation(() =>
    Promise.resolve([{ day: "2026-12-02", line: episode(told) }])
  );
  restore = () => {
    read.mockRestore();
  };
  seedMatterEvents(
    [
      {
        goal: "The plumber has been paid.",
        id: PAY,
        nextLook: NEXT_LOOK,
        nextStep: { kind: "do", pays: true, text: "Pay the plumber in cash" },
        people: ["person:p-one"],
        primary: {
          at: "2026-12-01T09:00:00.000Z",
          channel: "whatsapp",
          quote: "I'd like cash please",
          ref: "msg:whatsapp|made-up-1",
        },
        title: "Pay the plumber in cash",
      },
    ],
    join(dir, "matter-log.jsonl")
  );
});
afterEach(() => {
  restore();
  rmSync(dir, { force: true, recursive: true });
});

const BEHIND = [
  { accounts: ["ep_0000000000e1"], id: PAY, why: "The plumber was paid." },
];
const show = async (
  actions: unknown[],
  {
    answer = { actions },
    behind = BEHIND,
    isWhole = false,
    mayStart = () => Promise.resolve(true),
    source = readers.source,
  }: {
    answer?: unknown;
    behind?: typeof BEHIND;
    isWhole?: boolean;
    mayStart?: () => Promise<boolean>;
    source?: ObserverReaders["source"];
  } = {}
) => {
  const inputs: unknown[] = [];
  const result = await showEpisodesToMatters(DAY, people, {
    file: join(dir, "matter-log.jsonl"),
    isWhole,
    mayStart,
    now: NOW,
    ask: (input, round) => {
      inputs.push(input);
      if (round === 0) {
        return Promise.resolve({ behind });
      }
      return Promise.resolve(
        round === 1
          ? { need: [{ kind: "unit", unitId: "unit_333333333333" }] }
          : answer
      );
    },
    readers: { ...readers, source },
    shownPath: join(dir, "matter-episodes.json"),
  });
  return { inputs, result };
};
const paid = (ref: string, quote: string) => ({
  action: "close",
  ending: "done",
  id: PAY,
  refs: [{ at: "2026-12-02T11:20:00.000Z", channel: "voice", quote, ref }],
});

it("matter-behind-its-day: the day's account of a conversation ends the matter it settled, on the words it points to", async () => {
  const { inputs, result } = await show([paid(TURN, PAID)]);
  expect(result).toStrictEqual({ behind: 1, changed: 1, episodes: 1 });
  expect(inputs[0]).toMatchObject({
    accounts: [{ id: "ep_0000000000e1", what: told }],
    matters: [{ id: PAY, nextStep: "Pay the plumber in cash" }],
  });
  expect(inputs[1]).toMatchObject({
    items: [
      {
        ref: PAY,
        text: "Read against what happened since, this matter looks behind: The plumber was paid.",
      },
      { channel: "memory", ref: "ep_0000000000e1" },
    ],
    matters: [{ id: PAY }],
  });
  expect(
    readMatterById(PAY, NO_DELETIONS, join(dir, "matter-log.jsonl"))?.closed
      ?.ending
  ).toBe("done");
});

it("matter-behind-its-day: Life's own account never proves a write, nor opens a matter", async () => {
  await show([
    paid("ep_0000000000e1", told),
    {
      action: "open",
      evidence: "strong",
      goal: "The leak is checked.",
      impact: "low",
      matterKey: "leak-check",
      sources: [
        {
          at: "2026-12-02T11:20:00.000Z",
          channel: "voice",
          quote: PAID,
          ref: TURN,
        },
      ],
      title: "Check the leak",
    },
  ]);
  expect(
    readOpenMatters(NO_DELETIONS, join(dir, "matter-log.jsonl")).map(
      (m) => m.id
    )
  ).toStrictEqual([PAY]);
});

it("matter-behind-its-day: an account is read once by day, again when told anew, and by the night", async () => {
  const none = { behind: [] };
  expect((await show([], none)).inputs).toHaveLength(1);
  expect((await show([], none)).inputs).toHaveLength(0);
  expect((await show([], { ...none, isWhole: true })).inputs).toHaveLength(1);
  told = "P One fixed the leak and comes back on Friday for the money.";
  expect((await show([], none)).inputs).toHaveLength(1);
});

it("matter-behind-its-day: only a matter that was asked about is looked at, and its own next look stays", async () => {
  const other = [{ accounts: [], id: "matter_0000000000b2", why: "" }];
  expect((await show([], { behind: other })).inputs).toHaveLength(1);
  await show([], { isWhole: true });
  const left = readMatterById(
    PAY,
    NO_DELETIONS,
    join(dir, "matter-log.jsonl")
  );
  expect(left?.nextLook).toBe(NEXT_LOOK);
  // Not the night's look: the matter is still to be judged, and a passed wait still to be looked at.
  expect(left?.lookedAt).toBeUndefined();
});

it("matter-behind-its-day: an account whose look did not start is shown again by the next pass", async () => {
  let asked = 0;
  const mayStart = () => {
    asked += 1;
    return Promise.resolve(asked === 1);
  };
  expect((await show([], { mayStart })).inputs).toHaveLength(1);
  expect((await show([paid(TURN, PAID)])).result.changed).toBe(1);
  expect((await show([])).inputs).toHaveLength(0);
});

it("matter-behind-its-day: an account whose look gave no readable answer is shown again by the next pass", async () => {
  await show([], { answer: "unreadable" });
  expect((await show([paid(TURN, PAID)])).result.changed).toBe(1);
});

it("matter-behind-its-day: something deleted once the episodes are read stops the pass before its next call", async () => {
  const corrections = await import("../corrections/corrections");
  const stopped = spyOn(corrections, "refuseIfDeletedSince");
  stopped.mockImplementationOnce(() => {});
  stopped.mockImplementationOnce(() => {
    throw new Error("something was deleted during the call: read again");
  });
  try {
    await expect(show([paid(TURN, PAID)])).rejects.toThrow("read again");
  } finally {
    stopped.mockRestore();
  }
  // Nothing was marked shown: the next pass reads them again.
  expect((await show([paid(TURN, PAID)])).result.changed).toBe(1);
});

it("matter-goal-revised: a goal that is no longer true is rewritten where it is stored", async () => {
  await show([
    {
      action: "revise",
      goal: "The invoice for the leak is here.",
      id: PAY,
      nextStep: { kind: "do", text: "Ask for the invoice" },
      sources: [
        {
          at: "2026-12-02T11:20:00.000Z",
          channel: "voice",
          quote: PAID,
          ref: TURN,
        },
      ],
      title: "Get the plumber's invoice",
      watch: {
        expects: "P One sends the invoice",
        triggers: [{ person: "person:p-one" }],
      },
    },
  ]);
  expect(
    readMatterById(PAY, NO_DELETIONS, join(dir, "matter-log.jsonl"))
  ).toMatchObject({
    goal: "The invoice for the leak is here.",
    title: "Get the plumber's invoice",
  });
});

it("episode-look-keeps-protection: a drop resting on the line that raised the matter is refused, one resting on the words of the day is not", async () => {
  const drop = (ref: string, quote: string) => ({
    ...paid(ref, quote),
    ending: "dropped",
  });
  const raised = "I'd like cash please";
  const now = () =>
    readMatterById(PAY, NO_DELETIONS, join(dir, "matter-log.jsonl"));
  await show([drop("msg:whatsapp|made-up-1", raised)], {
    source: () => Promise.resolve({ text: raised }),
  });
  expect(now()).toMatchObject({ lifecycle: "open", nextLook: NEXT_LOOK });
  await show([drop(TURN, PAID)], { isWhole: true });
  expect(now()?.closed?.ending).toBe("dropped");
});

it("episode-look-never-lifts-protection: it may say one of the four, never a lesser reason on a matter not judged yet", async () => {
  const lookSaying = async (followedFor: string) => {
    await show(
      [
        {
          action: "revise",
          followedFor,
          id: PAY,
          sources: [
            {
              at: "2026-12-02T11:20:00.000Z",
              channel: "voice",
              quote: PAID,
              ref: TURN,
            },
          ],
          title: `Pay the plumber (${followedFor})`,
          watch: {
            expects: "P One confirms the payment",
            triggers: [{ person: "person:p-one" }],
          },
        },
      ],
      { isWhole: true }
    );
    const m = readMatterById(PAY, NO_DELETIONS, join(dir, "matter-log.jsonl"));
    expect(m?.title).toBe(`Pay the plumber (${followedFor})`);
    return m?.followedFor;
  };
  expect(await lookSaying("none")).toBeUndefined();
  expect(await lookSaying("instruction")).toBeUndefined();
  expect(await lookSaying("money")).toBe("money");
  expect(await lookSaying("instruction")).toBe("money");
});
