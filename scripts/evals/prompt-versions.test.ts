import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "@life/server/src/core/hash";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { readPromptFiles } from "../gen/prompts-doc";
import {
  EDITED_IN_PLACE,
  readPromptVersions,
  versionProblemsOf,
} from "./prompt-versions";

const filesNow = () =>
  readPromptFiles().map(({ file }) => ({
    file,
    text: readFileSync(join(LIFE_CODE_DIR, "prompts", file), "utf8"),
  }));

// An edit is a new version file with its re-check recorded (.claude/rules/models-and-prompts.md).
test("every prompt file is frozen by its digest, with its re-check recorded", () => {
  expect(versionProblemsOf(filesNow(), readPromptVersions())).toEqual([]);
});

test("the matters thread's prompts are the only ones edited in place, counted", () => {
  expect(
    filesNow()
      .filter((f) => EDITED_IN_PLACE.test(f.file))
      .map((f) => f.file)
      .toSorted()
  ).toEqual([
    "memory-matter-filter.v1.md",
    "memory-matter-observer.v10.md",
    "memory-matter-observer.v11.md",
    "memory-matter-observer.v12.md",
    "memory-matter-situation.v2.md",
  ]);
});

test("an edit in place, a missing entry or re-check, a stale entry and a suite with no re-check are each refused", () => {
  const files = [
    { file: "a.v1.md", text: "new words" },
    { file: "b.v1.md", text: "b" },
    { file: "c.v1.md", text: "c" },
    { file: "d.v1.md", text: "d" },
  ];
  expect(
    versionProblemsOf(
      files,
      {
        "a.v1.md": {
          rechecked: "case 3 passed",
          sha256: sha256Hex("old words"),
        },
        "c.v1.md": { sha256: sha256Hex("c") },
        "d.v1.md": { rechecked: "none: no time", sha256: sha256Hex("d") },
        "gone.v1.md": { rechecked: "x", sha256: "0" },
      },
      () => false,
      { d: "scripts/gone.ts" }
    )
  ).toEqual([
    "a.v1.md: edited in place (make a new version file)",
    "b.v1.md: no entry in prompts/versions.json",
    "c.v1.md: no rechecked",
    "d.v1.md: suite scripts/gone.ts is no file",
    "d.v1.md: has a suite (scripts/gone.ts) but re-checked none",
    "gone.v1.md: an entry with no file",
  ]);
});
