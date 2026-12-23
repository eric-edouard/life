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

import { clock, MIN } from "../../core/clock";
import * as models from "../../models/llm";
import type { PersonVisualInput } from "./person-visuals";
import {
  drawPersonVisuals,
  PERSON_VISUALS_DIR,
  personVisualHashOf,
  personVisualRefsOf,
  readPersonVisual,
  requireSupported,
} from "./person-visuals";

// The pass's own rules, over made-up people and a stubbed model.

const ANA = "person:test-ana";
const BEN = "person:test-ben";
const inputOf = (markdown: string): PersonVisualInput => ({
  kind: "person",
  name: "Test Ana",
  texts: [
    {
      label: "situation",
      passages: [{ cites: ["ep_111222333444"], markdown }],
    },
  ],
});
const TEXT = "Ana owes you €1,250 for the stall, due 12 March 2027.";
const drawn = (html: string, more: object = {}) => ({
  visual: { fallback: "The stall", html, ...more },
});
const fileOf = (ref: string) =>
  join(PERSON_VISUALS_DIR, `${ref.slice("person:".length)}.json`);

let shown = new Map<string, PersonVisualInput | Error>();
const pass = (isEveryone = true) =>
  drawPersonVisuals({
    canOpenRef: () => Promise.resolve(true),
    isEveryone,
    readInput: (ref) => {
      const input = shown.get(ref);
      return input instanceof Error
        ? Promise.reject(input)
        : Promise.resolve(input);
    },
    subjects: [...shown.keys()],
  });

let ask = spyOn(models, "askOnce");
beforeEach(() => {
  shown = new Map([[ANA, inputOf(TEXT)]]);
  ask = spyOn(models, "askOnce").mockResolvedValue(drawn("<p>€1,250</p>"));
});
afterEach(() => {
  setSystemTime();
  ask.mockRestore();
  rmSync(PERSON_VISUALS_DIR, { force: true, recursive: true });
});

test("unchanged text asks nothing, a judged-plain page too, and changed text draws again", async () => {
  expect((await pass()).generated).toBe(1);
  await pass();
  expect(ask).toHaveBeenCalledTimes(1);

  const changed = inputOf(`${TEXT} You meet on 3 March.`);
  shown.set(ANA, changed);
  ask.mockResolvedValue({ visual: null });
  expect((await pass()).plain).toBe(1);
  await pass();
  expect(ask).toHaveBeenCalledTimes(2);
  expect(readPersonVisual(ANA, changed)).toEqual({ visual: null });
});

test("any text, its label, whose it is, the name and the kind are all in the key; the clock is not", async () => {
  const base = inputOf(TEXT);
  const keys = [
    base,
    { ...base, name: "Ana B" },
    { ...base, kind: "organization" as const },
    {
      ...base,
      texts: [...base.texts, { label: "story" as const, passages: [] }],
    },
    { ...base, texts: base.texts.map((t) => ({ ...t, name: "Garden" })) },
  ].map(personVisualHashOf);
  expect(new Set(keys).size).toBe(keys.length);

  await pass();
  setSystemTime(new Date(clock().getTime() + 40 * 24 * 60 * MIN));
  await pass();
  expect(ask).toHaveBeenCalledTimes(1);
});

test("words deleted before the call are never sent, and words deleted during it are never kept", async () => {
  // Two are drawn at once: the third waits, and loses its text meanwhile.
  const late = "person:test-late";
  const inputs = new Map([
    [ANA, inputOf(TEXT)],
    [BEN, inputOf("Ben is moving.")],
    [late, inputOf("The secret beacon.")],
  ]);
  let deletedOnce = false;
  ask.mockResolvedValue(drawn("<p>Fine</p>"));
  const readInput = (ref: string) => {
    // The first read once a call is out: what he deleted while it ran.
    if (!deletedOnce && ask.mock.calls.length > 0) {
      deletedOnce = true;
      inputs.delete(late);
      inputs.set(ANA, inputOf("Ana is well."));
    }
    return Promise.resolve(inputs.get(ref));
  };
  const subjects = [...inputs.keys()];
  await drawPersonVisuals({
    canOpenRef: () => Promise.resolve(true),
    isEveryone: true,
    readInput,
    subjects,
  });
  expect(JSON.stringify(ask.mock.calls)).not.toContain("beacon");
  expect(existsSync(fileOf(late))).toBe(false);
  expect(existsSync(fileOf(ANA))).toBe(false);
  expect(existsSync(fileOf(BEN))).toBe(true);
});

