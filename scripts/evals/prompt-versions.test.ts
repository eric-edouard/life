import { describe, expect, it, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { LIFE_CODE_DIR, OWNER_DATA_DIR } from "@life/server/src/core/paths";

import { readPromptFiles } from "../gen/prompts-doc";
import type { StageFixture } from "./prompt-versions";
import {
  casePasses,
  bootstrapFabricatedPromptDir,
  evaluateNamedCases,
  evaluateStage,
  jsonDigest,
  outputOf,
  planStageCalls,
  portableSystemOf,
  primaryRouteProblemOf,
  readPromptVersions,
  readStageSystem,
  receiptCodeDigest,
  receiptCodeFilesOf,
  receiptProblemsOf,
  renderedSystemProblemsOf,
  STAGES,
  stageOf,
  versionProblemsOf,
} from "./prompt-versions";

const filesNow = () =>
  readPromptFiles().map(({ file }) => ({
    file,
    text: readFileSync(join(LIFE_CODE_DIR, "prompts", file), "utf-8"),
  }));

test("a case's `oneOf` takes any listed value and refuses the rest", () => {
  const item = { checks: [{ oneOf: [0, 1], path: "n" }], id: "one-of" };
  expect([0, 1, 3].map((n) => casePasses(item, { n }))).toEqual([
    true,
    true,
    false,
  ]);
  expect(casePasses(item, {})).toBe(false);
  const either = { checks: [{ equals: 2, path: "acts.kind=b.n" }], id: "any" };
  const acts = [
    { kind: "a", n: 1 },
    { kind: "b", n: 2 },
  ];
  expect(casePasses(either, { acts })).toBe(true);
  expect(casePasses(either, { acts: acts.toReversed() })).toBe(true);
  expect(casePasses(either, { acts: acts.slice(0, 1) })).toBe(false);
});

test("`*` with `equals` compares the values themselves, never their text", () => {
  const item = { checks: [{ equals: [1], path: "parts.*.keep" }], id: "keep" };
  const passes = (...parts: object[]) => casePasses(item, { parts });
  expect(passes({ keep: 1 }, { markdown: "New." })).toBe(true);
  expect(passes({ keep: "1" })).toBe(false);
  expect(passes({ keep: [1] })).toBe(false);
  expect(passes({ keep: 1 }, { keep: 2 })).toBe(false);
  expect(passes({ markdown: "New." })).toBe(false);
});

test("a case's `anyOf` takes one whole list of checks, never a mix", () => {
  const item = {
    checks: [
      {
        anyOf: [
          [{ equals: 1, path: "a" }],
          [
            { equals: 2, path: "a" },
            { equals: 2, path: "b" },
          ],
        ],
        path: "",
      },
    ],
    id: "any-of",
  };
  expect(
    [{ a: 1 }, { a: 2, b: 2 }, { a: 2, b: 1 }].map((o) => casePasses(item, o))
  ).toEqual([true, true, false]);
});

test("a case's `not` refuses that value alone, and passes one left out", () => {
  const item = { checks: [{ not: "none", path: "why" }], id: "not" };
  expect(
    [{ why: "none" }, { why: "legal" }, {}].map((o) => casePasses(item, o))
  ).toEqual([false, true, true]);
});

test("a question case reads the block as his phone gets it: the reply alone is a reply, and wrong fields are no question", () => {
  const caseOf = (id: string) => {
    const item = STAGES["main-session"]?.cases.find((c) => c.id === id);
    if (!item) {
      throw new Error(`no case ${id}`);
    }
    return item;
  };
  const settled = caseOf("question-settled-by-averys-words");
  const reply = (body: unknown) =>
    `Done.\n\n\`\`\`life:question\n${JSON.stringify(body)}\n\`\`\``;
  const settling = { settles: [{ entry: 812, how: "You took the 8:00" }] };
  // The model's own answer of 23 Dec 2026: the reply, not wrapped; the only JSON in it is the block's.
  const passes = (item: typeof settled, body: unknown) =>
    casePasses(item, outputOf(item, body, reply(body)));
  expect(passes(settled, settling)).toBe(true);
  expect(casePasses(settled, { reply: reply(settling) })).toBe(true);
  expect(passes(settled, { settles: [{ entry: 811 }] })).toBe(false);
  expect(passes(settled, { settles: [{ id: 812 }] })).toBe(false);
  expect(casePasses(settled, { reply: "Done. 812" })).toBe(false);
  // Plain or explained answers are both a question; settling one is not.
  const hotel = caseOf("question-when-the-choice-is-averys");
  const explained = (field: string) => ({
    questions: [
      {
        answers: ["Hafenblick", "Stadtgarten"].map((name) => ({
          [field]: name,
          why: "It suits.",
        })),
        name: "Hotel",
        question: "Which hotel?",
      },
    ],
  });
  expect(passes(hotel, { answers: ["Hafenblick", "Stadtgarten"] })).toBe(true);
  expect(passes(hotel, explained("answer"))).toBe(true);
  expect(passes(hotel, explained("label"))).toBe(false);
  expect(
    casePasses(hotel, {
      reply: `Hafenblick or Stadtgarten? ${reply({ settles: [{ entry: 812 }] })}`,
    })
  ).toBe(false);
  const together = caseOf("questions-asked-together");
  const asked = (answer: string, why: string) => ({
    questions: ["Train", "Hotel", "Saturday"].map((name) => ({
      answers: ["16:40", "Hafenblick"].map((words) => ({
        [answer]: words,
        [why]: "It suits.",
      })),
      name,
      question: "Which?",
    })),
  });
  expect(passes(together, asked("answer", "why"))).toBe(true);
  expect(passes(together, asked("label", "why"))).toBe(false);
});

test("a spoken date passes as a number or in words, and never when it is missing", () => {
  const item = STAGES["main-session"]?.cases.find(
    (c) => c.id === "siri-answer-spoken-plainly"
  );
  const passes = (spoken: string) =>
    item && casePasses(item, { hasRefOrMarkdown: false, spoken });
  expect(passes("The plumber came yesterday, Thursday the 18th.")).toBe(true);
  expect(passes("The plumber came yesterday, Thursday the eighteenth.")).toBe(
    true
  );
  expect(passes("The plumber came yesterday, Thursday.")).toBe(false);
});

test("a case's `excludes` refuses a text its pattern finds: a link that repeats the words before it", () => {
  const pattern = STAGES["life-first-message"]?.cases
    .flatMap((c) => c.checks ?? [])
    .find((c) => c.excludes !== undefined)?.excludes;
  const item = { checks: [{ excludes: pattern, path: "m" }], id: "excludes" };
  const link = "(life:obs_00000000000e)";
  expect(
    [
      `The spare keys need to reach Dana [the spare keys]${link}.`,
      `You said you would [bring Dana the spare keys]${link} today.`,
      null,
    ].map((m) => casePasses(item, { m }))
  ).toEqual([false, true, false]);
});

test("every prompt file is frozen by its digest, with its re-check recorded", async (): Promise<void> => {
  expect(versionProblemsOf(filesNow(), readPromptVersions())).toEqual([]);
  const rendered = await Promise.all(
    Object.entries(readPromptVersions()).map(([file, version]) =>
      renderedSystemProblemsOf(file, version)
    )
  );
  expect(rendered.flat()).toEqual([]);
  const folder = join(LIFE_CODE_DIR, "prompts/rechecks");
  const examples = (await readdir(folder)).filter((file) =>
    file.endsWith(".calls.json")
  );
  await Promise.all(
    examples.map(async (name: string): Promise<void> => {
      const receipt = await readFile(join(folder, name), "utf-8");
      expect([
        name,
        receipt.includes("/Users/") || receipt.includes("/home/"),
      ]).toStrictEqual([name, false]);
    })
  );
});

test("stage coverage has no exemption: every family has one suite and distinct named cases", () => {
  expect(
    [...new Set(readPromptFiles().map((file) => file.name))].sort()
  ).toEqual(Object.keys(STAGES).sort());
  for (const [stage, fixture] of Object.entries(STAGES)) {
    const answerAndProgressCases = 4;
    expect(fixture.cases.length).toBeGreaterThanOrEqual(
      stage === "main-session" ? answerAndProgressCases : 2
    );
    expect(new Set(fixture.cases.map((item) => item.id)).size).toBe(
      fixture.cases.length
    );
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
  const call: {
    id: string;
    input: unknown;
    log: {
      engine: string;
      host?: string;
      input: number;
      model: string;
      ok: boolean;
      output: number;
      prompt: string;
      router?: string;
      run: string;
    };
    output: { answer: string };
    run: string;
    system: string;
  } = {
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
    codeSha256: receiptCodeDigest(stageOf(file), () => "code"),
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

test("a receipt names every router:host its calls were answered on, so a fallback shows", () => {
  const routed = (row: ReturnType<typeof receiptFixture>) => {
    // Keys in the schema's (alphabetical) order, as a parsed live call has them.
    const { engine, input, model, ok, output, prompt, run } = row.call.log;
    row.call.log = {
      engine,
      host: "Example",
      input,
      model,
      ok,
      output,
      prompt,
      router: "openrouter",
      run,
    };
    row.receipt.outputsSha256 = jsonDigest(row.calls);
    return row;
  };
  const honest = routed(receiptFixture());
  Object.assign(honest.receipt, { routes: ["openrouter:Example"] });
  expect(honest.problems()).toEqual([]);
  // A receipt that hides or misnames the host its calls used is refused.
  expect(routed(receiptFixture()).problems()).not.toEqual([]);
  const misnamed = routed(receiptFixture());
  Object.assign(misnamed.receipt, { routes: ["openrouter:DeepInfra"] });
  expect(misnamed.problems()).not.toEqual([]);
});

test("a live case run refuses to start when the engine's first router has no key", () => {
  const llm = {
    engine: "openrouter",
    model: "openrouter:deepseek/deepseek-v4.1-flash@deepinfra/fp8=low",
  };
  expect(primaryRouteProblemOf(llm, { OTHER_KEY: "k" })).toContain(
    "needs OPENROUTER_API_KEY"
  );
  expect(primaryRouteProblemOf(llm, { OPENROUTER_API_KEY: " " })).toContain(
    "needs OPENROUTER_API_KEY"
  );
  expect(
    primaryRouteProblemOf(llm, { OPENROUTER_API_KEY: "k" })
  ).toBeUndefined();
  expect(
    primaryRouteProblemOf(
      { engine: "openrouter", model: "deepseek/x@first" },
      {}
    )
  ).toContain("needs OPENROUTER_API_KEY");
  expect(
    primaryRouteProblemOf({ engine: "claude", model: "sonnet" }, {})
  ).toBeUndefined();
});

const BASE_RECEIPT_FILES: Record<string, string> = {
  "apps/server/src/agent-service/assignments/first-turns.ts": "v1",
  "apps/server/src/events/events.ts": "v1",
  "apps/server/src/models/llm.ts": "v1",
  "apps/server/src/models/prompt-parts.ts": "v1",
  "apps/server/src/test-data/model-stage-fixtures.json": JSON.stringify({
    "event-message": { cases: [{ id: "e1" }] },
    "first-turn": { cases: [{ id: "ft1" }] },
    "setup-interview": { cases: [{ id: "s1" }] },
  }),
  "scripts/evals/prompt-versions.ts": "v1",
};
const readReceiptFixture =
  (overrides: Record<string, string> = {}): ((file: string) => string) =>
  (file: string): string =>
    overrides[file] ?? BASE_RECEIPT_FILES[file] ?? "same";
const byStageName = (a: string, b: string): number => a.localeCompare(b);
const staleStagesFor = (overrides: Record<string, string>): string[] =>
  Object.keys(STAGES)
    .filter(
      (stage: string): boolean =>
        receiptCodeDigest(stage, readReceiptFixture(overrides)) !==
        receiptCodeDigest(stage, readReceiptFixture())
    )
    .toSorted(byStageName);

describe("receiptCodeDigest consumer isolation", (): void => {
  it("isolates first-turns.ts to first-turn", (): void => {
    expect(receiptCodeFilesOf("first-turn")).toContain(
      "apps/server/src/agent-service/assignments/first-turns.ts"
    );
    expect(
      staleStagesFor({
        "apps/server/src/agent-service/assignments/first-turns.ts": "v2",
      })
    ).toStrictEqual(["first-turn"]);
  });

  it("isolates owner-request submission and needs consumers across ask pages", (): void => {
    expect(
      staleStagesFor({
        "apps/server/src/memory/owner-requests/request-submission.ts": "v2",
      })
    ).toStrictEqual(["owner-request-rules", "owner-request-self-check"]);
    expect(
      staleStagesFor({ "apps/server/src/memory/asks/needs.ts": "v2" })
    ).toStrictEqual([
      "ask-access-page",
      "ask-account-page",
      "ask-admin-page",
      "ask-browser-page",
      "ask-qr-page",
      "ask-sign-in-page",
      "owner-request-rules",
      "owner-request-self-check",
    ]);
  });
});

describe("a version pointer edit", (): void => {
  const Pointers =
    "apps/server/src/memory/owner-requests/owner-request-pages.ts";
  const [file, version] = Object.entries(readPromptVersions()).find(
    ([f]) => stageOf(f) === "owner-request-rules"
  ) ?? ["", { rechecked: "", sha256: "" }];

  it("stales no stage's code digest: a bump stales only what it renders differently", async (): Promise<void> => {
    // Regression (#3670): pointing owner-request-rules at v4 staled agent-service-brief and ask-sign-in-page, whose
    // rendered prompts it left byte for byte.
    expect(staleStagesFor({ [Pointers]: "v2" })).toStrictEqual([]);
    expect(await renderedSystemProblemsOf(file, version)).toEqual([]);
  });

  it("still stales a receipt whose rendered system text changed", async (): Promise<void> => {
    const problems = await renderedSystemProblemsOf(
      file,
      version,
      async (stage, f, item) =>
        `${await readStageSystem(stage, f, item)} A real text change.`
    );
    expect(problems.length).toBe(
      new Map(Object.entries(STAGES)).get("owner-request-rules")?.cases
        .length ?? -1
    );
    expect(problems[0]).toContain("stale live receipt");
  });
});

describe("an agent-packet edit", (): void => {
  const AgentPacket =
    "apps/server/src/agent-service/assignments/agent-packet.ts";
  const stageEntries = (["main-session", "answer-first"] as const).map(
    (stage) => ({
      entry: Object.entries(readPromptVersions()).find(
        ([f]) => stageOf(f) === stage
      ) ?? ["", { rechecked: "", sha256: "" }],
      stage,
    })
  );

  it("stales only agent-service-brief's code digest, leaving main-session and answer-first fresh", async (): Promise<void> => {
    expect(staleStagesFor({ [AgentPacket]: "v2" })).toStrictEqual([
      "agent-service-brief",
    ]);
    const rendered = await Promise.all(
      stageEntries.map(({ entry: [file, version] }) =>
        renderedSystemProblemsOf(file, version)
      )
    );
    expect(rendered).toEqual([[], []]);
  });

  it("a main brief version bump edits no stage's code digest; the rendered check below catches its text", (): void => {
    expect(
      staleStagesFor({
        "apps/server/src/agent-service/assignments/main-brief-prompt.ts": "v2",
      })
    ).toStrictEqual([]);
  });

  it("still stales main-session and answer-first when their rendered system text changes", async (): Promise<void> => {
    const results = await Promise.all(
      stageEntries.map(async ({ entry: [file, version], stage }) => ({
        problems: await renderedSystemProblemsOf(
          file,
          version,
          async (s, f, item) =>
            `${await readStageSystem(s, f, item)} A real text change.`
        ),
        stage,
      }))
    );
    for (const { problems, stage } of results) {
      expect(problems.length).toBe(
        new Map(Object.entries(STAGES)).get(stage)?.cases.length ?? -1
      );
      expect(problems[0]).toContain("stale live receipt");
    }
  });
});

describe("receiptCodeDigest fixtures and omitted shared files", (): void => {
  it("isolates per-stage fixtures, ignores raw llm.ts/prompt-parts.ts edits, and keeps stage code scoped", (): void => {
    const fixtureEdit = readReceiptFixture({
      "apps/server/src/test-data/model-stage-fixtures.json": JSON.stringify({
        "event-message": { cases: [{ id: "e1" }] },
        "first-turn": { cases: [{ id: "ft2" }] },
        "setup-interview": { cases: [{ id: "s1" }] },
      }),
    });
    expect(receiptCodeDigest("first-turn", fixtureEdit)).not.toBe(
      receiptCodeDigest("first-turn", readReceiptFixture())
    );
    expect(receiptCodeDigest("setup-interview", fixtureEdit)).toBe(
      receiptCodeDigest("setup-interview", readReceiptFixture())
    );
    const sharedEdit = readReceiptFixture({
      "apps/server/src/models/llm.ts": "v2",
      "apps/server/src/models/prompt-parts.ts": "v2",
    });
    expect(receiptCodeDigest("setup-interview", sharedEdit)).toBe(
      receiptCodeDigest("setup-interview", readReceiptFixture())
    );
    const stageEdit = readReceiptFixture({
      "apps/server/src/events/events.ts": "v2",
    });
    expect(receiptCodeDigest("event-message", stageEdit)).not.toBe(
      receiptCodeDigest("event-message", readReceiptFixture())
    );
    const runnerEdit = readReceiptFixture({
      "scripts/evals/prompt-versions.ts": "v2",
    });
    expect(receiptCodeDigest("setup-interview", runnerEdit)).toBe(
      receiptCodeDigest("setup-interview", readReceiptFixture())
    );
  });

  it("plans stage call counts and bootstraps an isolated synthetic dir", async (): Promise<void> => {
    const plan = planStageCalls(["first-turn", "spending-stop"]);
    expect(plan).toStrictEqual({
      stages: [
        { calls: 2, stage: "first-turn" },
        { calls: 2, stage: "spending-stop" },
      ],
      totalCalls: 4,
    });
    const dir = join(OWNER_DATA_DIR, "bootstrap-test-dir");
    await bootstrapFabricatedPromptDir(dir);
    expect(await readFile(join(dir, "truth/me.md"), "utf-8")).toContain(
      "Avery"
    );
    expect(
      await readFile(join(dir, "fabricated-prompt-cases.json"), "utf-8")
    ).toContain('"synthetic": true');
  });
});

test("the actual case runner's injected replay cannot emit an accepted live receipt", async () => {
  const marker = join(OWNER_DATA_DIR, "fabricated-prompt-cases.json");
  writeFileSync(marker, "{}");
  const receipt = await evaluateStage("ask-access-page", () =>
    Promise.resolve({
      check: "screen_recording",
      doneSeenBy: "access",
      granted: false,
      manualDone: false,
    })
  );
  expect(receipt.mode).toBe("replay");
  expect(receipt.realCalls).toBe(0);
  expect(
    receipt.outcomes.every((outcome) => Object.is(outcome.passed, true))
  ).toBe(true);
});

test("named-cases-run-to-the-end: each asked case is reported, one failing stops no other, an unknown one runs none", async () => {
  writeFileSync(join(OWNER_DATA_DIR, "fabricated-prompt-cases.json"), "{}");
  const stage = "memory-matter-observer";
  const asked: string[] = [];
  const answer = (_input: unknown, _system: string, id: string) => {
    asked.push(id);
    return Promise.resolve({ actions: [] });
  };
  const results = await evaluateNamedCases(
    stage,
    ["request-serves-open-matter", "promo-owes-nothing"],
    answer
  );
  expect(results[0]?.problem).toContain(
    "failed case: request-serves-open-matter"
  );
  expect(results[1]).toEqual({ id: "promo-owes-nothing" });
  await expect(
    evaluateNamedCases(stage, ["promo-owes-nothing", "no-such"], answer)
  ).rejects.toThrow("no case no-such");
  expect(asked).toHaveLength(2);
});

test("receipt writer neutralizes machine paths and validator rejects receipts carrying them", async () => {
  const sample =
    '{"argv":["/Users/alice/.bun/bin/bun","/home/alice/life/entry.ts"],"env":{"LIFE_OWNER_DATA_DIR":"/private/tmp/life-prompt-cases-abc","WIN":"C:\\\\Users\\\\alice\\\\life"},"url":"https://example.com","ref":"life:note:1"}';
  const portable = portableSystemOf(sample);
  expect(portable).not.toContain("/Users/");
  expect(portable).not.toContain("/home/");
  expect(portable).not.toContain("/private/tmp/");
  expect(portable).not.toContain("C:\\\\Users");
  expect(portable).toContain("https://example.com");
  expect(portable).toContain("life:note:1");

  // Receipt validator rejects a receipt whose recorded system still carries a machine path.
  const dirty = receiptFixture();
  dirty.call.system = "helper at /Users/alice/.bun/bin/bun";
  dirty.outcome.systemSha256 = sha256Hex(dirty.call.system);
  dirty.receipt.outputsSha256 = jsonDigest(dirty.calls);
  expect(dirty.problems()).toContain("live receipt contains machine path");

  // Writer (`evaluateStage`) hashes the portable system rather than raw machine paths from readMainBrief().
  writeFileSync(join(OWNER_DATA_DIR, "fabricated-prompt-cases.json"), "{}");
  const seenSystems: string[] = [];
  const receipt = await evaluateStage("answer-first", (_input, system, id) => {
    seenSystems.push(system);
    return Promise.resolve(
      id === "q4-answer-first-direct-answer"
        ? { answer: "# 11:00\n\nCheckout at 11:00 (note:checkout)." }
        : { sendNow: true, tool: "submit_request_for_owner" }
    );
  });
  expect(seenSystems.length).toBe(2);
  const [firstRaw] = seenSystems;
  if (firstRaw === undefined) {
    throw new Error("expected captured system");
  }
  expect(firstRaw).not.toBe(portableSystemOf(firstRaw));
  expect(receipt.outcomes[0]?.systemSha256).toBe(
    sha256Hex(portableSystemOf(firstRaw))
  );
});

describe("registered worker composition", () => {
  test("only full own-Life cases include recovery guidance", async (): Promise<void> => {
    const stage = "agent-service-brief";
    const fixture = STAGES[stage];
    if (!fixture) {
      throw new Error(`missing stage fixture: ${stage}`);
    }
    const { cases } = fixture;
    const variants = await Promise.all(
      cases.map(async (item): Promise<boolean> => {
        const system = await readStageSystem(
          stage,
          "agent-service-brief.v24.md",
          item
        );
        // A read-only turn can sign in nowhere, so it is told nothing of recovery.
        const canRecover =
          (item.ownLife ?? false) && !item.id.includes("read-only");
        expect(system.includes("email code or recovery")).toBe(canRecover);
        return canRecover;
      })
    );
    expect(new Set(variants).size).toBe(2);
  });
});

describe("ask-pages composition", () => {
  test("a case reads the pages it names, a send's two otherwise", async (): Promise<void> => {
    const stage = "ask-pages";
    const systemOf = async (item: { id: string; pages?: string[] }) =>
      await readStageSystem(stage, "ask-pages.v13.md", item);
    const send = await systemOf({ id: "send" });
    expect(send).toContain("Mark the one option that sends it");
    expect(send).not.toContain("life visual");
    // regression case: visual-cases-read-the-visual-guide
    const visual = (STAGES[stage]?.cases ?? []).filter((c) =>
      c.id.includes("visual")
    );
    const guides = await Promise.all(visual.map(systemOf));
    expect(guides.map((g) => g.includes("life visual <file>"))).toEqual([
      true,
      true,
    ]);
    await expect(systemOf({ id: "typo", pages: ["visuals"] })).rejects.toThrow(
      "No page ask/visuals"
    );
  });
});

/** A question block of each form, for the replayed cases that read one (`reply.question`). */
const QUESTION_BODIES: Record<string, unknown> = {
  answers: ["Hafenblick", "Stadtgarten"],
  questions: ["Train", "Hotel", "Saturday"].map((name) => ({
    answers: [{ answer: "One", why: "It suits." }, { answer: "Two" }],
    name,
    question: "Which?",
  })),
  settles: [{ entry: 812, name: "Hotel" }],
};

// A newly versioned prompt must replay even when its earlier fixture had only case IDs.
const liveStages = new Set(
  filesNow()
    .filter(
      ({ file, text }) =>
        STAGES[stageOf(file)]?.frozen[file] !== sha256Hex(text)
    )
    .map(({ file }) => stageOf(file))
);
for (const [stage, fixture] of Object.entries(STAGES).filter(
  ([name, value]) =>
    liveStages.has(name) ||
    value.cases.every((item) => (item.checks?.length ?? 0) > 0)
)) {
  test(`replay of actual ${stage} composition: ${fixture.cases.map((item) => item.id).join(" / ")}`, async () => {
    writeFileSync(join(OWNER_DATA_DIR, "fabricated-prompt-cases.json"), "{}");
    const receipt = await evaluateStage(stage, (_input, system, id) => {
      expect(system.length).toBeGreaterThan(30);
      expect(system).not.toContain("{{owner}}");
      const item = fixture.cases.find((candidate) => candidate.id === id);
      const preview = item?.preview;
      const lines = preview ? [preview.question, preview.context] : [];
      for (const line of lines) {
        expect(system).toContain(line);
      }
      const result: Record<string, unknown> = {};
      let block = "";
      // An `anyOf` is answered by its first list.
      for (const check of (item?.checks ?? []).flatMap(
        (c) => c.anyOf?.[0] ?? [c]
      )) {
        const [reply, kind, asked = "answers"] = check.path.split(".");
        if (reply === "reply" && kind === "contact") {
          const name = check.path.split(".name=")[1] ?? "Example Cafe";
          const body = JSON.stringify({
            name,
            number: "+1 202 555 0146",
            kind: "organization",
          });
          block = `\`\`\`life:contact\n${body}\n\`\`\`\n`;
          continue;
        }
        if (reply === "reply" && kind === "question") {
          const body = JSON.stringify({ [asked]: QUESTION_BODIES[asked] });
          block = `\`\`\`life:question\n${body}\n\`\`\`\n`;
          continue;
        }
        const nestedObject = (
          obj: Record<string, unknown>,
          keyName: string
        ): Record<string, unknown> => {
          const current = obj[keyName];
          const next: Record<string, unknown> =
            typeof current === "object" &&
            current !== null &&
            !Array.isArray(current)
              ? Object.fromEntries(Object.entries(current))
              : {};
          obj[keyName] = next;
          return next;
        };
        let into = result;
        const parts = check.path.split(".");
        const star = parts.indexOf("*");
        if (star > 0) {
          for (const part of parts.slice(0, star - 1)) {
            into = nestedObject(into, part);
          }
          const [arrKey = "", field = ""] = [parts[star - 1], parts[star + 1]];
          const existing = into[arrKey];
          const firstItem: unknown = Array.isArray(existing)
            ? existing[0]
            : undefined;
          const first: Record<string, unknown> =
            typeof firstItem === "object" && firstItem !== null
              ? Object.fromEntries(Object.entries(firstItem))
              : {};
          into[arrKey] = [first];
          first[field] = Object.hasOwn(check, "equals")
            ? [check.equals].flat()[0]
            : Object.hasOwn(check, "includes")
              ? [first[field], check.includes].flat().filter(Boolean)
              : (first[field] ?? []);
          continue;
        }
        const key = parts.pop();
        if (key === undefined || key === "") {
          throw new Error("empty check path");
        }
        for (const part of parts) {
          into = nestedObject(into, part);
        }
        into[key] = Object.hasOwn(check, "equals")
          ? check.equals
          : (check.oneOf?.[0] ??
            [into[key], check.includes, check.includesOneOf?.[0]]
              .filter(Boolean)
              .join(" "));
      }
      if (block) {
        result.reply = `${block}${String(result.reply)}`;
      }
      return Promise.resolve(result);
    });
    expect(receipt.mode).toBe("replay");
    expect(receipt.realCalls).toBe(0);
    expect(receipt.outcomes.length).toBe(fixture.cases.length);
  });
}
