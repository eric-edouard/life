import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  readStageSystem,
  STAGES,
} from "../../../../scripts/evals/prompt-versions";
import { readPromptFiles } from "../../../../scripts/gen/prompts-doc";
import { Engine } from "../core/engine";
import { LIFE_CODE_DIR, OWNER_DATA_DIR } from "../core/paths";
import type { CallReads } from "./contract/model-call";
import { describeAt } from "./describer";
import { askOnce, llmFor, PROVIDERS } from "./llm";
import { askCodexWith } from "./providers/codex/codex";

// These replays exercise actual provider adapters, never attest to prompt quality or replace stage-writer tests.
const root = mkdtempSync(join(tmpdir(), "life-stage-replay-"));
const savedEnv = { ...process.env };
process.env.OPENROUTER_API_KEY = "fabricated-key";
let answer = { accepted: true, case: "" };
let expectedSystem = "";
let expectedInput: unknown;
let calls = 0;
const replayed = new Set<string>();

const ClaudeStdinSchema = z.object({
  message: z.object({
    content: z.array(z.object({ text: z.string() })),
  }),
});
const LocalPhotoBodySchema = z.object({
  chat_template_kwargs: z.object({ enable_thinking: z.literal(false) }),
  messages: z.array(
    z.object({
      content: z.array(z.object({ text: z.string().optional() })),
    })
  ),
});
const OpenRouterBodySchema = z
  .object({
    messages: z.tuple([
      z.object({ content: z.string() }),
      z.object({
        content: z.array(z.object({ text: z.string() })),
      }),
    ]),
    provider: z.object({ only: z.array(z.string()) }),
  })
  .passthrough();

