import { describe, expect, test as it } from "bun:test";
import { gitOut } from "@life/server/src/core/git";
import { sha256Hex } from "@life/server/src/core/hash";
import map from "../../docs/health/map.json" with { type: "json" };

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
  it("pins version 1 Life IDs and the declared test policy", () => {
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
    expect(sha256Hex(active.join("\n"))).toBe(
      // biome-ignore lint/security/noSecrets: SHA-256 of the sorted public criterion IDs.
      "768f961500133a1aa114e6e88dee845da6a578213f865f2915c9a3a87de82809"
    );
  });

  it("criteria have tracked evidence after exclusions and explicit rules across chunks", () => {
    const excluded = matches(map.exclude);
    const files = gitOut(".", ["ls-files", "-z"])
      .split("\0")
      .filter((path) => path && !excluded(path));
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
  });
});

describe("health evidence", () => {
  it("required audit sources survive exclusions, including cross-area evidence", () => {
    const tracked = gitOut(".", ["ls-files", "-z"]).split("\0").filter(Boolean);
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
  });
});