test("a number the text doesn't hold is refused wherever it shows, and a ref's digits back nothing", () => {
  const input = inputOf(`${TEXT} [The talk](life:ep_777888999000)`);
  const check =
    (html: string, more: object = {}) =>
    () => {
      requireSupported({ fallback: "The stall", html, ...more }, input);
    };
  expect(check("<p>€1&#160;250 by 12 March 2027</p>")).not.toThrow();
  // Sizes and colors are no claim.
  expect(
    check('<style>p{width:320px;color:#123456}</style><svg width="340"></svg>')
  ).not.toThrow();
  for (const html of [
    "<p>€1,350</p>",
    "<p>in 2026</p>",
    "<p>777</p>",
    "<p>111222333444</p>",
    '<svg aria-label="1350 euros"></svg>',
    '<style>p::after{content:"1350"}</style>',
    "<p id=x></p><script>x.textContent = 1000 + 350</script>",
  ]) {
    expect(check(html), html).toThrow();
  }
  expect(check("<p>Ana</p>", { title: "€1,350" })).toThrow();
  expect(check("<p>Ana</p>", { fallback: "€1,350" })).toThrow();
});

test("a drawing with a wrong number is a failed try: asked twice, five minutes apart, then left as text", async () => {
  shown.set(ANA, inputOf(`${TEXT} Twice.`));
  ask.mockResolvedValue(drawn("<p>€9,999</p>"));
  const start = clock().getTime();
  expect((await pass()).failed).toBe(1);
  await pass();
  expect(ask).toHaveBeenCalledTimes(1);
  for (const minutes of [6, 12, 60]) {
    setSystemTime(new Date(start + minutes * MIN));
    await pass();
  }
  expect(ask).toHaveBeenCalledTimes(2);
  expect(existsSync(fileOf(ANA))).toBe(false);
});

test("three failures in a row end the pass, and every call has its time limit", async () => {
  shown = new Map(
    Array.from({ length: 8 }, (_, i) => [
      `person:test-${i}`,
      inputOf(`Person ${i} is away.`),
    ])
  );
  ask.mockRejectedValue(new Error("no answer"));
  // Two run at once, so one more may already be under way.
  expect((await pass()).failed).toBeLessThanOrEqual(4);
  expect(ask.mock.calls[0]?.[0].timeoutMs).toBe(3 * MIN);
});

test("a page with nothing to show, or no longer there, loses its file; one that can't be read keeps it", async () => {
  shown.set(BEN, inputOf("Ben is moving."));
  ask.mockResolvedValue(drawn("<p>Fine</p>"));
  await pass();
  shown.set(ANA, new Error("a history in a shape this version does not know"));
  shown.delete(BEN);
  await pass();
  expect(existsSync(fileOf(BEN))).toBe(false);
  expect(readPersonVisual(ANA, inputOf(TEXT))?.visual?.html).toBe(
    "<p>Fine</p>"
  );
  // Drawing one alone removes no one else's.
  shown = new Map([[BEN, inputOf("Ben has moved.")]]);
  await pass(false);
  expect(existsSync(fileOf(ANA))).toBe(true);
});

test("a drawing links only what its texts cite or link", async () => {
  const input = inputOf(`${TEXT} [The talk](life:ep_777888999000)`);
  shown.set(ANA, input);
  expect(personVisualRefsOf(input)).toEqual([
    "ep_111222333444",
    "ep_777888999000",
  ]);
  ask.mockResolvedValue(
    drawn("<p>Ana</p>", {
      refs: ["life:ep_777888999000", "life:ep_000000000000"],
    })
  );
  await pass();
  expect(readPersonVisual(ANA, input)?.visual?.refs).toEqual([
    "life:ep_777888999000",
  ]);
});
