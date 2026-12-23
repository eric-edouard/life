import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { matterNowFixture } from "@life/server/src/test-data/test-matters";

import type { SampleItem, Verdict } from "./compare-observer-prompts";
import {
  cutAtArrival,
  digestOf,
  doneIn,
  isInCheckout,
  judge,
  parseSample,
  readersOf,
  reportOf,
} from "./compare-observer-prompts";

// No model call: made-up sample, made-up answers.

const ARRIVED = "2026-12-02T10:00:00Z";
const LINE = {
  at: "2026-12-02T09:00:00Z",
  channel: "whatsapp",
  chat: "33600000001@s.whatsapp.net",
  people: ["person:p-one"],
  ref: "msg:whatsapp|m1",
  text: "09:00 P One: Can you pay invoice 42819 (250 EUR) by Friday?",
};
const itemWith = (over: object = {}): SampleItem => {
  const [item] = parseSample(
    JSON.stringify([
      { arrivedAt: ARRIVED, id: "one", items: [LINE], kind: "money", ...over },
    ])
  );
  if (!item) {
    throw new Error("missing sample item");
  }
  return item;
};
const record = (ref: string, at: string, text: string) => ({
  at,
  channel: "whatsapp",
  ref,
  text,
});

test("reads-cut-at-arrival: a line or record of after the arrival is never shown", async () => {
  const item = cutAtArrival(
    itemWith({
      items: [LINE, { ...LINE, at: "2026-12-03T09:00:00Z", ref: "late" }],
      records: [
        record("msg:whatsapp|before", "2026-12-01T09:00:00Z", "invoice sent"),
        record("msg:whatsapp|after", "2026-12-04T09:00:00Z", "invoice paid"),
      ],
    })
  );
  expect(item.items.map((i) => i.ref)).toEqual([LINE.ref]);
  const found = await readersOf(item).search({
    kind: "search",
    query: "invoice",
  });
  expect(Object.keys(found.fresh)).toEqual(["msg:whatsapp|before"]);
  expect(() =>
    cutAtArrival(
      itemWith({
        matters: [
          { id: "matter_0000000000c1", lastEventAt: "2026-12-03T09:00:00Z" },
        ],
      })
    )
  ).toThrow("was changed after the item arrived");
});

const open = {
  action: "open",
  evidence: "strong",
  goal: "Pay invoice 42819",
  impact: "medium",
  matterKey: "invoice-42819",
  sources: [
    {
      at: LINE.at,
      channel: "whatsapp",
      quote: "Can you pay invoice 42819 (250 EUR) by Friday?",
      ref: LINE.ref,
    },
  ],
  steps: [{ kind: "to_do", ref: LINE.ref, text: "Pay invoice 42819" }],
  title: "Pay invoice 42819",
};
const judged = (actions: unknown, item = itemWith()) =>
  judge(
    item,
    { arm: "old", digest: "d" },
    () => Promise.resolve({ actions }),
    () => Promise.resolve({ input: 7, output: 3 })
  );

test("an open counts as followed with or without its reason, nothing opened as not", async () => {
  expect(await judged([open])).toMatchObject({
    isFollowed: true,
    matters: [{ followedFor: null, title: "Pay invoice 42819" }],
    opened: true,
    tokens: { input: 7, output: 3 },
  });
  expect(await judged([{ ...open, followedFor: "money" }])).toMatchObject({
    matters: [{ followedFor: "money" }],
  });
  expect(await judged([])).toMatchObject({ isFollowed: false, opened: false });
});

