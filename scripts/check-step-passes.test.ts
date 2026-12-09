import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitOut } from "@life/server/src/core/proc";
import { checkInputsOf, MATTER_EVAL_READS } from "./check-inputs";
import { readStepFiles, readStepKey, stepPassesAt } from "./check-step-passes";
import { testWorkspace } from "./test-workspace";

test("check-reuses-only-unchanged-step-inputs; a Swift-only change does not reuse test", () => {
  using repo = testWorkspace();
  gitOut(repo.path, ["init", "-q"]);
  mkdirSync(join(repo.path, "apps/mac"), { recursive: true });
  writeFileSync(join(repo.path, "apps/mac/Main.swift"), "old");
  const command = ["bun", "test"];
  const before = readStepKey(repo.path, command);
  const passes = stepPassesAt(repo.path);
  passes.record(before);
  expect(passes.has(before)).toBe(true);
  writeFileSync(join(repo.path, "apps/mac/Main.swift"), "new");
  expect(passes.has(readStepKey(repo.path, command))).toBe(false);
  expect(readStepKey(repo.path, ["bun", "test", "--changed=other"])).not.toBe(
    before
  );
  const edited = readStepKey(repo.path, command);
  writeFileSync(join(repo.path, "new.txt"), "added");
  expect(readStepKey(repo.path, command)).not.toBe(edited);
  rmSync(join(repo.path, "new.txt"));
  expect(readStepKey(repo.path, command)).toBe(edited);
  expect(readStepKey(repo.path, command, undefined, "new engine")).not.toBe(
    edited
  );
});

test("cached target inputs cover every file matched by the gate predicates", () => {
  const files = gitOut(process.cwd(), ["ls-files"]).split("\n");
  const inputs = checkInputsOf(["records/wire.ts"]);
  const contract = "apps/server/src/records/wire.ts";
  for (const [name, matches] of Object.entries(inputs)) {
    if (name === "isSwiftRead") {
      continue;
    }
    using repo = testWorkspace();
    gitOut(repo.path, ["init", "-q"]);
    const selected = [...files, contract].filter(matches);
    expect(selected.length).toBeGreaterThan(0);
    const enumerated = new Set(readStepFiles(process.cwd(), matches));
    for (const file of files.filter(matches)) {
      expect(enumerated.has(file)).toBe(true);
    }
    // The actual cache's file enumeration must include additions, edits and deletions under the very same predicate.
    const command = [name];
    for (const file of selected) {
      const path = join(repo.path, file);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "before");
    }
    const before = readStepKey(repo.path, command, matches);
    for (const file of selected) {
      writeFileSync(join(repo.path, file), "after");
    }
    expect(readStepKey(repo.path, command, matches)).not.toBe(before);
    if (name === "attention eval") {
      for (const file of files.filter((f) => MATTER_EVAL_READS.test(f))) {
        expect(matches(file)).toBe(true);
      }
      writeFileSync(join(repo.path, "unrelated.txt"), "irrelevant");
      const key = readStepKey(repo.path, command, matches);
      writeFileSync(join(repo.path, "unrelated.txt"), "also irrelevant");
      expect(readStepKey(repo.path, command, matches)).toBe(key);
    } else if (
      [
        "swift test",
        "swift test life",
        "swift test mac",
        "swift build life",
        "xcodebuild",
      ].includes(name)
    ) {
      expect(matches(contract)).toBe(true);
    }
  }
});
