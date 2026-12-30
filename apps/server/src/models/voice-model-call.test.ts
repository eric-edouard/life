// The voice server's one model call, with made-up programs in place of Claude Code and Codex.
import { afterEach, beforeEach, expect, test, spyOn } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exec } from "../core/proc";
import { settings, setSettings } from "../core/settings";
import { takeCodexUse, whileCodexIsIdle } from "./providers/codex/codex-use";
import type { VoiceModelCall } from "./voice-model-call";
import {
  claudeForVoice,
  clearVoiceModelCalls,
  runVoiceModelCall,
  stopVoiceModelCalls,
} from "./voice-model-call";

let home: string;
const before = new Set<string>();
const left = () =>
  readdirSync(tmpdir()).filter(
    (n) => n.startsWith("life-voice-call-") && !before.has(n)
  );

beforeEach(() => {
  before.clear();
  for (const n of readdirSync(tmpdir())) {
    before.add(n);
  }
  home = mkdtempSync(join(tmpdir(), "life-voice-model-test-"));
});
afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

const call = (over: Partial<VoiceModelCall> = {}): VoiceModelCall => ({
  engine: "claude",
  maxTokens: 123,
  model: "claude-made-up",
  prompt: "the made-up words",
  schema: { type: "object" },
  system: "the system words",
  timeoutMs: 20_000,
  ...over,
});
const program = (name: string, body: string) => {
  const path = join(home, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};

test("claude gets the words on stdin, no tools, no settings and only the plain environment, in an empty folder that goes", async () => {
  process.env.MADE_UP_SECRET = "never-passed";
  const seen = join(home, "seen");
  mkdirSync(seen);
  const claude = program(
    "claude",
    `printf '%s\\n' "$@" > ${seen}/args; cat > ${seen}/stdin; env > ${seen}/env; ls -A > ${seen}/files; pwd > ${seen}/cwd; printf answer; printf words >&2; exit 3`
  );
  const output = await runVoiceModelCall(call(), { claude }).finally(() => {
    delete process.env.MADE_UP_SECRET;
  });
  expect(output).toEqual({
    status: 3,
    stderr: "words",
    stdout: "answer",
    timedOut: false,
  });
  const read = (name: string) => readFileSync(join(seen, name), "utf8");
  expect(read("args").split("\n").slice(0, -1)).toEqual([
    "-p",
    "--model",
    "claude-made-up",
    "--system-prompt",
    "the system words",
    "--tools",
    "",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--no-session-persistence",
    "--output-format",
    "json",
    "--json-schema",
    '{"type":"object"}',
  ]);
  expect(read("stdin")).toBe("the made-up words");
  expect(read("env")).toContain("CLAUDE_CODE_MAX_OUTPUT_TOKENS=123");
  expect(read("env")).not.toContain("never-passed");
  expect(read("files")).toBe("");
  expect(existsSync(read("cwd").trim())).toBe(false);
  expect(left()).toEqual([]);
});

test("time running out ends the program and what it started, and leaves no folder", async () => {
  const pid = join(home, "pid");
  const claude = program("claude", `sleep 60 & echo $! > ${pid}; wait`);
  const output = await runVoiceModelCall(call({ timeoutMs: 500 }), { claude });
  expect(output).toMatchObject({ timedOut: true });
  const child = Number(readFileSync(pid, "utf8"));
  // A killed process stays listed until the system reaps it; this one would sleep for a minute.
  const isListed = async () =>
    (await exec(["ps", "-o", "pid=", "-p", String(child)])).code === 0;
  for (let i = 0; i < 40 && (await isListed()); i += 1) {
    await Bun.sleep(50);
  }
  expect(await isListed()).toBe(false);
  expect(left()).toEqual([]);
});

test("a stopping server ends the calls it started, and what they started", async () => {
  const pid = join(home, "pid");
  const claude = program("claude", `sleep 30 & echo $! > ${pid}; wait`);
  const answer = runVoiceModelCall(call(), { claude });
  while (!(existsSync(pid) && readFileSync(pid, "utf8").trim())) {
    await Bun.sleep(10);
  }
  stopVoiceModelCalls();
  expect(await answer).toMatchObject({ timedOut: false });
  const child = readFileSync(pid, "utf8").trim();
  expect((await exec(["ps", "-o", "stat=", "-p", child])).stdout).not.toMatch(
    /^[^Z]/
  );
  expect(left()).toEqual([]);
});

test("a missing program or sign-in, or a Codex update, can be tried later; an unsafe sign-in folder can't", async () => {
  expect(claudeForVoice([join(home, "nowhere")])).toBeNull();
  const later = { canRetryLater: true };
  expect(await runVoiceModelCall(call(), { claude: null })).toMatchObject(
    later
  );
  const codex = call({ engine: "codex" });
  const codexHome = join(home, "codex");
  const root = join(home, "component");
  const resolve = () =>
    Promise.resolve({
      kind: "missing_cli" as const,
      message: "Install Codex in Life settings.",
      ok: false as const,
      rejections: [],
    });
  const run = () => runVoiceModelCall(codex, { codexHome, resolve, root });
  // Not signed in.
  expect(await run()).toMatchObject(later);
  mkdirSync(codexHome);
  writeFileSync(join(codexHome, "auth.json"), "{}");
  // Not installed.
  expect(await run()).toMatchObject({
    ...later,
    unrun: "Install Codex in Life settings.",
  });
  // The use is let go: an update may go in.
  await whileCodexIsIdle(root, () => undefined);
  (await takeCodexUse(root))();
  writeFileSync(join(codexHome, "AGENTS.md"), "made-up instructions");
  expect(await run()).toMatchObject({ canRetryLater: false });
  expect(left()).toEqual([]);
});

test("Codex runs voice's arguments on voice's login once its isolation check passed, and gives its answer file", async () => {
  const codexHome = join(home, "codex");
  mkdirSync(codexHome);
  writeFileSync(join(codexHome, "auth.json"), "{}");
  const seen = join(home, "seen");
  // `debug models --bundled` reads the offline catalog; the call itself writes its `-o` file.
  const catalog = JSON.stringify({
    models: [{ base_instructions: "none", slug: "gpt-made-up" }],
  });
  const stagedPath = program(
    "codex-bin",
    `if [ "$1" = debug ]; then printf '%s' '${catalog}'; exit 0; fi
printf '%s\\n' "$@" > ${seen}; echo "$CODEX_HOME" >> ${seen}
while [ $# -gt 0 ]; do [ "$1" = -o ] && printf final > "$2"; shift; done; printf events`
  );
  const binary = {
    identity: {
      ctimeMs: 1,
      dev: 1,
      ino: 1,
      mtimeMs: 1,
      path: stagedPath,
      sha256: "",
      size: 1,
    },
    sourcePath: stagedPath,
    stagedPath,
  };
  const verified: unknown[] = [];
  let ok = true;
  const run = () =>
    runVoiceModelCall(
      call({ effort: "medium", engine: "codex", model: "gpt-made-up" }),
      {
        codexHome,
        resolve: () =>
          Promise.resolve({ binary, ok: true as const, rejections: [] }),
        root: join(home, "component"),
        verify: (_, ctx) => {
          verified.push(ctx);
          return Promise.resolve({
            callerMode: "voice" as const,
            detail: "a tool showed",
            executedTools: [],
            exitCode: 0,
            exposedTools: [],
            finalText: "",
            leakedSentinels: [],
            model: "gpt-made-up",
            ok,
            persistedSessions: [],
          });
        },
      }
    );
  expect(await run()).toMatchObject({
    final: "final",
    status: 0,
    stdout: "events",
  });
  expect(verified).toEqual([
    { callerMode: "voice", effort: "medium", model: "gpt-made-up" },
  ]);
  const args = readFileSync(seen, "utf8");
  expect(args).toContain("--ignore-user-config\n");
  expect(args).toContain(codexHome);
  expect(args).not.toContain("the made-up words");

  ok = false;
  rmSync(seen);
  expect(await run()).toMatchObject({ canRetryLater: false });
  expect(existsSync(seen)).toBe(false);
  expect(left()).toEqual([]);
});

test("a starting server clears the folders a stopped one left, and nothing else", async () => {
  mkdirSync(join(home, "life-voice-call-old"));
  writeFileSync(join(home, "life-voice-call-old", "answer.txt"), "words");
  writeFileSync(join(home, "kept"), "");
  await clearVoiceModelCalls(home);
  expect(readdirSync(home)).toEqual(["kept"]);
});

test("LIFE_LLM_MOCK_URL routes voice model calls through loopback Bun.serve for all engines", async () => {
  const prevNow = process.env.LIFE_NOW;
  const prevMock = process.env.LIFE_LLM_MOCK_URL;
  const paths: string[] = [];
  const requests: unknown[] = [];
  const server = Bun.serve({
    fetch: async (req) => {
      paths.push(new URL(req.url).pathname);
      requests.push(await req.json());
      return Response.json({
        choices: [{ message: { content: '{"speaker":"SpeakerOne"}' } }],
        usage: { completion_tokens: 17, prompt_tokens: 42 },
      });
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  try {
    process.env.LIFE_NOW = "2026-12-25T12:00:00Z";
    process.env.LIFE_LLM_MOCK_URL = `http://127.0.0.1:${server.port}`;

    expect(
      await runVoiceModelCall(call({ engine: "claude" }), { claude: null })
    ).toEqual({
      status: 0,
      stderr: "",
      stdout: JSON.stringify({
        is_error: false,
        result: '{"speaker":"SpeakerOne"}',
        usage: { input_tokens: 42, output_tokens: 17 },
      }),
      timedOut: false,
    });

    expect(await runVoiceModelCall(call({ engine: "codex" }))).toEqual({
      final: '{"speaker":"SpeakerOne"}',
      status: 0,
      stderr: "",
      stdout: JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 42, output_tokens: 17 },
      }),
      timedOut: false,
    });

    expect(await runVoiceModelCall(call({ engine: "openrouter" }))).toEqual({
      status: 0,
      stderr: "",
      stdout: JSON.stringify({
        inputTokens: 42,
        outputTokens: 17,
        text: '{"speaker":"SpeakerOne"}',
      }),
      timedOut: false,
    });

    for (const request of requests) {
      expect(request).toMatchObject({
        messages: [
          { content: call().system, role: "system" },
          { content: call().prompt, role: "user" },
        ],
      });
    }
    expect(paths).toEqual([
      "/v1/chat/completions",
      "/v1/chat/completions",
      "/v1/chat/completions",
    ]);
  } finally {
    if (prevNow === undefined) {
      delete process.env.LIFE_NOW;
    } else {
      process.env.LIFE_NOW = prevNow;
    }
    if (prevMock === undefined) {
      delete process.env.LIFE_LLM_MOCK_URL;
    } else {
      process.env.LIFE_LLM_MOCK_URL = prevMock;
    }
    await server.stop(true);
  }
});

test("OpenRouter pauses voice without losing the request, then answers", async () => {
  const old = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "synthetic";
  const ask = spyOn(await import("./providers/api-routes"), "askRoutes")
    .mockRejectedValueOnce(
      Object.assign(new Error("paused"), { name: "model_paused" })
    )
    .mockResolvedValue({ text: "{}" });
  const request = call({ engine: "openrouter" });
  try {
    expect(await runVoiceModelCall(request)).toMatchObject({
      canRetryLater: true,
    });
    expect(await runVoiceModelCall(request)).toMatchObject({ status: 0 });
  } finally {
    ask.mockRestore();
    if (old === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = old;
  }
});

test("deferred AI refuses a direct voice call before opening Claude", async () => {
  const prior = settings().aiDeferred;
  try {
    setSettings({ aiDeferred: true });
    const marker = join(home, "seen");
    const claude = program("claude", `touch "${marker}"`);
    expect(await runVoiceModelCall(call(), { claude })).toEqual({
      canRetryLater: false,
      unrun: "Choose an AI account in Life first.",
    });
    expect(existsSync(marker)).toBe(false);
  } finally {
    setSettings({ aiDeferred: prior ?? null });
  }
});
