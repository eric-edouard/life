import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  importedFileOf,
  readGateCode,
} from "@life/server/src/test-data/architecture-gate";
import { cyclesIn, cyclesOf, importsOf } from "./zone-fixture";

const VOICE_CYCLES: string[][] = [];
test("architecture-zone-cycle-ratchet: voice cycles including type-only edges can only shrink", () => {
  expect(
    cyclesIn(["apps/voice/apps/server/src", "apps/voice/packages/db/src"])
  ).toEqual(VOICE_CYCLES);
});

test("architecture-zone-cycle-ratchet: the voice server bundle never transitively reaches core/paths (Life.app guard) or host/", () => {
  const all = readGateCode([
    "apps/voice/apps/server/src",
    "apps/voice/packages/db/src",
    "apps/server/src",
  ]);
  const byFile = new Map(all.map((entry) => [entry.file, entry.source]));
  const known = new Set(byFile.keys());
  const seen = new Set<string>();
  const queue = all
    .filter((entry) => entry.file.startsWith("apps/voice/apps/server/src/"))
    .map((entry) => entry.file);
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    const source = byFile.get(file);
    if (!source) {
      continue;
    }
    for (const spec of importsOf(source, file)) {
      const target = importedFileOf(file, spec, known);
      if (target && !seen.has(target)) {
        queue.push(target);
      }
    }
  }
  const forbidden = [...seen]
    .filter(
      (f) =>
        f === "apps/server/src/core/paths.ts" ||
        f.startsWith("apps/server/src/host/")
    )
    .toSorted();
  expect(forbidden).toEqual([]);
});

test("voice-zones-routes-thin: declared production voice zones form an acyclic order", () => {
  const config = JSON.parse(readFileSync(".fallowrc.json", "utf8"));
  const rules = config.boundaries.rules as { from: string; allow: string[] }[];
  const edges = new Map(
    rules
      .filter(({ from }) => from.startsWith("voice-") && from !== "voice-tests")
      .map(({ from, allow }) => [
        from,
        allow.filter((to) => to.startsWith("voice-")),
      ])
  );
  expect(cyclesOf(edges)).toEqual([]);
  const reverse = new Map(
    [...edges].map(([from, allow]) => [from, [...allow]])
  );
  reverse.get("voice-naming")?.push("voice-workers");
  expect(cyclesOf(reverse).flat().join("\n")).toContain(
    "voice-workers -> voice-naming"
  );
});
