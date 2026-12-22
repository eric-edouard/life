// A gate that names a path, glob, regex or zone nothing matches checks nothing, and stays green. Files move; this fails
// when a gate's configuration did not move with them. Every kind of entry has a made-up dead one below. What counts as configuration: `path-config.ts`.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path/posix";

import type { ConfigMatcher } from "./path-config";
import {
  boundariesOf,
  codeMatchersOf,
  configMatchersOf,
  isCovered,
  repoPathsOf,
} from "./path-config";

/** Entries that match nothing on purpose, by where they are written, each with why. One that matches again leaves. */
const EMPTY_ON_PURPOSE: Record<string, string> = {
  ".work-on-code.json production":
    "`patches/**`: no dependency is patched today; the first patch must be production code.",
  "scripts/gates/check-scope.ts BRAND_FILE":
    "Every image format the design lane accepts, whether the brand uses it yet or not.",
  "rules/swift/no-grab-bag-filenames.yml files":
    "The rule refuses the files it names, so none may exist.",
  "scripts/gates/instructions-paths.test.ts NOT_HERE":
    "Folders of the owner's data repo that docs name and this repo never holds.",
  "scripts/gates/swift-cache-mtimes.ts GENERATED_PROJECT_PATHS":
    "XcodeGen writes it; it is never committed.",
  "scripts/gates/swift-cache-mtimes.ts SCHEMES_DIR":
    "XcodeGen writes it; it is never committed.",
};

/** Folders a build writes and git never holds: a rule may skip them, and nothing tracked can match. */
const BUILT = /^!?\*\*\/(?:\.build|DerivedData|Frameworks)\/\*\*$/u;

const GROUP_OPENER = /^\((?:\?(?:[:=!]|<[=!]|<\w+>))?/u;
const NEGATIVE_GROUP = /^\(\?<?!/u;
const GROUP_PUNCTUATION = /\((?:\?(?::|<\w+>))?|\)/gu;
const ANCHOR = /^\^(?<folder>[\w-]+)\\\//u;

/** A regex cut at its alternations: `a(?:b|c)|d` is `a(?:b)`, `a(?:c)` and `d`, so a dead branch cannot hide. */
const branchesOf = (source: string): string[] => {
  const cuts = [-1];
  const groups: [open: number, close: number][] = [];
  let depth = 0;
  let isInClass = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (char === "\\") {
      i += 1;
    } else if (isInClass) {
      isInClass = char !== "]";
    } else if (char === "[") {
      isInClass = true;
    } else if (char === "(") {
      if (depth === 0) {
        groups.push([i, source.length]);
      }
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        groups.push([groups.pop()?.[0] ?? 0, i]);
      }
    } else if (char === "|" && depth === 0) {
      cuts.push(i);
    }
  }
  return cuts.flatMap((cut, i) => {
    const start = cut + 1;
    const end = cuts[i + 1] ?? source.length;
    const narrowed = groups
      .filter(([open]) => open >= start && open < end)
      .flatMap(([open, close]) => {
        const group = source.slice(open, close);
        const opener = GROUP_OPENER.exec(group)?.[0] ?? "(";
        const inner = NEGATIVE_GROUP.test(group)
          ? []
          : branchesOf(group.slice(opener.length));
        return inner.length > 1
          ? inner.map(
              (branch) =>
                source.slice(start, open) +
                opener +
                branch +
                source.slice(close, end)
            )
          : [];
      });
    return narrowed.length > 0 ? narrowed : [source.slice(start, end)];
  });
};

/** The folder a path regex is anchored at (`^(?:apps\/x` → `apps`); undefined for a regex that reads something else. */
const anchorOf = (branch: string) =>
  ANCHOR.exec(branch.replaceAll(GROUP_PUNCTUATION, ""))?.groups?.folder;

