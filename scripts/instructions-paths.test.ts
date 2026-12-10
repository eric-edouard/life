// The instructions agents read name only what exists: every repo path and `bun run <script>` in the AGENTS.md files,
// the rule files, builders.md, operations.md and SECURITY.md resolves (codebase-health, 10 Dec: twelve stale lines).
// And every top-level entry of the repo is named in architecture.md's folder table, so nothing sits there unexplained.
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitOut } from "@life/server/src/core/git";

const WHITESPACE = /\s+/;
const ROOTED =
  /^(?:apps|scripts|tools|docs|prompts|assets|\.claude|\.githooks|licenses|patches)\//;
// Paths in his data repo, not this one; placeholders (`<path>`, `*`, `vN`).
const NOT_HERE = /^docs\/evals\/|[<>*{}…$]|\.\.\.|\bvN\b/;
// Android is parked (owner, 10 Dec): its AGENTS.md is left as it stands.
const PARKED = "apps/voice/apps/android/";
const TRAILING = /[),.:;]+$/;
const LINE_REF = /:\d+(?:-\d+)?$/;
const CODE = /`([^`\n]+)`/g;
const BUN_RUN = /^bun run ([\w:][\w:-]*)/;

const scriptsOf = (file: string) =>
  (JSON.parse(readFileSync(file, "utf8")) as { scripts?: object }).scripts ??
  {};

/** The repo paths and `bun run` scripts named in `text` (from `file`) that don't exist. */
export function missingOf(file: string, text: string, exists = existsSync) {
  const own = join(dirname(file), "package.json");
  const scripts = {
    ...scriptsOf("package.json"),
    ...(exists(own) ? scriptsOf(own) : {}),
  };
  const missing: string[] = [];
  for (const [, code = ""] of text.matchAll(CODE)) {
    for (const word of code.trim().split(WHITESPACE)) {
      const path = word.replace(TRAILING, "").replace(LINE_REF, "");
      if (!ROOTED.test(path) || NOT_HERE.test(path)) {
        continue;
      }
      // A nested AGENTS.md may name paths from its own folder or voice's.
      if (
        ![path, join(dirname(file), path), join("apps/voice", path)].some((p) =>
          exists(p)
        )
      ) {
        missing.push(path);
      }
    }
    const script = code.trim().match(BUN_RUN)?.[1];
    if (script && !(script in scripts)) {
      missing.push(`bun run ${script}`);
    }
  }
  return missing;
}

const tracked = (...patterns: string[]) =>
  gitOut(".", ["ls-files", ...patterns])
    .split("\n")
    .filter(Boolean);

test("every path and script the instructions name exists", () => {
  const files = tracked(
    "AGENTS.md",
    "**/AGENTS.md",
    ".claude/rules/*.md",
    "docs/builders.md",
    "docs/operations.md",
    "SECURITY.md"
  ).filter((f) => !f.startsWith(PARKED));
  expect(files.length).toBeGreaterThan(5);
  const missing = files.flatMap((f) =>
    missingOf(f, readFileSync(f, "utf8")).map((m) => `${f}: ${m}`)
  );
  expect(missing).toEqual([]);
});

test("a made-up path or script is caught; data-repo paths and placeholders are not", () => {
  expect(
    missingOf(
      "AGENTS.md",
      "Run `bun run no-such-script`, read `scripts/no-such-file.ts:12` and `docs/evals/cases/x.json`, `prompts/a.vN.md`, `apps/<app>/x`."
    )
  ).toEqual(["bun run no-such-script", "scripts/no-such-file.ts"]);
});

const topLevelOf = (paths: string[]) => [
  ...new Set(paths.map((p) => p.split("/")[0] ?? p)),
];

/** The top-level entries the architecture's folder table never names. */
export const unnamedOf = (entries: string[], doc: string) =>
  entries.filter((e) => !doc.includes(`\`${e}`));

test("every top-level entry is named in architecture.md's folder table", () => {
  const doc = readFileSync("docs/architecture.md", "utf8");
  expect(unnamedOf(topLevelOf(tracked()), doc)).toEqual([]);
  expect(unnamedOf(["stray.png", "apps"], "| `apps/server` |")).toEqual([
    "stray.png",
  ]);
});
