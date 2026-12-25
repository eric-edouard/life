import {
  afterEach,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { clock, DAY } from "../../core/clock";
import * as models from "../../models/llm";
import * as corrections from "../corrections/corrections";
import { dayNow } from "../time/zone-store";
import type { MatterBriefingInput } from "./matter-briefing-pass";
import {
  checkedBriefing,
  MATTER_BRIEFINGS_DIR,
  readMatterBriefing,
  writeMatterBriefings,
} from "./matter-briefing-pass";

// The pass's own rules, over a made-up move and a stubbed model.

const PIANO = "matter_00000000a001";
const CALL = "dec_00000000c001";
const TIMES = "dec_00000000c002";
const LINK = "life:msg:whatsapp|piano";

const inputOf = (
  body = "The lift is held until the evening. The movers asked €1,250.",
  requestRefs: string[] = [CALL, TIMES],
  hiddenSources: string[] = []
): MatterBriefingInput => ({
  shownUnder: { hiddenSources, requestRefs },
  told: {
    allowedRefs: [LINK],
    body,
    control: "life",
    deadline: null,
    goal: "The piano is in the new flat",
    id: PIANO,
    lifecycle: "open",
    name: "Move Rowan's piano to the new flat",
    nextStep: null,
    people: [],
    requests: requestRefs.map((ref) => ({
      deadline: null,
      isDraft: false,
      question: `About ${ref === CALL ? "the movers" : "the lift times"}?`,
      title: ref === CALL ? "Call the movers" : "Send Avery the lift times",
      why: null,
    })),
    sources: [],
    status: "moving",
    steps: [],
    unknowns: [],
    watch: null,
  },
});
const LIFT = { date: null, text: "It is held for you.", title: "Lift booking" };
const said = (more: object = {}) => ({
  headline: "Two calls, then the piano can move.",
  parts: [LIFT],
  visual: {
    fallback: "The lift, then the van.",
    html: "<div>lift</div>",
    refs: [LINK, "life:msg:whatsapp|made-up"],
    title: "The move",
  },
  ...more,
});
const file = join(MATTER_BRIEFINGS_DIR, `${PIANO}.json`);

let input: MatterBriefingInput | undefined;
let ask = spyOn(models, "askOnce");
const pass = () =>
  writeMatterBriefings({
    canOpenRef: () => Promise.resolve(true),
    isEveryone: true,
    mayAsk: () => Promise.resolve(true),
    readInput: () => Promise.resolve(input),
    subjects: [PIANO],
  });
const shown = (now = input) => now && readMatterBriefing(PIANO, now);

beforeEach(() => {
  input = inputOf();
  ask = spyOn(models, "askOnce").mockResolvedValue(said());
});
afterEach(() => {
  setSystemTime();
  ask.mockRestore();
  rmSync(MATTER_BRIEFINGS_DIR, { force: true, recursive: true });
});

test("an unchanged matter asks nothing, and one that moved on keeps its words until they are written again", async () => {
  expect((await pass()).written).toBe(1);
  await pass();
  expect(ask).toHaveBeenCalledTimes(1);
  // Only links it was allowed are kept.
  expect(shown()?.visual?.refs).toEqual([LINK]);

  input = inputOf("The lift is held until noon.");
  expect(shown()?.headline).toBe("Two calls, then the piano can move.");
  ask.mockResolvedValue(said({ headline: "The lift closes at noon." }));
  await pass();
  expect(ask).toHaveBeenCalledTimes(2);
  expect(shown()?.headline).toBe("The lift closes at noon.");
});

test("once a request is answered or asked, its sentence and drawing go at once and its pieces stay", async () => {
  await pass();
  for (const refs of [[TIMES], [CALL, TIMES, "dec_00000000c003"], []]) {
    expect(shown(inputOf(undefined, refs)), refs.join(", ")).toEqual({
      parts: [LIFT],
      visual: null,
    });
  }
  // The same requests in another order are the same requests.
  expect(shown(inputOf(undefined, [TIMES, CALL]))?.headline).toBeDefined();
});

test("a deletion or a hidden source takes all of it once the matter reads otherwise; a closed matter's goes", async () => {
  await pass();
  const moved = inputOf("The lift is free.");
  expect(shown(moved)).toBeDefined();
  expect(shown(inputOf("The lift is free.", [CALL, TIMES], ["whatsapp"]))).toBe(
    undefined
  );
  const deleted = spyOn(corrections, "hasDeletedSince").mockReturnValue(true);
  try {
    expect(shown(moved)).toBeUndefined();
    // The same words, read again after the deletion: nothing of it was in them.
    expect(shown()).toBeDefined();
  } finally {
    deleted.mockRestore();
  }
  input = undefined;
  await pass();
  expect(existsSync(file)).toBe(false);
  expect(ask).toHaveBeenCalledTimes(1);
});

test("a day it names has passed: written again once, not at every pass", async () => {
  const today = dayNow();
  ask.mockResolvedValue(said({ parts: [{ ...LIFT, date: today }] }));
  await pass();
  await pass();
  expect(ask).toHaveBeenCalledTimes(1);
  setSystemTime(new Date(clock().getTime() + 2 * DAY));
  await pass();
  await pass();
  expect(ask).toHaveBeenCalledTimes(2);
});

test("an active watch with no dated parts or deadlines refreshes when the local day rolls over", async () => {
  input = {
    ...inputOf("Recurring owner_day check.", []),
    told: {
      ...inputOf("Recurring owner_day check.", []).told,
      watch: { expects: "Daily summary", until: null, who: null },
    },
  };
  ask.mockResolvedValue(said({ headline: "Waiting for today's check." }));
  await pass();
  await pass();
  expect(ask).toHaveBeenCalledTimes(1);

  setSystemTime(new Date(clock().getTime() + DAY));
  ask.mockResolvedValue(said({ headline: "Waiting for the new day's check." }));
  await pass();
  await pass();
  expect(ask).toHaveBeenCalledTimes(2);
  expect(shown()?.headline).toBe("Waiting for the new day's check.");
});

test("a reply with an id of Life's, a made-up amount or a wrong shape is refused; the matter's own amount is not", () => {
  const check = (more: object) => () => checkedBriefing(said(more), inputOf());
  expect(check({ headline: "The movers want €1,250." })).not.toThrow();
  expect(check({ headline: "The movers want €1,350." })).toThrow("number");
  expect(check({ headline: `Answer ${CALL} first.` })).toThrow("id");
  expect(
    check({ parts: [{ ...LIFT, text: "See obs_0a1b2c3d4e5f." }] })
  ).toThrow("id");
  expect(check({ parts: [{ ...LIFT, date: "30 December" }] })).toThrow();
  // A drawing's own words are read aloud and shown when it can't draw.
  const drawing = { fallback: "Two calls left.", html: "<p>2</p>" };
  expect(check({ visual: drawing })).not.toThrow();
  expect(check({ visual: { ...drawing, fallback: "€1,350 left." } })).toThrow(
    "number"
  );
  expect(check({ visual: { ...drawing, title: `After ${CALL}` } })).toThrow(
    "id"
  );
  expect(check({ headline: "" })).toThrow();
});
