import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitOut } from "@life/server/src/core/proc";
import {
  DESIGN_TESTS,
  isLandingBranch,
  readCheckScope,
  scopedSteps,
} from "./check-scope";

test("selection follows the branch from its merge-base, including untracked paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "check-scope-"));
  try {
    expect(readCheckScope(dir)).toBeNull();
    const git = (...args: string[]) =>
      gitOut(dir, [
        "-c",
        "user.name=Tester",
        "-c",
        "user.email=tester@example.invalid",
        ...args,
      ]);
    git("init", "-q");
    writeFileSync(join(dir, "value.ts"), "export const value = 1;");
    writeFileSync(join(dir, "public.ts"), 'export {value} from "./value";');
    writeFileSync(
      join(dir, "affected.test.ts"),
      'import {test,expect} from "bun:test"; import {value} from "./public"; test("affected",()=>expect(value).toBe(2));'
    );
    writeFileSync(
      join(dir, "path.test.ts"),
      'import {test,expect} from "bun:test"; test("path reader",async()=>expect(await Bun.file("extra.md").text()).toBe("new"));'
    );
    mkdirSync(join(dir, "docs/design"), { recursive: true });
    writeFileSync(join(dir, "docs/design/choices.json"), "[]");
    writeFileSync(join(dir, "extra.md"), "old");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "upstream"), "");
    git("add", ".");
    git("commit", "-qm", "upstream");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-qb", "feature", base);
    git("mv", "docs/design/choices.json", "docs/design/picks.json");
    expect(readCheckScope(dir)?.files).toEqual([
      "docs/design/choices.json",
      "docs/design/picks.json",
    ]);
    git("mv", "docs/design/picks.json", "docs/design/choices.json");
    writeFileSync(join(dir, "value.ts"), "export const value = 2;");
    writeFileSync(join(dir, "extra.md"), "new");
    git("add", ".");
    git("commit", "-qm", "feature");
    writeFileSync(join(dir, "new file.ts"), "");
    const scope = readCheckScope(dir);
    expect(scope).toEqual({
      base,
      files: ["extra.md", "value.ts", "new file.ts"],
    });
    const run = (...args: string[]) => {
      const result = Bun.spawnSync([process.execPath, "test", ...args], {
        cwd: dir,
      });
      expect(result.exitCode).toBe(0);
      return result.stderr.toString();
    };
    const graph = run(`--changed=${scope?.base}`, "./");
    expect(graph).toContain("(pass) affected");
    expect(graph).not.toContain("(pass) path reader");
    expect(run("./path.test.ts")).toContain("(pass) path reader");
    rmSync(join(dir, "value.ts"));
    expect(readCheckScope(dir)).toBeNull();
    git("restore", "value.ts");
    writeFileSync(join(dir, "bun.lock"), "");
    expect(readCheckScope(dir)).toBeNull();
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}, 30_000);

test("a landing is the branch holding land.ts's landing lock", () => {
  const tmp = mkdtempSync(join(tmpdir(), "scope-"));
  try {
    expect(isLandingBranch("feature", tmp)).toBe(false);
    mkdirSync(join(tmp, "work-on-code-land-1"));
    writeFileSync(join(tmp, "work-on-code-land-1", "branch"), "feature\n");
    expect(isLandingBranch("feature", tmp)).toBe(true);
    expect(isLandingBranch("other", tmp)).toBe(false);
    expect(isLandingBranch("", tmp)).toBe(false);
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
});

test("graph selection and file readers run independently; special lanes keep their checks", () => {
  const live = ["cases", "scrub", "voice eval"];
  const steps = Object.fromEntries(
    [
      "biome",
      "design types",
      "fallow",
      "lifelog test",
      "openapi",
      "identity test",
      "py compile",
      "test",
      "types",
      ...live,
    ].map((name) => [name, [name]])
  );
  const run = (...files: string[]) =>
    scopedSteps(
      steps,
      { base: "abc", files },
      {
        isPresent: (f) => !f.includes("gone"),
        live,
        testStep: (paths) => ["test", ...paths],
      }
    );
  expect(run("docs/design/a.html")).toEqual({
    scrub: ["scrub"],
    test: ["test", ...DESIGN_TESTS],
  });
  const server = run(
    "apps/server/src/host/thing.ts",
    "scripts/gone.ts",
    "prompts/a.md"
  );
  expect(server.test).toEqual([
    "test",
    "--changed=abc",
    "--pass-with-no-tests",
  ]);
  expect(server["path tests"]).toContain(
    "./apps/server/src/memory/exchanges.test.ts"
  );
  expect(server["path tests"]).toContain("./scripts/imports.test.ts");
  expect(server.biome).toEqual([
    "biome",
    "apps/server/src/host/thing.ts",
    "prompts/a.md",
  ]);
  expect(server.types).toBeDefined();
  expect(run("apps/design/src/a.tsx")["design types"]).toBeDefined();
  expect(run("apps/lifelog/apps/server/src/router.ts").openapi).toBeDefined();
  expect(
    run("apps/lifelog/apps/server/fixtures/one.json")["lifelog test"]
  ).toEqual(["lifelog test"]);
  expect(
    run("apps/lifelog/apps/identity/test_app.py")["identity test"]
  ).toBeDefined();
  expect(run("docs/architecture.md").test).toBeUndefined();
  expect(run("docs/architecture.md")["path tests"]).toContain(
    "./scripts/design-brief.test.ts"
  );
});
