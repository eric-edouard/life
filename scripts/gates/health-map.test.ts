import { describe, expect, test as it } from "bun:test";
import { gitOut } from "@life/server/src/core/git";
import map from "../../docs/health/map.json" with { type: "json" };

const matches = (patterns: string[]): ((path: string) => boolean) => {
  const globs = patterns.map((pattern) => new Bun.Glob(pattern));
  return (path: string): boolean => globs.some((glob) => glob.match(path));
};

describe("health map", () => {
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
