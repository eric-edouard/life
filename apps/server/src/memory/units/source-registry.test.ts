import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { SourceName } from "../../core/source-name";
import { SOURCE_NAMES } from "../../core/source-name";
import ROWS from "../../wire/settings/setting-rows.json";
import { DAYS } from "./gather";
import { REGISTERED_SOURCES, registryProblemsOf } from "./source-registry";

const named = (...names: SourceName[]) => names.map((name) => ({ name }));
const NAMES = ["voice", "imessage", "phone"] as const;

test("capture-registry-rejects-unregistered-or-duplicate: a name missing, listed twice, or traded for another is a problem", () => {
  // missing
  expect(registryProblemsOf(named("voice", "imessage"), NAMES)).toEqual([
    "phone is in SOURCE_NAMES but not registered",
  ]);
  // twice (one more than the names)
  expect(
    registryProblemsOf(named("voice", "imessage", "phone", "phone"), NAMES)
  ).toEqual(["phone is registered twice"]);
  // a duplicate paired with an omission: the same length as the names
  expect(
    registryProblemsOf(named("voice", "imessage", "imessage"), NAMES)
  ).toEqual([
    "phone is in SOURCE_NAMES but not registered",
    "imessage is registered twice",
  ]);
  expect(registryProblemsOf(named(...NAMES), NAMES)).toEqual([]);
});

test("capture-registry-rejects-unregistered-or-duplicate: a settings choice missing, extra or swapped is a problem", () => {
  const choices = [...NAMES] as string[];
  const same = named(...NAMES);
  expect(registryProblemsOf(same, NAMES, choices)).toEqual([]);
  expect(registryProblemsOf(same, NAMES, choices.slice(1))).toHaveLength(1);
  expect(registryProblemsOf(same, NAMES, [...choices, "x"])).toHaveLength(1);
  expect(
    registryProblemsOf(same, NAMES, ["imessage", "voice", "phone"])
  ).toHaveLength(1);
});

test("capture-registry-rejects-unregistered-or-duplicate: the live registry and the settings sources choices match SOURCE_NAMES", () => {
  const choices = ROWS.find((r) => r.key === "sources")?.choices ?? [];
  expect(
    registryProblemsOf(
      REGISTERED_SOURCES,
      SOURCE_NAMES,
      choices.map((c) => String(c.value))
    )
  ).toEqual([]);
  const hidden =
    ROWS.find((r) => r.key === "memory.hiddenSources")?.choices ?? [];
  expect(hidden).toEqual(choices);
});

test("without a start he picked, History's words say the days each night reads", () => {
  expect(ROWS.find((r) => r.key === "backfillFrom")?.info.default).toContain(
    `The last ${DAYS} days`
  );
  expect(
    readFileSync(
      join(
        import.meta.dir,
        "../../../../ios/Kit/Sources/LifeNavigation/Navigation/HistoryReach.swift"
      ),
      "utf8"
    )
  ).toContain(`usualDays = ${DAYS}\n`);
});
