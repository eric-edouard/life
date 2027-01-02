import { describe, expect, test } from "bun:test";

import { gitOut } from "@life/server/src/core/git";
import { sha256Hex } from "@life/server/src/core/hash";

import map from "../../docs/health/map.json" with { type: "json" };

const listedTest = test.skipIf((process.env.LIFE_LISTED ?? "") === "");

const matches = (patterns: string[]): ((path: string) => boolean) => {
  const globs = patterns.map((pattern) => new Bun.Glob(pattern));
  return (path: string): boolean => globs.some((glob) => glob.match(path));
};

const invalidSources = (
  tracked: string[],
  required: string[],
  omit: string[] = []
): string[] => {
  if (required.length === 0) {
    return [];
  }
  const excluded = matches(map.exclude);
  const omitted = matches(omit);
  const eligible = tracked.filter((path) => !omitted(path));
  return required.filter((pattern) => {
    const paths = eligible.filter(matches([pattern]));
    return paths.length === 0 || paths.some(excluded);
  });
};

describe("health map", () => {
  listedTest(
    "pins version 1 Life IDs and the declared test policy",
    async () => {
      const parkedCount = 111;
      const activeCount = 94;
      const deferred = new Set(map.deferred);
      const active = map.criteria
        .map(({ id }) => id)
        .filter((id) => !deferred.has(id))
        .sort();
      expect(map.linkedTests).toBe(false);
      expect(deferred.size).toBe(parkedCount);
      expect(active).toHaveLength(activeCount);
      const activeCriteriaDigest = (
        await Bun.file("scripts/gates/health-map-active-criteria.sha256").text()
      ).trim();
      expect(sha256Hex(active.join("\n"))).toBe(activeCriteriaDigest);
    }
  );

  listedTest(
    "criteria have tracked evidence after exclusions and explicit rules across chunks",
    () => {
      const excluded = matches(map.exclude);
      const files = gitOut(".", ["ls-files", "-z"])
        .split("\0")
        .filter((path) => path !== "" && !excluded(path));
      const areas = new Map(
        map.areas.map(
          (area) => [area.key, files.filter(matches(area.scope))] as const
        )
      );
      for (const criterion of map.criteria) {
        const paths = areas.get(criterion.area) ?? [];
        expect(
          criterion.scope
            ? paths.some(matches(criterion.scope))
            : paths.length > 0,
          criterion.id
        ).toBe(true);
        const checks = criterion.checks ?? [];
        for (const check of checks) {
          expect(
            ["any", "all", "global"],
            `${criterion.id}.${check.id}`
          ).toContain(check.mode);
        }
      }
    }
  );
});

describe("health evidence", () => {
  listedTest(
    "required audit sources survive exclusions, including cross-area evidence",
    () => {
      const tracked = gitOut(".", ["ls-files", "-z"])
        .split("\0")
        .filter(Boolean);
      expect(
        tracked.filter(
          (path) => path.startsWith("assets/") && !matches(map.exclude)(path)
        )
      ).toStrictEqual(["assets/brand/tokens.css"]);
      for (const criterion of map.criteria) {
        const review = criterion.reviewSources;
        expect(
          invalidSources(tracked, review?.include ?? [], review?.exclude),
          criterion.id
        ).toStrictEqual([]);
        const checks: { id: string; sources?: string[] }[] =
          criterion.checks ?? [];
        for (const check of checks) {
          expect(
            invalidSources(tracked, check.sources ?? []),
            `${criterion.id}.${check.id}`
          ).toStrictEqual([]);
        }
      }
    }
  );
});

describe("required witnesses", () => {
  const sources = (criterion: string, clause: string): string[] => {
    const row = map.criteria.find((c) => c.id === criterion);
    const checks: { id: string; sources?: string[] }[] = row?.checks ?? [];
    const check = checks.find((q) => q.id === clause);
    if (check === undefined) {
      return [];
    }
    return check.sources ?? row?.reviewSources?.include ?? [];
  };

  listedTest(
    "requires the comparison and its gate for both OpenAPI claims",
    () => {
      for (const id of ["snapshot", "pinned"]) {
        const list = sources("voice.gating.process-contract", id);
        for (const expected of [
          "apps/voice-server/scripts/openapi.ts",
          "scripts/gates/check.ts",
          "scripts/gates/check-scope.ts",
        ]) {
          expect(list).toContain(expected);
        }
      }
    }
  );

  listedTest(
    "requires exact capture witnesses even when another shared file matches",
    () => {
      for (const [id, clause] of [
        ["capture.modularity.source-contract", "contract"],
        ["capture.modularity.source-contract", "one-edit"],
        ["capture.gating.contract-surface", "rejects"],
      ] as const) {
        const list = sources(id, clause);
        for (const expected of [
          "apps/server/src/sources/shared/contract.ts",
          "apps/server/src/memory/units/source-registry.ts",
          "apps/server/src/memory/units/source-registry.test.ts",
        ]) {
          expect(list).toContain(expected);
        }
      }
    }
  );
});
