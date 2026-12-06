import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import {
  catalogProblemsOf,
  PROMPTS_DOC,
  promptsDoc,
  readPromptCalls,
  readPromptFiles,
} from "./prompts-doc";

test("every prompt has a catalog entry, and the code names each one's latest file", () => {
  expect(catalogProblemsOf(readPromptFiles(), readPromptCalls())).toEqual([]);
});

test("a name with no file, a file with no entry, and only an older version named are each a problem", () => {
  const files = [
    { file: "memory-a.v1.md", name: "memory-a", version: 1 },
    { file: "memory-a.v2.md", name: "memory-a", version: 2 },
    { file: "memory-new.v1.md", name: "memory-new", version: 1 },
  ];
  const calls = [
    { file: "x.ts", line: 3, name: "memory-a", version: 1 },
    { file: "y.ts", line: 9, name: "memory-gone", version: 4 },
  ];
  const problems = catalogProblemsOf(files, calls);
  expect(problems).toContain(
    "prompts/memory-new: no catalog entry in scripts/prompts-doc.ts"
  );
  expect(problems).toContain(
    "y.ts:9 names memory-gone v4: no such file in prompts/"
  );
  expect(problems).toContain("memory-a v2: no code names the latest version");
});

test("docs/prompts.md is current (regenerate with bun scripts/prompts-doc.ts)", () => {
  expect(readFileSync(join(LIFE_CODE_DIR, PROMPTS_DOC), "utf8")).toBe(
    promptsDoc()
  );
});
