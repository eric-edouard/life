import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { CATALOG } from "./prompt-catalog";
import {
  catalogNameProblemsOf,
  catalogProblemsOf,
  isPromptCodeFile,
  PROMPTS_DOC,
  promptsDoc,
  readCodeNames,
  readPromptCalls,
  readPromptFiles,
} from "./prompts-doc";

const listedTest = test.skipIf((process.env.LIFE_LISTED ?? "") === "");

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
    "prompts/memory-new: no catalog entry in scripts/gen/prompts-doc.ts"
  );
  expect(problems).toContain(
    "y.ts:9 names memory-gone v4: no such file in prompts/"
  );
  expect(problems).toContain("memory-a v2: no code names the latest version");
});

listedTest(
  "every name the catalog's text puts in backticks is still in the code",
  () => {
    expect(catalogNameProblemsOf(CATALOG, readCodeNames())).toEqual([]);
  }
);

test("a gone function, a gone file, a gone command word, an unknown night step and an input key its callers don't write are each a problem", () => {
  const code = {
    hasFile: (path: string) => path === "memory/here.ts",
    nightSteps: new Set(["episodes", "day records"]),
    shownWords: new Map([
      ["memory-a", new Set(["day", "lines"])],
      ["memory-c", new Set(["day"])],
    ]),
    words: new Set(["readHere", "life", "memory", "here", "lines"]),
  };
  const problems = catalogNameProblemsOf(
    {
      "memory-a": {
        input: "Input: the `day`, its `lines`, `{{owner}}` and `<context>`.",
        when: "Night step `episodes`, inside `day records` (`readHere`, `memory/here.ts`); also `life memory here --force`.",
      },
      "memory-b": {
        input: "",
        when: "Night step `pagez` (`readGone`, `memory/gone.ts`); also `life memory gone`; inside `night readings`.",
      },
      // `lines` is a word of the code, but not of the code that builds this prompt's calls.
      "memory-c": {
        input: "Input: the `day`, its `lines`.",
        when: "Night step `episodes`.",
      },
    },
    code
  ).filter((p) => p.startsWith("memory-"));
  expect(problems).toEqual([
    "memory-b: names `pagez`, which the code doesn't have",
    "memory-b: names `readGone`, which the code doesn't have",
    "memory-b: names `memory/gone.ts`, which the code doesn't have",
    "memory-b: names `life memory gone`, which the code doesn't have",
    "memory-b: names `night readings`, which the code doesn't have",
    "memory-b: night step `pagez` is not a step of the night",
    "memory-c: names `lines`, which the code doesn't have",
  ]);
});

listedTest(
  "docs/prompts.md is current (regenerate with bun scripts/gen/prompts-doc.ts)",
  () => {
    expect(readFileSync(join(LIFE_CODE_DIR, PROMPTS_DOC), "utf8")).toBe(
      promptsDoc()
    );
  }
);

test("historical fixture prompt stamps cannot become production prompt references", () => {
  expect(
    isPromptCodeFile("apps/server/src/test-data/stored-record-fixtures.ts")
  ).toBe(false);
  expect(isPromptCodeFile("apps/server/src/models/made-up.test.ts")).toBe(
    false
  );
  expect(isPromptCodeFile("apps/server/src/models/prompt-parts.ts")).toBe(true);
  expect(
    readPromptCalls().some((call) => call.file.includes("/test-data/"))
  ).toBe(false);
});
