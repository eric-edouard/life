#!/usr/bin/env bun
// Which pages may be out of date: compares the code each page lists under `code:` with the commits since <commit>.
// Usage: bun docs-site/scripts/docs-drift.ts <commit>
import { globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "../..");
const PAGES = join(REPO, "docs-site/src/content/docs");
const SOURCE =
  /^(?:(?:apps|packages)\/.+\.(?:ts|tsx|swift|kt|rs|py|json)|prompts\/.+\.md)$/;
const NOT_DOCUMENTED = [
  "**/*.test.*",
  "**/*-fixture*.ts",
  "**/{test,tests,Tests,androidTest,fixtures,test-support,test-data}/**",
  "**/test_*.py",
  "**/*_test.py",
  "**/AGENTS.md",
  "**/CLAUDE.md",
  "**/README.md",
  "apps/design/**",
  "apps/ios/LifeE2E/**",
].map((pattern) => new Bun.Glob(pattern));

function git(...args: string[]): string[] {
  const run = Bun.spawnSync(["git", "-C", REPO, ...args]);
  if (!run.success) throw new Error(run.stderr.toString().trim());
  return run.stdout.toString().split("\n").filter(Boolean);
}

function codeOf(page: string): string[] {
  const list = /^---\n[\s\S]*?^code:\n((?: {2}- .+\n)+)/m.exec(
    `${page.split("\n---\n")[0]}\n`
  )?.[1];
  return (list ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => line.replace(/^ {2}- /, "").replaceAll(/^"|"$/g, ""));
}

if (import.meta.main) {
  const since = process.argv[2];
  if (since === undefined) throw new Error("Usage: docs-drift.ts <commit>");
  const files = git("ls-files");
  // Without --no-renames a moved file shows only its new path, and the page listing the old one is missed.
  const changed = git("diff", "--name-only", "--no-renames", `${since}..HEAD`);
  const listed = new Set<string>();
  const stale: string[] = [];
  const dead: string[] = [];
  const bare: string[] = [];
  for (const page of globSync("**/*.md", { cwd: PAGES }).sort()) {
    const code = codeOf(readFileSync(join(PAGES, page), "utf8"));
    if (code.length === 0) bare.push(`- ${page}`);
    const hits = new Set<string>();
    for (const path of code) {
      const glob = new Bun.Glob(path);
      if (!files.some((file) => glob.match(file)))
        dead.push(`- ${page}: ${path}`);
      for (const file of changed) {
        if (glob.match(file)) hits.add(file);
      }
    }
    for (const file of hits) listed.add(file);
    if (hits.size > 0)
      stale.push(`- ${page}\n${[...hits].map((f) => `  - ${f}`).join("\n")}`);
  }
  const section = (title: string, lines: string[]) =>
    `## ${title}: ${lines.length}\n\n${lines.join("\n")}\n`;
  process.stdout.write(
    [
      section(
        "Commits",
        git("log", "--first-parent", "--format=- %h %s", `${since}..HEAD`)
      ),
      section("Pages whose code changed", stale),
      section(
        "Changed files no page lists",
        changed
          .filter(
            (f) =>
              !listed.has(f) &&
              SOURCE.test(f) &&
              !NOT_DOCUMENTED.some((g) => g.match(f))
          )
          .map((f) => `- ${f}`)
      ),
      section("Listed files that do not exist", dead),
      section("Pages without a code list", bare),
    ].join("\n")
  );
}
