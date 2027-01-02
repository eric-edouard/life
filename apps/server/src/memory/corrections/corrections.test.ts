import { expect, test } from "bun:test";

import type { Correction } from "../../records/correction";
import type { Episode } from "../../records/episode";
import { rereadAt } from "./corrections";
import { hiding } from "./status-folds";

test("hiding gives each correction hiding an id once, in his order, from one index per list", () => {
  const c = (
    at: string,
    observations: string[],
    kind: "wrong" | "outdated" | "not-important" = "wrong"
  ): Correction => ({ at, kind, observations, schemaVersion: 1 });
  const list = [
    c("t1", ["A", "A", "B"]),
    c("t2", ["A"], "outdated"),
    c("t3", ["A"], "not-important"),
  ];
  expect(hiding(list, "A").map((h) => h.at)).toEqual(["t1", "t3"]);
  expect(hiding(list, "B").map((h) => h.at)).toEqual(["t1"]);
  expect(hiding(list, "C")).toEqual([]);
});

test("rereadAt keeps the latest instant per unit so an older fact-check wrong answer never overwrites a newer reread", () => {
  const episode: Episode = {
    copies: [],
    day: "2026-11-08",
    end: null,
    id: "ep_000000000001",
    importance: 2,
    madeBy: {
      engine: "claude",
      model: "claude-sonnet",
      prompt: "episodes.v1",
      run: "run_1",
    },
    people: [],
    place: null,
    schemaVersion: 1,
    start: null,
    title: "Test episode",
    units: ["u_1"],
    what: "Something happened.",
    within: null,
  };
  const newerReread: Correction = {
    at: "2026-11-10T10:00:00.000Z",
    kind: "reread",
    schemaVersion: 1,
    units: ["u_1"],
  };
  const olderFactCheckWrong: Correction = {
    at: "2026-11-08T10:00:00.000Z",
    kind: "wrong",
    observations: ["ep_000000000001"],
    schemaVersion: 1,
  };
  const newerFactCheckWrong: Correction = {
    at: "2026-11-11T10:00:00.000Z",
    kind: "wrong",
    observations: ["ep_000000000001"],
    schemaVersion: 1,
  };

  // readCorrections() appends fact-check answers after corrections.jsonl.
  expect(
    rereadAt([newerReread, olderFactCheckWrong], [episode]).get("u_1")
  ).toBe("2026-11-10T10:00:00.000Z");
  expect(
    rereadAt([olderFactCheckWrong, newerReread], [episode]).get("u_1")
  ).toBe("2026-11-10T10:00:00.000Z");
  expect(
    rereadAt([newerReread, newerFactCheckWrong], [episode]).get("u_1")
  ).toBe("2026-11-11T10:00:00.000Z");

  // Offset instants compare numerically (10:00+07:00 = 03:00Z < 05:00Z).
  const earlierOffset: Correction = {
    at: "2026-11-12T10:00:00+07:00",
    kind: "reread",
    schemaVersion: 1,
    units: ["u_1"],
  };
  const laterUtc: Correction = {
    at: "2026-11-12T05:00:00.000Z",
    kind: "wrong",
    observations: ["ep_000000000001"],
    schemaVersion: 1,
  };
  expect(rereadAt([laterUtc, earlierOffset], [episode]).get("u_1")).toBe(
    "2026-11-12T05:00:00.000Z"
  );
});