const deadIn = (
  matchers: ConfigMatcher[],
  files: readonly string[],
  zones: ReadonlySet<string>
): string[] => {
  const topFolders = new Set(files.map((f) => f.split("/")[0]));
  const folders = new Set(files.map(dirname));
  const present = new Set(files);
  const isAlive = (matcher: ConfigMatcher) => {
    const { kind, value } = matcher;
    if (kind === "zone") {
      return zones.has(value);
    }
    if (kind === "import") {
      const module = value.replace(/^@life\/server\//u, "/apps/server/");
      return module.startsWith("/")
        ? present.has(`${module.slice(1)}.ts`)
        : !module.startsWith(".") ||
            [...folders].some((dir) => present.has(`${join(dir, module)}.ts`));
    }
    return BUILT.test(value) || files.some((file) => isCovered(matcher, file));
  };
  const seen = new Map<string, boolean>();
  return matchers
    .flatMap((m) =>
      m.kind === "regex"
        ? branchesOf(m.value)
            .filter((branch) => topFolders.has(anchorOf(branch)))
            .map((value) => ({ ...m, value }))
        : [m]
    )
    .filter((m) => {
      const key = `${m.kind} ${m.value}`;
      const alive = seen.get(key) ?? isAlive(m);
      seen.set(key, alive);
      return !alive;
    })
    .map((m) => `${m.where}: ${m.value}`);
};

describe("dead gate configuration", (): void => {
  it("dead-config: every path, glob, regex branch and zone the gates name matches something", (): void => {
    const read = (path: string) => readFileSync(path, "utf8");
    const files = repoPathsOf();
    const matchers = configMatchersOf(read, files);
    // Each reader found its configuration: an empty list would pass by checking nothing.
    for (const kind of ["glob", "import", "path", "regex", "zone"]) {
      expect(matchers.some((m) => m.kind === kind)).toBe(true);
    }
    const zones = new Set(boundariesOf(read).zones.map((z) => z.name));
    const dead = deadIn(matchers, files, zones);
    const isExpected = (entry: string) =>
      Object.keys(EMPTY_ON_PURPOSE).some((where) =>
        entry.startsWith(`${where}: `)
      );
    expect(dead.filter((entry) => !isExpected(entry))).toStrictEqual([]);
    expect(
      Object.keys(EMPTY_ON_PURPOSE).filter(
        (where) => !dead.some((entry) => entry.startsWith(`${where}: `))
      )
    ).toStrictEqual([]);
    // It parses every gate file: about a second alone, more on a loaded Mac.
  }, 30_000);

  it("dead-config: a made-up dead entry of each kind is named; its live neighbour is not", (): void => {
    const files = ["apps/a/one.ts", "apps/b/two.ts", "scripts/gates/g.ts"];
    const deadOf = (matchers: Omit<ConfigMatcher, "where">[]) =>
      deadIn(
        matchers.map((m) => ({ ...m, where: "w" })),
        files,
        new Set(["zone-a"])
      );
    expect(
      deadOf([
        { kind: "zone", value: "zone-a" },
        { kind: "zone", value: "zone-gone" },
        { kind: "glob", value: "apps/a/**" },
        { kind: "glob", value: "!apps/gone/**" },
        { kind: "glob", value: "**/gone.ts" },
        { kind: "glob", value: "**/.build/**" },
        { kind: "path", value: "apps/b/" },
        { kind: "path", value: "apps/b/chat-" },
        { kind: "import", value: "node:fs" },
        { kind: "import", value: "../b/two" },
        { kind: "import", value: "../gone/two" },
        { kind: "regex", value: String.raw`^apps\/(?:a\/(?:one|gone)|b)` },
        { kind: "regex", value: String.raw`^refs\/tags\/v\d+$` },
      ])
    ).toStrictEqual([
      "w: zone-gone",
      "w: !apps/gone/**",
      "w: **/gone.ts",
      "w: apps/b/chat-",
      "w: ../gone/two",
      String.raw`w: ^apps\/(?:a\/(?:gone))`,
    ]);
  });

  it("dead-config: gate code is read through its constants and its path calls, never its made-up data", (): void => {
    // Spelled apart: lint reads a placeholder in a plain string as a mistake.
    const TEMPLATE = ["$", "{DIR}"].join("");
    const code = [
      'const DIR = "apps/gone";',
      `export const FILES = new Set([\`${TEMPLATE}/x.ts\`, "**/gone/**", "plain words"]);`,
      "const SCOPE = /^apps\\/gone\\//u;",
      'const PATH_SAMPLES = ["apps/sample.ts"];',
      'test("t", () => { expect(take("apps/example.ts")); files.filter((f) => f.startsWith("apps/moved/chat-")); });',
    ].join("\n");
    expect(
      codeMatchersOf("g.ts", code, new Set(["apps"])).map(
        (m) => `${m.where}: ${m.value}`
      )
    ).toStrictEqual([
      "g.ts DIR: apps/gone",
      "g.ts FILES: apps/gone/x.ts",
      "g.ts FILES: **/gone/**",
      String.raw`g.ts SCOPE: ^apps\/gone\/`,
      "g.ts path call: apps/moved/chat-",
    ]);
  });
});
