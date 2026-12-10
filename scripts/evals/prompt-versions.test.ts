import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "@life/server/src/core/hash";
import { LIFE_CODE_DIR, OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { readPromptFiles } from "../gen/prompts-doc";
import type { StageFixture } from "./prompt-versions";
import {
  evaluateStage,
  jsonDigest,
  readPromptVersions,
  receiptCodeDigest,
  receiptProblemsOf,
  STAGES,
  versionProblemsOf,
} from "./prompt-versions";

const filesNow = () =>
  readPromptFiles().map(({ file }) => ({
    file,
    text: readFileSync(join(LIFE_CODE_DIR, "prompts", file), "utf8"),
  }));

test("every prompt file is frozen by its digest, with its re-check recorded", () => {
  expect(versionProblemsOf(filesNow(), readPromptVersions())).toEqual([]);
});

test("stage coverage has no exemption: every family has one suite and two distinct named cases", () => {
  expect(
    [...new Set(readPromptFiles().map((file) => file.name))].sort()
  ).toEqual(Object.keys(STAGES).sort());
  for (const [stage, fixture] of Object.entries(STAGES)) {
    expect(fixture.cases.length).toBe(2);
    expect(new Set(fixture.cases.map((item) => item.id)).size).toBe(2);
    expect(fixture.suite).toStartWith("scripts/evals/");
    if (!fixture.cases.every((item) => item.id.length > 4)) {
      throw new Error(stage);
    }
  }
});

test("in-place matter edits, a missing entry/re-check, retired files and an unregistered stage are refused", () => {
  const files = [
    { file: "memory-matter-filter.v1.md", text: "changed" },
    { file: "b.v1.md", text: "b" },
    { file: "c.v1.md", text: "c" },
    { file: "new.v1.md", text: "new" },
  ];
  const versions = {
    "c.v1.md": { sha256: sha256Hex("c") },
    "gone.v1.md": { rechecked: "gone", sha256: "0" },
    "memory-matter-filter.v1.md": {
      rechecked: "historical cases passed",
      sha256: sha256Hex("old"),
    },
    "new.v1.md": { rechecked: "claimed pass", sha256: sha256Hex("new") },
  };
  const fixtures: Record<string, StageFixture> = {
    c: {
      cases: [],
      composition: false,
      frozen: { "c.v1.md": sha256Hex("c") },
      suite: "scripts/evals/prompt-versions.ts",
    },
    "memory-matter-filter": {
      cases: [],
      composition: false,
      frozen: { "memory-matter-filter.v1.md": sha256Hex("old") },
      suite: "scripts/evals/matter-eval.ts",
    },
  };
  expect(versionProblemsOf(files, versions, () => true, {}, fixtures)).toEqual([
    "memory-matter-filter.v1.md: edited in place (make a new version file)",
    "b.v1.md: no entry in prompts/versions.json",
    "c.v1.md: no rechecked",
    "new.v1.md: stage has no named case fixture",
    "gone.v1.md: an entry with no file",
  ]);
});

test("historical rechecked text survives registration, but a bumped version cannot reuse it", () => {
  const fixture = {
    cases: [],
    composition: false,
    frozen: { "a.v1.md": sha256Hex("old") },
    suite: "scripts/evals/prompt-versions.ts",
  };
  const old = { rechecked: "none: historical", sha256: sha256Hex("old") };
  expect(
    versionProblemsOf(
      [{ file: "a.v1.md", text: "old" }],
      { "a.v1.md": old },
      () => true,
      { a: fixture.suite },
      { a: fixture }
    )
  ).toEqual([]);
  expect(
    versionProblemsOf(
      [{ file: "a.v2.md", text: "new" }],
      { "a.v2.md": { ...old, sha256: sha256Hex("new") } },
      () => true,
      { a: fixture.suite },
      { a: fixture }
    )
  ).toEqual([
    "a.v2.md: no live receipt",
    "a.v2.md: has a suite (scripts/evals/prompt-versions.ts) but re-checked none",
  ]);
});

const receiptFixture = () => {
  const file = "a.v2.md";
  const fixture: StageFixture = {
    cases: [
      {
        checks: [{ equals: "11", path: "answer" }],
        id: "supported",
        input: { fact: "Avery leaves at 11" },
      },
    ],
    composition: false,
    frozen: {},
    suite: "scripts/evals/prompt-versions.ts",
  };
  const [item] = fixture.cases;
  if (!item) {
    throw new Error("no fixture");
  }
  const call = {
    id: "supported",
    input: item.input,
    log: {
      engine: "claude",
      input: 20,
      model: "sonnet",
      ok: true,
      output: 4,
      prompt: "a.v2",
      run: "prompt-case-one",
    },
    output: { answer: "11" },
    run: "prompt-case-one",
    system: "actual enclosing text",
  };
  const calls = [call];
  const outcome = {
    id: "supported",
    inputSha256: jsonDigest(call.input),
    outputSha256: jsonDigest(call.output),
    passed: true,
    systemSha256: sha256Hex(call.system),
  };
  const receipt = {
    codeSha256: receiptCodeDigest(() => "code"),
    engine: "claude",
    file,
    mode: "live",
    model: "sonnet",
    outcomes: [outcome],
    outputs: "prompts/rechecks/a.calls.json",
    outputsSha256: jsonDigest(calls),
    promptSha256: sha256Hex("new"),
    realCalls: 1,
  };
  const version = {
    receipt: "prompts/rechecks/a.json",
    rechecked: "supported passed",
    sha256: sha256Hex("new"),
  };
  const read = (path: string) => {
    if (path === version.receipt) {
      return JSON.stringify(receipt);
    }
    return path === receipt.outputs ? JSON.stringify(calls) : "code";
  };
  return {
    call,
    calls,
    fixture,
    item,
    outcome,
    problems: () => receiptProblemsOf(file, "new", version, fixture, read),
    read,
    receipt,
    version,
  };
};

test("receipt validator rejects replay, zero/missing calls, stale composition/input/output/code and failed outcomes", () => {
  expect(receiptFixture().problems()).toEqual([]);
  for (const mutate of [
    (r: ReturnType<typeof receiptFixture>) => {
      r.receipt.mode = "replay";
    },
    (r: ReturnType<typeof receiptFixture>) => {
      r.receipt.realCalls = 0;
    },
    (r: ReturnType<typeof receiptFixture>) => {
      r.receipt.engine = "";
    },
    (r: ReturnType<typeof receiptFixture>) => {
      r.receipt.codeSha256 = "stale";
    },
    (r: ReturnType<typeof receiptFixture>) => {
      r.receipt.promptSha256 = "stale";
    },
    (r: ReturnType<typeof receiptFixture>) => {
      r.calls.length = 0;
    },
    (r: ReturnType<typeof receiptFixture>) => {
      r.call.system = "stale";
    },
    (r: ReturnType<typeof receiptFixture>) => {
      r.call.log.output = 0;
    },
    (r: ReturnType<typeof receiptFixture>) => {
      r.call.log.run = "another";
    },
    (r: ReturnType<typeof receiptFixture>) => {
      r.call.output.answer = "12";
    },
    (r: ReturnType<typeof receiptFixture>) => {
      r.outcome.passed = false;
    },
    (r: ReturnType<typeof receiptFixture>) => {
      r.item.input = { fact: "different" };
    },
  ]) {
    const row = receiptFixture();
    mutate(row);
    expect(row.problems().length).toBeGreaterThan(0);
  }
  const missing = receiptFixture();
  expect(
    receiptProblemsOf(
      "a.v2.md",
      "new",
      missing.version,
      missing.fixture,
      () => {
        throw new Error("missing output");
      }
    )
  ).not.toEqual([]);
});

test("the actual case runner's injected replay cannot emit an accepted live receipt", async () => {
  const marker = join(OWNER_DATA_DIR, "fabricated-prompt-cases.json");
  writeFileSync(marker, "{}");
  const receipt = await evaluateStage("ask-access-page", async () => ({
    doneSeenBy: "access",
    granted: false,
    manualDone: false,
  }));
  expect(receipt.mode).toBe("replay");
  expect(receipt.realCalls).toBe(0);
  expect(receipt.outcomes.every((outcome) => outcome.passed)).toBe(true);
});

for (const [stage, fixture] of Object.entries(STAGES).filter(([, value]) =>
  value.cases.every((item) => item.checks?.length)
)) {
  test(`replay of actual ${stage} composition: ${fixture.cases.map((item) => item.id).join(" / ")}`, async () => {
    writeFileSync(join(OWNER_DATA_DIR, "fabricated-prompt-cases.json"), "{}");
    const receipt = await evaluateStage(stage, (_input, system, id) => {
      expect(system.length).toBeGreaterThan(30);
      expect(system).not.toContain("{{owner}}");
      const item = fixture.cases.find((candidate) => candidate.id === id);
      const result: Record<string, unknown> = {};
      for (const check of item?.checks ?? []) {
        let into = result;
        const parts = check.path.split(".");
        const key = parts.pop();
        if (!key) {
          throw new Error("empty check path");
        }
        for (const part of parts) {
          into[part] ??= {};
          into = into[part] as Record<string, unknown>;
        }
        into[key] = Object.hasOwn(check, "equals")
          ? check.equals
          : check.includes;
      }
      return Promise.resolve(result);
    });
    expect(receipt.mode).toBe("replay");
    expect(receipt.realCalls).toBe(0);
    expect(receipt.outcomes.length).toBe(2);
  });
}
