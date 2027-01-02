import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { FactCheck } from "../../records/fact-check";
import { FactCheckAnswer } from "../../records/fact-check-answer";
import type { Observation } from "../../records/observation";
import { buildIndex } from "../../test-data/build-index";
import { madeBy, unit as unitFixture } from "../../test-data/record-fixtures";
import {
  answeredFactChecks,
  readFactCheckAnswers,
} from "../corrections/corrections";
import { readEpisodeFiles } from "../episodes/read-episodes";
import {
  readObservationStatusInputs,
  readOrigins,
} from "../observations/observation-status";
import { readUnit, readUnitsFor } from "../units/read-units";
import {
  EPISODES,
  FACT_CHECK_ANSWERS,
  FACT_CHECKS,
  INDEX,
  OBSERVATIONS,
  UNITS,
} from "./memory-paths";

test("a fact check is rated only once he was shown it, with his why; the eval reads partly and skip as nothing, outdated as true", () => {
  const shown = (ref: string) => ({
    at: "2026-10-29T21:00:00Z",
    date: "2026-10-28",
    group: "episodes" as const,
    kind: "fact" as const,
    ref,
    schemaVersion: 1 as const,
    source: null,
    text: `fact ${ref}`,
    units: ["unit_000000000000"],
  });
  const [right, half, old, passed] = [
    "obs_fac700000001",
    "obs_fac700000002",
    "obs_fac700000003",
    "obs_fac700000004",
  ] as const;
  appendJsonl(FACT_CHECKS, FactCheck, [
    shown(right),
    shown(half),
    shown(old),
    shown(passed),
  ]);
  const answer = (ref: string, a: FactCheckAnswer["answer"], note?: string) =>
    appendJsonl(FACT_CHECK_ANSWERS, FactCheckAnswer, [
      {
        answer: a,
        at: "2026-10-30T09:00:00.000Z",
        ...(typeof note === "string" && note !== "" ? { note } : {}),
        ref,
        schemaVersion: 1,
      },
    ]);
  answer(right, "true");
  answer(half, "partly", "it was Tuesday");
  answer(old, "outdated");
  answer(passed, "skip");
  expect(readFactCheckAnswers().get(half)?.note).toBe("it was Tuesday");
  const facts = new Map(answeredFactChecks().map((f) => [f.id, f]));
  expect([right, half, old, passed].map((r) => facts.get(r)?.true)).toEqual([
    true,
    undefined,
    true,
    undefined,
  ]);
  expect(facts.get(old)?.outdated).toBe(true);
});

test("unit references read only indexed or cited days; a missing index entry checks only recent days; origins preserve standing", async () => {
  const indexed = unitFixture({ date: "2001-10-20", id: "unit_00000000000a" });
  const newer = unitFixture({ date: "2026-10-21", id: "unit_00000000000b" });
  mkdirSync(UNITS, { recursive: true });
  mkdirSync(dirname(INDEX), { recursive: true });
  try {
    for (const u of [indexed, newer]) {
      writeFileSync(join(UNITS, `${u.date}.jsonl`), `${JSON.stringify(u)}\n`);
    }
    // Historical files unrelated to a reference must never be opened, including for a missing id.
    writeFileSync(join(UNITS, "1999-01-01.jsonl"), "not JSON\n");
    for (let day = 1; day <= 7; day += 1) {
      writeFileSync(
        join(UNITS, `2026-10-${String(day + 10).padStart(2, "0")}.jsonl`),
        "\n"
      );
    }
    const statusInputs = {
      corrections: [],
      live: new Set<string>(),
      retired: new Map(),
      standing: new Map(),
    };
    buildIndex([], INDEX, statusInputs, [{ unit: indexed }]);
    expect(
      readUnitsFor([indexed.id, newer.id], [newer.date, newer.date])
    ).toEqual([indexed, newer]);
    expect(readUnitsFor(["unit_00000000000c"])).toEqual([]);
    expect(await readUnit(indexed.id)).toEqual(indexed);
    expect(await readUnit(newer.id)).toEqual(newer);
    expect(await readUnit("unit_00000000000c")).toBeUndefined();
    rmSync(join(UNITS, "1999-01-01.jsonl"));
    const fact = (id: string, unitId: string): Observation => ({
      area: null,
      at: "2026-10-20T10:00:00.000Z",
      confidence: 1,
      date: "2026-10-20",
      id,
      importance: 2,
      madeBy: { ...madeBy, unitHash: indexed.hash },
      quote: "q",
      schemaVersion: 1,
      source: { channel: "voice", ref: "j:0@x" },
      speaker: "person:me",
      subjects: [],
      text: "t",
      type: "to_do",
      tz: "UTC",
      unit: unitId,
      validFrom: null,
      validTo: null,
      when: null,
    });
    const facts = [
      fact("obs_00000000000a", indexed.id),
      fact("obs_00000000000b", "unit_0000000000ff"),
    ];
    mkdirSync(OBSERVATIONS, { recursive: true });
    writeFileSync(
      join(OBSERVATIONS, "2026-10.jsonl"),
      `${facts.map((o) => JSON.stringify(o)).join("\n\n")}\n`
    );
    const origins = await readOrigins();
    expect(origins.get("2026-10.jsonl")?.map((o) => o.n)).toEqual([0, 2]);
    expect(await readObservationStatusInputs([])).toEqual(
      await readObservationStatusInputs([], Promise.resolve(facts))
    );
  } finally {
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(OBSERVATIONS, { force: true, recursive: true });
    rmSync(INDEX, { force: true });
  }
});

test("an episode day is parsed again once rewritten, and an unchanged one hands back the same rows", async () => {
  const dayLine = (title: string) =>
    `${JSON.stringify({ copies: [], day: "2026-10-20", end: null, id: "ep_000000000001", importance: 1, madeBy, people: [], place: null, schemaVersion: 1, start: null, title, units: ["unit_000000000001"], what: "They talk.", within: null })}\n`;
  const path = join(EPISODES, "2026-10-20.jsonl");
  mkdirSync(EPISODES, { recursive: true });
  try {
    writeFileSync(path, dayLine("Lunch"));
    const first = await readEpisodeFiles();
    expect(first.map((m) => m.line.title)).toEqual(["Lunch"]);
    expect((await readEpisodeFiles())[0]?.line).toBe(first[0]?.line);
    writeFileSync(path, dayLine("Dinner out"));
    expect((await readEpisodeFiles()).map((m) => m.line.title)).toEqual([
      "Dinner out",
    ]);
  } finally {
    rmSync(EPISODES, { force: true, recursive: true });
  }
});
