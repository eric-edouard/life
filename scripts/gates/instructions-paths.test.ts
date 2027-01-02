// The instructions agents read name only what exists: every repo path and `bun run <script>` in the AGENTS.md files,
// the rule files, builders.md, operations.md and SECURITY.md resolves (codebase-health, 10 Dec: twelve stale lines).
// And every top-level entry of the repo is named in architecture.md's folder table, so nothing sits there unexplained.
import { describe, expect, test as it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { gitOut } from "@life/server/src/core/git";
import { parseFrontmatter } from "@life/server/src/core/markdown-frontmatter";
import { z } from "zod";

const listedTest = it.skipIf((process.env.LIFE_LISTED ?? "") === "");

const WHITESPACE = /\s+/u;
const ROOTED =
  /^(?:apps|scripts|tools|docs|prompts|assets|\.claude|\.githooks|licenses|patches)\//u;
// Paths in his data repo, not this one; placeholders (`<path>`, `*`, `vN`).
const NOT_HERE =
  /^docs\/(?:evals|memory-rework|reviews)\/|[<>*{}…$]|\.\.\.|\bvN\b/u;
const TRAILING = /[),.:;]+$/u;
const LINE_REF = /:\d+(?:-\d+)?$/u;
const CODE = /`([^`\n]+)`/gu;
const CODE_FILE = /^(?:\.\.?\/)?[\w./-]+\.(?:tsx?|jsx?|swift|sh)$/u;
const MARKDOWN_LINK = /\[[^\]]*\]\((?<target>[^)#\s]+)(?:#[^)]*)?\)/gu;
const EXTERNAL_LINK = /^[a-z]+:|^#/iu;
const BUN_RUN = /^bun run ([\w:][\w:-]*)/u;

const scriptsOf = (file: string): Record<string, string> => {
  const parsed = z
    .object({ scripts: z.record(z.string(), z.string()).optional() })
    .parse(JSON.parse(readFileSync(file, "utf8")));
  return parsed.scripts ?? {};
};

const ancestorScriptsOf = (directory: string): Record<string, string> => {
  const file = join(directory, "package.json");
  return {
    ...(directory === "." ? {} : ancestorScriptsOf(dirname(directory))),
    ...(existsSync(file) ? scriptsOf(file) : {}),
  };
};

/** The repo paths and `bun run` scripts named in `text` (from `file`) that don't exist. */
export const missingOf = (
  file: string,
  text: string,
  exists = existsSync
): string[] => {
  const scripts = ancestorScriptsOf(dirname(file));
  const codeMissing = [...text.matchAll(CODE)].flatMap(
    ([, code = ""]): string[] => {
      const paths = code
        .trim()
        .split(WHITESPACE)
        .map((word) => word.replace(TRAILING, "").replace(LINE_REF, ""));
      const missing = paths.filter(
        (path) =>
          (ROOTED.test(path) || CODE_FILE.test(path)) &&
          !NOT_HERE.test(path) &&
          [path, join(dirname(file), path), join("docs/voice", path)].every(
            (p) => !exists(p)
          ) &&
          allTracked.every((p) => !p.endsWith(`/${path}`))
      );
      const script = BUN_RUN.exec(code.trim())?.[1];
      return script !== undefined && !(script in scripts)
        ? missing.concat(`bun run ${script}`)
        : missing;
    }
  );
  const links = [...text.matchAll(MARKDOWN_LINK)].flatMap(
    ([, target = ""]): string[] => {
      const path = join(dirname(file), target);
      return EXTERNAL_LINK.test(target) || NOT_HERE.test(path) || exists(path)
        ? []
        : [`link: ${target}`];
    }
  );
  return codeMissing.concat(links);
};

const tracked = (...patterns: string[]): string[] =>
  gitOut(".", ["ls-files", ...patterns])
    .split("\n")
    .filter(Boolean);

const allTracked = tracked();

describe("instructions-paths 1", () => {
  listedTest(
    "documented-commands-exist: every path and script the instructions name exists",
    () => {
      const files = tracked(
        "AGENTS.md",
        "**/AGENTS.md",
        ".claude/rules/*.md",
        "docs/*.md",
        "docs/glossary/*.md",
        "docs/product/*.md",
        "docs/security/*.md",
        "openspec/*.md",
        "openspec/**/*.md",
        "CONTRIBUTING.md",
        "PRIVACYANDSECURITY.md",
        "SECURITY.md"
      ).filter(
        (f) =>
          !f.startsWith("docs/") ||
          f.split("/").length === 2 ||
          f.startsWith("docs/glossary/") ||
          f.startsWith("docs/product/") ||
          f.startsWith("docs/security/") ||
          f.startsWith("docs/use/") ||
          (f.startsWith("docs/voice/") &&
            !f.startsWith("docs/voice/research/") &&
            f !== "docs/voice/decisions.md")
      );
      expect(files.length).toBeGreaterThan(5);
      const missing = files.flatMap((f) =>
        missingOf(f, readFileSync(f, "utf8")).map((m) => `${f}: ${m}`)
      );
      expect(missing).toStrictEqual([]);
    }
  );
});

describe("instructions-paths 2", () => {
  it("a made-up path or script is caught; data-repo paths and placeholders are not", () => {
    expect(
      missingOf(
        "AGENTS.md",
        "Run `bun run no-such-script`, read `scripts/no-such-file.ts:12` and `docs/evals/cases/x.json`, `prompts/a.vN.md`, `apps/<app>/x`."
      )
    ).toStrictEqual(["bun run no-such-script", "scripts/no-such-file.ts"]);
  });
});

const topLevelOf = (paths: string[]): string[] => [
  ...new Set(paths.map((p) => p.split("/")[0] ?? p)),
];

/** The top-level entries the architecture's folder table never names. */
export const unnamedOf = (entries: string[], doc: string): string[] =>
  entries.filter((e) => !doc.includes(`\`${e}`));