const fakeFetch = (
  fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
): typeof fetch => Object.assign(fn, { preconnect: fetch.preconnect });
const replayCodex = spyOn(PROVIDERS.codex, "ask").mockImplementation((call) =>
  askCodexWith(call, { binary: join(root, "codex") })
);
const fakeSpawn = (
  onSpawn: (
    argv: string[],
    options: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      stdin?: unknown;
    }
  ) => {
    exited: Promise<number>;
    signalCode?: NodeJS.Signals | null;
    stderr: Response["body"];
    stdout: Response["body"];
  }
): typeof Bun.spawn => {
  function impl<
    const In extends Bun.Spawn.Writable = "ignore",
    const Out extends Bun.Spawn.Readable = "pipe",
    const Err extends Bun.Spawn.Readable = "inherit",
  >(
    cmdOrOptions:
      | string[]
      | (Bun.Spawn.SpawnOptions<In, Out, Err> & { cmd: string[] }),
    options?: Bun.Spawn.SpawnOptions<In, Out, Err>
  ): Bun.Subprocess<In, Out, Err> {
    const argv = Array.isArray(cmdOrOptions) ? cmdOrOptions : cmdOrOptions.cmd;
    const opts = Array.isArray(cmdOrOptions) ? options : cmdOrOptions;
    return z.custom<Bun.Subprocess<In, Out, Err>>().parse(
      onSpawn(argv, {
        cwd: opts?.cwd,
        env: opts?.env,
        stdin: opts?.stdin,
      })
    );
  }
  return impl;
};
const spawned = spyOn(Bun, "spawn").mockImplementation(
  fakeSpawn((argv, options) => {
    if (argv.includes("--bundled")) {
      return {
        exited: Promise.resolve(0),
        stderr: new Response("").body,
        stdout: new Response(
          '{"models":[{"slug":"gpt-6.1-sol","base_instructions":""}]}'
        ).body,
      };
    }
    calls += 1;
    const cwd = options.cwd ?? "";
    expect(readdirSync(cwd)).toEqual([]);
    expect(cwd.startsWith(LIFE_CODE_DIR)).toBe(false);
    expect(cwd.startsWith(OWNER_DATA_DIR)).toBe(false);
    expect(options.env).toBeDefined();
    expect(options.env?.OPENROUTER_API_KEY).toBeUndefined();
    const codex = argv.includes("-o");
    if (codex) {
      expect(argv[argv.indexOf("-s") + 1]).toBe("read-only");
      expect(argv).toContain("--ignore-user-config");
      expect(argv).toContain("--ignore-rules");
      expect(argv).toContain(
        `developer_instructions=${JSON.stringify(expectedSystem)}`
      );
      writeFileSync(argv[argv.indexOf("-o") + 1] ?? "", JSON.stringify(answer));
    } else {
      expect(argv[argv.indexOf("--tools") + 1]).toBe("");
      expect(argv).toContain("--strict-mcp-config");
      expect(argv[argv.indexOf("--setting-sources") + 1]).toBe("");
      expect(argv[argv.indexOf("--system-prompt") + 1]).toBe(expectedSystem);
    }
    const stdinText =
      options.stdin instanceof Blob
        ? options.stdin.text()
        : Promise.resolve("");
    const exited = stdinText.then((text) => {
      const input: unknown = JSON.parse(text);
      const parsedInput: unknown = codex
        ? input
        : JSON.parse(
            ClaudeStdinSchema.parse(input).message.content[0]?.text ?? ""
          );
      expect(parsedInput).toEqual(expectedInput);
      return 0;
    });
    const result = codex
      ? {
          type: "turn.completed",
          usage: { input_tokens: 10, output_tokens: 5 },
        }
      : {
          is_error: false,
          num_turns: 1,
          result: JSON.stringify(answer),
          type: "result",
          usage: { input_tokens: 10, output_tokens: 5 },
        };
    return {
      exited,
      signalCode: null,
      stderr: new Response("").body,
      stdout: Response.json(result).body,
    };
  })
);
const actualFile = Bun.file;
const files = spyOn(Bun, "file").mockImplementation(
  (
    path: string | URL | ArrayBufferLike | Uint8Array | number,
    options?: BlobPropertyBag
  ) => {
    if (typeof path === "string") {
      return actualFile(
        path.endsWith("auth.json") ? import.meta.path : path,
        options
      );
    }
    if (typeof path === "number") {
      return actualFile(path, options);
    }
    if (path instanceof URL) {
      return actualFile(path, options);
    }
    const bytes = new Uint8Array(path.byteLength);
    bytes.set(path instanceof Uint8Array ? path : new Uint8Array(path));
    return actualFile(bytes.buffer, options);
  }
);
const fetched = spyOn(globalThis, "fetch").mockImplementation(
  fakeFetch((url, init) => {
    const href =
      typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    // OpenRouter's public catalog, read before the call: unavailable here, so Flash keeps its fixed hosts.
    if (
      href.startsWith("https://openrouter.ai/api/v1/") &&
      typeof init?.body !== "string"
    ) {
      return Promise.resolve(new Response("", { status: 503 }));
    }
    calls += 1;
    const rawBody =
      typeof init?.body === "string"
        ? init.body
        : init?.body instanceof Uint8Array
          ? new TextDecoder().decode(init.body)
          : "";
    const parsedRaw: unknown = JSON.parse(rawBody);
    const localPhoto = LocalPhotoBodySchema.safeParse(parsedRaw);
    if (localPhoto.success) {
      expect(localPhoto.data.messages[0]?.content[1]?.text).toBe(
        expectedSystem
      );
      return Promise.resolve(
        Response.json({
          choices: [{ message: { content: "A fabricated red triangle." } }],
        })
      );
    }
    const body = OpenRouterBodySchema.parse(parsedRaw);
    for (const forbidden of [
      "tools",
      "tool_choice",
      "functions",
      "function_call",
      "mcp_servers",
    ]) {
      expect(Object.hasOwn(body, forbidden)).toBe(false);
    }
    expect(body.messages[0].content).toBe(expectedSystem);
    expect(JSON.parse(body.messages[1].content[0]?.text ?? "")).toEqual(
      expectedInput
    );
    const [host = ""] = body.provider.only;
    const chunk = {
      choices: [
        { delta: { content: JSON.stringify(answer) }, finish_reason: "stop" },
      ],
      provider: host.split("/")[0],
      usage: { completion_tokens: 5, cost: 0.001, prompt_tokens: 10 },
    };
    return Promise.resolve(
      new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`)
    );
  })
);

afterAll(() => {
  replayCodex.mockRestore();
  spawned.mockRestore();
  files.mockRestore();
  fetched.mockRestore();
  process.env = savedEnv;
  rmSync(root, { force: true, recursive: true });
});

const promptFiles = readPromptFiles();
const registerLocalPhotoTest = (
  stage: string,
  promptFile: string,
  item: (typeof STAGES)[keyof typeof STAGES]["cases"][number]
) => {
  test(`local photo replay: ${item.id}`, async () => {
    expectedSystem = await readStageSystem(stage, promptFile, item);
    const result = await describeAt(
      "http://127.0.0.1:12345",
      new Uint8Array([1, 2]),
      expectedSystem
    );
    expect(result).toBe("A fabricated red triangle.");
    replayed.add(`${stage}/local/${item.id}`);
  });
};
const registerEngineReplayTest = (
  stage: string,
  promptFile: string,
  fixture: (typeof STAGES)[keyof typeof STAGES],
  item: (typeof STAGES)[keyof typeof STAGES]["cases"][number],
  engine: string
) => {
  test(`words-only ${engine} replay: ${stage} / ${item.id}`, async () => {
    const llm = llmFor("fast", Engine.parse(engine));
    expectedSystem = await readStageSystem(stage, promptFile, item);
    expectedInput = item.input ?? {
      case: item.id,
      source: "fabricated",
      text: "Avery agreed to meet Sam on Friday.",
    };
    answer = { accepted: true, case: item.id };
    const before = calls;
    const result = await askOnce({
      dir: join(root, stage, engine, item.id),
      input: expectedInput,
      llm,
      prompt: promptFile.replace(MD_END, ""),
      reads: z.custom<CallReads>(() => true).parse({ memory: 1 }),
      run: "replayed-stage",
      ...(fixture.composition ? { system: expectedSystem } : {}),
    });
    expect(result).toEqual(answer);
    expect(calls - before).toBe(1);
    replayed.add(`${stage}/${engine}/${item.id}`);
  });
};
for (const [stage, fixture] of Object.entries(STAGES)) {
  const prompt = promptFiles.find((file) => file.name === stage);
  if (!prompt) {
    throw new Error(`uncovered stage ${stage}`);
  }
  for (const item of fixture.cases) {
    if (stage === "photo-description") {
      registerLocalPhotoTest(stage, prompt.file, item);
      continue;
    }
    for (const engine of Object.keys(PROVIDERS)) {
      registerEngineReplayTest(stage, prompt.file, fixture, item, engine);
    }
  }
}
const MD_END = /\.md$/;

const missingReplaysOf = (
  stages: typeof STAGES,
  engines: string[],
  seen: Set<string>
) =>
  Object.entries(stages).flatMap(([stage, fixture]) =>
    (stage === "photo-description" ? ["local"] : engines).flatMap((engine) =>
      fixture.cases
        .filter((item) => !seen.has(`${stage}/${engine}/${item.id}`))
        .map((item) => `${stage}/${engine}/${item.id}`)
    )
  );

test("the real replay cross-product is complete; an added prompt or provider without its replay is rejected", () => {
  expect(missingReplaysOf(STAGES, Object.keys(PROVIDERS), replayed)).toEqual(
    []
  );
  const fixture = {
    cases: [{ id: "case" }],
    composition: false,
    frozen: {},
    suite: "script",
  };
  expect(
    missingReplaysOf(
      { a: fixture, newStage: fixture },
      ["claude", "newEngine"],
      new Set(["a/claude/case"])
    )
  ).toEqual([
    "a/newEngine/case",
    "newStage/claude/case",
    "newStage/newEngine/case",
  ]);
});