test("touched-is-not-followed: a matter he has counts only when it stays open and cites the item", async () => {
  const matter = matterNowFixture({
    at: "2026-12-01T09:00:00Z",
    goal: "Invoice 42819 is paid",
    id: "matter_0000000000c2",
    origin: "inferred",
    people: ["person:p-one"],
    primary: { at: "2026-12-01T09:00:00Z", ref: "msg:whatsapp|m0" },
    steps: [{ kind: "to_do", ref: "msg:whatsapp|m0" }],
  });
  const item = {
    ...itemWith({
      records: [
        record("msg:whatsapp|m0", "2026-12-01T09:00:00Z", "Invoice 42819"),
      ],
    }),
    matters: [matter],
  };
  const on = (ref: string, at: string) => ({ at, channel: "whatsapp", ref });
  const revise = (source: object) => ({
    action: "revise",
    id: matter.id,
    sources: [source],
    title: "Pay the supplier",
  });
  const own = on("msg:whatsapp|m0", "2026-12-01T09:00:00Z");
  const cited = {
    ...on(LINE.ref, LINE.at),
    quote: "Can you pay invoice 42819 (250 EUR) by Friday?",
  };
  expect(await judged([revise(cited)], item)).toMatchObject({
    isFollowed: true,
    opened: false,
  });
  expect(await judged([revise(own)], item)).toMatchObject({
    isFollowed: false,
    rejected: 0,
  });
  expect(
    await judged(
      [{ action: "close", ending: "done", id: matter.id, refs: [cited] }],
      item
    )
  ).toMatchObject({ isFollowed: false });
});

test("a verdict is reused only for the same prompt, engine and item, and never one that failed", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-compare-"));
  try {
    const llm = { engine: "openrouter", model: "one" };
    const same = digestOf("prompt", llm, itemWith());
    expect(digestOf("prompt", llm, itemWith())).toBe(same);
    expect(digestOf("other", llm, itemWith())).not.toBe(same);
    expect(digestOf("prompt", { ...llm, model: "two" }, itemWith())).not.toBe(
      same
    );
    const line = (digest: string, error?: string) =>
      JSON.stringify({
        arm: "old",
        digest,
        error,
        heldBack: false,
        id: "one",
        isFollowed: true,
        kind: "money",
        matters: [],
        opened: true,
        rejected: 0,
        rounds: 1,
        tokens: { input: 1, output: 1 },
      });
    const file = join(dir, "verdicts.jsonl");
    writeFileSync(
      file,
      [line(same), line("stale"), line(same, "down")].join("\n")
    );
    expect(doneIn(file, new Set([same]))).toHaveLength(1);
    expect(isInCheckout(file)).toBe(false);
    expect(isInCheckout(join(LIFE_CODE_DIR, "docs", "verdicts.jsonl"))).toBe(
      true
    );
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("failed-call-is-no-verdict: a call that failed is listed as failed, never as a miss or as quiet", async () => {
  const failed = await judge(
    itemWith(),
    { arm: "new", digest: "d" },
    () => Promise.reject(new Error("no answer")),
    () => Promise.resolve({ input: 0, output: 0 })
  );
  expect(failed.error).toBeDefined();
  expect(reportOf([failed])).toMatchObject([
    { failed: ["one"], missed: [], real: 0 },
  ]);
});

test("the report splits misses and noise by prompt, the held-back part apart", () => {
  const verdict = (over: Partial<Verdict>): Verdict => ({
    arm: "new",
    digest: "d",
    heldBack: false,
    id: "x",
    isFollowed: false,
    kind: "noise",
    matters: [],
    opened: false,
    rejected: 0,
    rejections: [],
    replies: [],
    rounds: 1,
    tokens: { input: 10, output: 1 },
    ...over,
  });
  expect(
    reportOf([
      verdict({ id: "a", kind: "legal" }),
      verdict({ id: "b", isFollowed: true, opened: true }),
      verdict({ id: "c" }),
      verdict({ heldBack: true, id: "d", isFollowed: true, kind: "health" }),
    ])
  ).toEqual([
    {
      arm: "new",
      failed: [],
      heldBack: false,
      missed: [{ id: "a", kind: "legal" }],
      noise: 2,
      noiseOpened: ["b"],
      real: 1,
      tokens: { input: 30, output: 3 },
    },
    {
      arm: "new",
      failed: [],
      heldBack: true,
      missed: [],
      noise: 0,
      noiseOpened: [],
      real: 1,
      tokens: { input: 10, output: 1 },
    },
  ]);
});