describe("instructions-paths 3", () => {
  listedTest(
    "every top-level entry is named in architecture.md's folder table",
    () => {
      const doc = readFileSync("docs/architecture.md", "utf8");
      expect(unnamedOf(topLevelOf(tracked()), doc)).toStrictEqual([]);
      expect(
        unnamedOf(["stray.png", "apps"], "| `apps/server` |")
      ).toStrictEqual(["stray.png"]);
    }
  );
});

describe("instructions-paths 4", () => {
  it("nested relative paths and bare code filenames resolve; fabricated ones fail", () => {
    expect(
      missingOf("apps/design/src/guide.md", "Run `bun run dev`.")
    ).toStrictEqual([]);
    expect(
      missingOf(
        "apps/ios/AGENTS.md",
        "Read `../../package.json`, `clock.ts`, `invented-module.ts`. "
      )
    ).toStrictEqual(["invented-module.ts"]);
    expect(
      missingOf(
        "docs/helpers.md",
        "Read [missing](missing-guide.md) and [web](https://example.invalid/a.md)."
      )
    ).toStrictEqual(["link: missing-guide.md"]);
  });
});

describe("instructions-paths 5", () => {
  it("every app has a stated purpose and design declares a dependency zone", () => {
    const apps = [
      ...new Set(
        tracked("apps/**").map((p) => p.split("/").slice(0, 2).join("/"))
      ),
    ];
    const doc = readFileSync("docs/architecture.md", "utf8");
    expect(apps.filter((app) => !doc.includes(`\`${app}\``))).toStrictEqual([]);
    const { boundaries } = z
      .object({
        boundaries: z.object({
          rules: z.array(z.unknown()),
          zones: z.array(z.unknown()),
        }),
      })
      .parse(JSON.parse(readFileSync(".fallowrc.json", "utf8")));
    expect(boundaries.zones).toContainEqual({
      name: "design",
      patterns: ["apps/design/**"],
    });
    expect(boundaries.rules).toContainEqual({ from: "design", allow: [] });
  });
});

/** Every rule frontmatter glob must match at least one tracked file. */
const RulePaths = z.array(z.string()).min(1);
const unmatchedRuleGlobs = (text: string, files: string[]): string[] => {
  const fm: unknown = parseFrontmatter(text);
  const data =
    typeof fm === "object" && fm !== null && "data" in fm ? fm.data : undefined;
  const rawPaths =
    typeof data === "object" && data !== null && "paths" in data
      ? data.paths
      : undefined;
  const paths = RulePaths.safeParse(rawPaths);
  if (!paths.success) {
    return ["missing or invalid paths"];
  }
  return paths.data.filter((path) => {
    const glob = new Bun.Glob(path);
    return files.every((file) => !glob.match(file));
  });
};

describe("rule frontmatter", () => {
  listedTest(
    "rule-globs-must-match: every rule frontmatter glob matches a repo file",
    async () => {
      const rules = tracked(".claude/rules/*.md");
      expect(rules.length).toBeGreaterThan(0);
      const failures = await Promise.all(
        rules.map(async (file): Promise<string[]> =>
          unmatchedRuleGlobs(await Bun.file(file).text(), allTracked).map(
            (path) => `${file}: ${path}`
          )
        )
      );
      expect(failures.flat()).toStrictEqual([]);
      const fixture = '---\npaths: ["apps/server/**", "apps/gone/**"]\n---\n';
      expect(
        unmatchedRuleGlobs(fixture, ["apps/server/src/index.ts"])
      ).toStrictEqual(["apps/gone/**"]);
      expect(unmatchedRuleGlobs("---\npaths: []\n---\n", [])).toStrictEqual([
        "missing or invalid paths",
      ]);
    }
  );
});
