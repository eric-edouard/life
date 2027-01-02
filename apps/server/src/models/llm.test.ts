import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import { MODEL_ENV } from "../core/cli-env";
import { repoFiles } from "../core/git";
import { LOG_DIR, logEvents, logFileOf } from "../core/log";
import { FLASH_MODEL } from "../core/model-selection";
import { LIFE_CODE_DIR, OWNER_DATA_DIR } from "../core/paths";
import { MACHINE_DIR } from "../core/platform";
import { readBackfillEngine, settings, setSettings } from "../core/settings";
import type { CallReads } from "./contract/model-call";
import { extractJson, TIERS } from "./contract/model-call";
import {
  askOnce,
  callCharsOf,
  engineKeys,
  hasQuota,
  isModelProviderReachable,
  llmFor,
  llmOverride,
  llmSpec,
  mainSessionLlm,
  quota,
  readEngine,
  readEngineCheck,
  readPortraitEngine,
} from "./llm";
import { piRouteOf } from "./providers/api-engines";
import { routesOf } from "./providers/api-routes";
import { claudeProgram, claudeTokens } from "./providers/claude";
import {
  askCodexWith,
  codex as codexProvider,
  quotaOf,
} from "./providers/codex/codex";
import { codexTokens } from "./providers/codex/codex-verify";
import * as catalog from "./providers/openrouter-catalog";

/** What a call here was shown: one of Life's own lines. */
const reads = (counts: Record<string, number>) =>
  z.custom<CallReads>(() => true).parse(counts);
const ONE_READ = reads({ memory: 1 });
const NO_READS = reads({ memory: 0 });
const fakeFetch = (
  fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
): typeof fetch => Object.assign(fn, { preconnect: fetch.preconnect });
interface FakeSpawnResult {
  exited: Promise<number>;
  signalCode?: string | null;
  stderr: Response["body"];
  stdout: Response["body"];
}
const fakeSpawn = (
  onSpawn: (
    argv: string[],
    options: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      timeout?: number;
    }
  ) => FakeSpawnResult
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
        timeout: opts?.timeout,
      })
    );
  }
  return impl;
};
/** A failed call's kind, as its log line keeps it. */
const failureNameOf = (error: unknown): unknown =>
  error instanceof Error ? error.name : error;

test("the engine is the one chosen; a Life set up before the choice keeps claude", () => {
  expect(readEngine({ engine: "openrouter" })).toBe("openrouter");
  expect(readEngine({})).toBe("claude");
});

test("a missing saved engine stops before a host is contacted", async () => {
  const unknown = "missing-plugin";
  const prior = settings().engine;
  const saved = {
    ...settings(),
    engine: unknown,
    portraitEngine: unknown,
    backfillEngine: unknown,
  };
  const offline = spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("offline")
  );
  try {
    setSettings({ engine: unknown });
    expect(await isModelProviderReachable()).toBe(false);
    for (const id of [
      readEngine(saved),
      readPortraitEngine(saved),
      readBackfillEngine(saved),
    ]) {
      expect(() => llmFor("main", id)).toThrow("unknown engine");
    }
    expect(await readEngineCheck(unknown)).toMatchObject({
      isUnavailable: true,
      online: false,
    });
    expect(offline).not.toHaveBeenCalled();
  } finally {
    setSettings({ engine: prior ?? null });
    offline.mockRestore();
  }
});

test("a model reply: bare or fenced JSON, and a self-correction's last object wins", () => {
  expect(extractJson('{"a": 1}')).toEqual({ a: 1 });
  expect(extractJson('Here:\n```json\n{"a": 1}\n```')).toEqual({ a: 1 });
  expect(
    extractJson(
      '```json\n{"a": 1}\n```\n\nCorrection: `a` is wrong.\n\n```json\n{"a": 2}\n```'
    )
  ).toEqual({ a: 2 });
  // Regression case cli-reply-not-json: a CLI's unparseable reply logged SyntaxError where a router's logged not_json.
  for (const text of ["no json", "{not json}"]) {
    expect(() => extractJson(text)).toThrow(
      expect.objectContaining({ name: "not_json" })
    );
  }
});

test("LIFE_LLM: engine/model[/effort] on a copy of the data, refused on his own", () => {
  const copy = mkdtempSync(join(tmpdir(), "life-copy-"));
  expect(llmOverride(undefined, copy)).toBeUndefined();
  expect(llmOverride("claude/opus/medium", copy)).toEqual({
    effort: "medium",
    engine: "claude",
    model: "opus",
  });
  expect(llmOverride("openrouter/example/model@first/high", copy)).toEqual({
    effort: "high",
    engine: "openrouter",
    model: "example/model@first",
  });
  expect(llmOverride("openrouter/x/y", copy)).toEqual({
    effort: undefined,
    engine: "openrouter",
    model: "x/y",
  });
  expect(() => llmOverride("opus", copy)).toThrow();
  expect(() => llmOverride("gemini/x", copy)).toThrow();
  expect(() =>
    llmOverride("codex/gpt-6.1-sol", join(homedir(), "Life"))
  ).toThrow("never his own");
});

test("an API engine: only his hosts, one at a time in his order, streamed; a host cut mid-reply, a garbled reply, a 429 or a 5xx gives way to the next, every host's tokens logged; another host, an unnamed one, a cut reply or an error is refused; a router that fails for good never crosses accounts", async () => {
  const asked: { body: Record<string, unknown>; url: string }[] = [];
  let reply: {
    finish?: string;
    provider?: string;
    status: number;
    /** The hosts whose stream ends before it finishes. */
    cut?: string[];
    /** The hosts that put a stray word in their reply. */
    garbled?: string[];
    /** The hosts that finish without a word (23 Dec 2026: deepinfra). */
    silent?: string[];
    /** The connection stays open after [DONE]. */
    open?: boolean;
    /** A host's own status, over `status`. */
    statusOf?: Record<string, number>;
  } = { finish: "stop", status: 200 };
  // Sent in small pieces with CRLF line ends, so an event is split across pieces.
  const sse = (chunks: unknown[]) => {
    const text = `: keepalive\r\n${chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join("")}data: [DONE]\r\n\r\n`;
    const bytes = new TextEncoder().encode(text);
    return new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 7) {
          c.enqueue(bytes.slice(i, i + 7));
        }
        if (reply.open !== true) {
          c.close();
        }
      },
    });
  };
  const usage = (output: number) => ({
    completion_tokens: output,
    cost: 0.25,
    prompt_tokens: 30,
    prompt_tokens_details: { cached_tokens: 20 },
  });
  const ApiBodySchema = z
    .object({
      provider: z.object({ only: z.array(z.string()) }).loose(),
    })
    .loose();
  const fetched = spyOn(globalThis, "fetch").mockImplementation(
    fakeFetch((input, init) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      expect(init?.redirect).toBe("manual");
      const rawBody = typeof init?.body === "string" ? init.body : "";
      const body = ApiBodySchema.parse(JSON.parse(rawBody));
      for (const forbidden of [
        "tools",
        "tool_choice",
        "functions",
        "function_call",
        "mcp_servers",
      ]) {
        expect(Object.hasOwn(body, forbidden)).toBe(false);
      }
      asked.push({ body, url });
      const host = body.provider.only[0] ?? "";
      const isSilent = reply.silent?.includes(host) === true;
      const lastWords =
        reply.garbled?.includes(host) === true ? " 继续}" : " true}";
      // Each host serves its own reply, unless the test names another.
      const served = reply.provider ?? host.split("/")[0];
      const opened = {
        choices: [{ delta: { content: "", role: "assistant" } }],
        provider: served,
      };
      const chunks =
        reply.cut?.includes(host) === true
          ? [opened, { provider: served, usage: usage(3) }]
          : [
              opened,
              {
                choices: [{ delta: { content: isSilent ? "" : '{"ok":' } }],
                provider: served,
              },
              {
                choices: [
                  {
                    delta: {
                      content: isSilent ? "" : lastWords,
                    },
                    finish_reason: reply.finish,
                  },
                ],
                provider: served,
              },
              { choices: [], provider: served, usage: usage(7) },
            ];
      const status = reply.statusOf?.[host] ?? reply.status;
      return Promise.resolve(
        new Response(status === 200 ? sse(chunks) : "slow down", { status })
      );
    })
  );
  const routes = spyOn(catalog, "readOpenRouterRoute").mockImplementation(
    (_model, _speed, o) => {
      const hosts = [o?.pin ?? "deepinfra/fp8"];
      return Promise.resolve({
        hosts,
        isCurrent: () => true,
        provider: catalog.providerOfHosts(hosts),
        until: Infinity,
      });
    }
  );
  const old = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "test-key";
  setSystemTime(new Date("2026-12-16T12:00:00Z"));
  const ask = () =>
    askOnce({
      dir: mkdtempSync(join(tmpdir(), "life-chat-")),
      input: { a: 1 },
      llm: {
        effort: "high",
        engine: "openrouter",
        model: "x/y@first,second",
      },
      prompt: "eval-judge.v4",
      reads: ONE_READ,
      run: "r",
    });
  const lastLine = () =>
    readFileSync(
      join(LOG_DIR, `${new Date().toISOString().slice(0, 10)}.jsonl`),
      "utf8"
    )
      .trim()
      .split("\n")
      .at(-1);
  try {
    expect(await ask()).toEqual({ ok: true });
    expect(asked[0]?.url).toContain("openrouter.ai");
    expect(asked[0]?.body.model).toBe("x/y");
    expect(asked[0]?.body.reasoning_effort).toBe("high");
    expect(asked[0]?.body.stream).toBe(true);
    expect(asked[0]?.body.provider).toEqual({
      allow_fallbacks: false,
      data_collection: "deny",
      only: ["first"],
      order: ["first"],
      zdr: true,
    });
    expect(asked).toHaveLength(1);
    expect(lastLine()).toContain(
      '"tokens":{"cached":20,"input":30,"output":7}'
    );
    // What it read and what it cost are on its line.
    expect(lastLine()).toContain('"reads":{"memory":1}');
    expect(lastLine()).toContain(
      '"spentByRouter":{"openrouter":{"costUsd":0.25,"isPriced":true,'
    );
    // Done is done, even when the connection stays open.
    reply = { ...reply, open: true };
    expect(await ask()).toEqual({ ok: true });
    reply = { ...reply, open: false };
    const hostsAsked = () => {
      const list = asked.map(
        (a) =>
          z.object({ only: z.array(z.string()) }).parse(a.body.provider).only[0]
      );
      asked.length = 0;
      return list;
    };
    hostsAsked();
    // The first host opens its reply, then its stream ends: the next host is asked, and both cost.
    reply = { ...reply, cut: ["first"] };
    expect(await ask()).toEqual({ ok: true });
    expect(hostsAsked()).toEqual(["first", "second"]);
    // A retry is a line naming the host that failed, never what it said.
    expect(
      logEvents(logFileOf(new Date().toISOString()), "model.retry").at(-1)
    ).toMatchObject({ failed: "first", router: "openrouter" });
    expect(lastLine()).toContain(
      '"tokens":{"cached":40,"input":60,"output":10}'
    );
    expect(lastLine()).toContain(
      '"spentByRouter":{"openrouter":{"costUsd":0.5,"isPriced":true,'
    );
    reply = { ...reply, cut: ["first", "second"] };
    await expect(ask()).rejects.toThrow(
      "first: openrouter: stopped (cut before it finished); second: openrouter: stopped (cut before it finished)"
    );
    expect(lastLine()).toContain('"errorType":"stopped"');
    hostsAsked();
    // A finished reply that is not JSON goes to the next host too.
    reply = { ...reply, cut: [], garbled: ["first"] };
    expect(await ask()).toEqual({ ok: true });
    expect(hostsAsked()).toEqual(["first", "second"]);
    expect(lastLine()).toContain(
      '"tokens":{"cached":40,"input":60,"output":14}'
    );
    reply = { ...reply, garbled: ["first", "second"] };
    await expect(ask()).rejects.toThrow("second: openrouter: not JSON");
    expect(lastLine()).toContain('"errorType":"not_json"');
    hostsAsked();
    // Regression case silent-host-gives-way: a finished reply without a word ended the call.
    reply = { ...reply, garbled: [], silent: ["first"] };
    expect(await ask()).toEqual({ ok: true });
    expect(hostsAsked()).toEqual(["first", "second"]);
    reply = { ...reply, silent: ["first", "second"] };
    await expect(ask()).rejects.toThrow("second: openrouter: stopped (stop)");
    hostsAsked();
    reply = { ...reply, provider: "Unexpected", silent: [] };
    await expect(ask()).rejects.toThrow("served by an unexpected host");
    // Refused, yet spent: its tokens are in the log, its words never (a model's error keeps its type).
    // Regression case run-error-names-its-kind: a failed run logged only "Error", so no one could tell a missing key from a refusal.
    expect(lastLine()).toContain('"error":"wrong_host"');
    expect(lastLine()).not.toContain("served by");
    expect(lastLine()).toContain('"input":30');
    // What another host would answer the same way is final.
    expect(hostsAsked()).toEqual(["first"]);
    reply = { ...reply, finish: "length", provider: undefined };
    await expect(ask()).rejects.toThrow("stopped (length)");
    expect(hostsAsked()).toEqual(["first"]);
    reply = { ...reply, status: 401 };
    await expect(ask()).rejects.toThrow("openrouter 401");
    expect(lastLine()).toContain('"errorType":"http_401"');
    expect(hostsAsked()).toEqual(["first"]);
    reply = { ...reply, status: 429 };
    await expect(ask()).rejects.toThrow("second: openrouter 429");
    expect(hostsAsked()).toEqual(["first", "second"]);
    routes.mockRestore();
    // Check real host approval for benchmark routes.
    process.env.OPENROUTER_API_KEY = "test-key";
    const routed = (model = `${FLASH_MODEL}@deepinfra/fp8,morph/fp8=medium`) =>
      askOnce({
        dir: mkdtempSync(join(tmpdir(), "life-chat-")),
        input: {},
        llm: {
          engine: "openrouter",
          model,
        },
        prompt: "eval-judge.v4",
        reads: ONE_READ,
        run: "r",
      });
    hostsAsked();
    reply = { finish: "stop", status: 200 };
    expect(await routed()).toEqual({ ok: true });
    expect(asked[0]?.url).toContain("openrouter.ai");
    expect(asked[0]?.body.model).toBe(FLASH_MODEL);
    expect(asked[0]?.body.reasoning_effort).toBe("medium");
    expect(hostsAsked()).toEqual(["deepinfra/fp8"]);
    await expect(routed("a/b@anthropic")).rejects.toThrow("couldn't check");
    await expect(
      routed(`${FLASH_MODEL}@deepinfra/fp8 other:x/y@first=high`)
    ).rejects.toThrow("no router like other");
    expect(hostsAsked()).toEqual([]);
    // A credit failure, absent key or unapproved host must never switch accounts.
    reply = { ...reply, statusOf: { "deepinfra/fp8": 402 } };
    await expect(routed()).rejects.toThrow("402");
    expect(hostsAsked()).toEqual(["deepinfra/fp8"]);
    delete process.env.OPENROUTER_API_KEY;
    reply = { ...reply, statusOf: {} };
    await expect(routed()).rejects.toThrow("OPENROUTER_API_KEY");
    expect(hostsAsked()).toEqual([]);
    process.env.OPENROUTER_API_KEY = "test-key";
    reply = { ...reply, provider: "Unexpected" };
    await expect(routed()).rejects.toThrow("served by an unexpected host");
    expect(hostsAsked()).toEqual(["deepinfra/fp8"]);
    reply = { finish: "stop", provider: "", status: 200 };
    await expect(routed()).rejects.toThrow("served by an unnamed host");
    delete process.env.OPENROUTER_API_KEY;
    // No key on the only router: named so, never a bare "Error".
    await expect(
      askOnce({
        dir: mkdtempSync(join(tmpdir(), "life-chat-")),
        input: {},
        llm: { engine: "openrouter", model: `${FLASH_MODEL}@deepinfra/fp8` },
        prompt: "eval-judge.v4",
        reads: ONE_READ,
        run: "r",
      })
    ).rejects.toThrow("openrouter needs OPENROUTER_API_KEY");
    expect(lastLine()).toContain('"errorType":"no_key"');
    await expect(
      askOnce({
        dir: mkdtempSync(join(tmpdir(), "life-chat-")),
        input: {},
        llm: { engine: "openrouter", model: "x/y@" },
        prompt: "eval-judge.v4",
        reads: ONE_READ,
        run: "r",
      })
    ).rejects.toThrow("author/model@host[,host]");
    // A call that names nothing it reads is refused before any host is asked.
    hostsAsked();
    await expect(
      askOnce({
        dir: mkdtempSync(join(tmpdir(), "life-chat-")),
        input: {},
        llm: { engine: "openrouter", model: "x/y@first" },
        prompt: "eval-judge.v4",
        reads: NO_READS,
        run: "r",
      })
    ).rejects.toThrow("names what it reads");
    expect(hostsAsked()).toEqual([]);
  } finally {
    routes.mockRestore();
    fetched.mockRestore();
    if (old === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = old;
  }
});

test.each([
  [1, null],
  [143, "SIGTERM"],
])(
  "a CLI that fails (exit %d, signal %s) before its timeout logs cli_error, never its words",
  async (exit, signal) => {
    const spawned = spyOn(Bun, "spawn").mockImplementation(
      fakeSpawn(() => ({
        // A failing run here is one whose time ran out.
        exited: exit ? Bun.sleep(150).then(() => exit) : Promise.resolve(0),
        signalCode: signal,
        stderr: new Response("the words of the call").body,
        stdout: new Response("").body,
      }))
    );
    try {
      await expect(
        askOnce({
          dir: mkdtempSync(join(tmpdir(), "life-cli-")),
          input: {},
          llm: { engine: "claude", model: "m" },
          prompt: "eval-judge.v4",
          reads: ONE_READ,
          run: "r",
        })
      ).rejects.toThrow(`claude exited ${signal ?? exit}`);
    } finally {
      spawned.mockRestore();
    }
    const line = logEvents(logFileOf(new Date().toISOString()), "model.run").at(
      -1
    );
    expect(line).toMatchObject({ error: "cli_error", errorType: "cli_error" });
    expect(JSON.stringify(line)).not.toContain("the words of the call");
  }
);

/** What one model CLI was started with. */
interface Run {
  argv: string[];
  cwd: string;
  /** Its folder had nothing in it. */
  empty: boolean;
  env: Record<string, string>;
  timeout?: number;
}

const fakeCatalog = (
  ms = 0
): {
  exited: Promise<number>;
  stderr: Response["body"];
  stdout: Response["body"];
} => ({
  exited: Bun.sleep(ms).then(() => 0),
  stderr: new Response("").body,
  stdout: new Response('{"models":[{"slug":"m","base_instructions":""}]}').body,
});

const fixtureReply = {
  is_error: false,
  result: '{"ok": true}',
  total_cost_usd: 1.5,
  type: "result",
};
const writeFixtureReply = (argv: string[]): void => {
  const reply = argv.at(argv.indexOf("-o") + 1);
  if (argv.includes("-o") && reply !== undefined) {
    writeFileSync(reply, fixtureReply.result);
  }
};

/** One claude call then one codex call, each CLI faked where it is spawned, with secrets in the environment. */
async function spawnBoth(
  opts: { ephemeral?: boolean; timeoutMs?: number } = {},
  exit = 0,
  catalogMs = 0,
  expected?: unknown[]
) {
  const fakeCodex = spyOn(codexProvider, "ask").mockImplementation((call) =>
    askCodexWith(call, { binary: "fixture-codex" })
  );
  const runs: Run[] = [];
  const dirs: string[] = [];
  const replies: unknown[] = [];
  const spawned = spyOn(Bun, "spawn").mockImplementation(
    fakeSpawn((argv, o) => {
      if (argv.includes("--bundled")) {
        return fakeCatalog(catalogMs);
      }
      const cwd = o.cwd ?? "";
      expect(o.env).toBeDefined();
      const env = Object.fromEntries(
        Object.entries(o.env ?? {}).flatMap(([k, v]) =>
          v === undefined ? [] : [[k, v] as const]
        )
      );
      runs.push({
        argv,
        cwd,
        empty: readdirSync(cwd).length === 0,
        env,
        timeout: o.timeout,
      });
      writeFixtureReply(argv);
      return {
        // A failing run here is one whose time ran out.
        exited: exit
          ? Bun.sleep((o.timeout ?? opts.timeoutMs ?? 100) + 20).then(
              () => exit
            )
          : Promise.resolve(0),
        signalCode: null,
        stderr: new Response("").body,
        stdout: Response.json(fixtureReply).body,
      };
    })
  );
  mkdirSync(join(MACHINE_DIR, "codex"), { recursive: true });
  // Codex's own login, wherever its home is.
  const { file } = Bun;
  const files = spyOn(Bun, "file").mockImplementation(
    (
      p: string | URL | ArrayBufferLike | Uint8Array | number,
      options?: BlobPropertyBag
    ) => {
      if (typeof p === "string") {
        return file(p.endsWith("auth.json") ? import.meta.path : p, options);
      }
      if (typeof p === "number") {
        return file(p, options);
      }
      if (p instanceof URL) {
        return file(p, options);
      }
      const bytes = new Uint8Array(p.byteLength);
      bytes.set(p instanceof Uint8Array ? p : new Uint8Array(p));
      return file(bytes.buffer, options);
    }
  );
  const env = { ...process.env };
  for (const k of ["OPENROUTER_API_KEY", "VOICE_TOKEN"]) {
    process.env[k] = "secret";
  }
  try {
    for (const engine of ["claude", "codex"] as const) {
      const dir = mkdtempSync(join(tmpdir(), "life-flags-"));
      dirs.push(dir);
      const reply = await askOnce({
        dir,
        input: { a: 1 },
        llm: { engine, model: "m" },
        prompt: "eval-judge.v4",
        reads: ONE_READ,
        run: "r",
        ...opts,
      }).catch(failureNameOf);
      replies.push(reply);
    }
  } finally {
    fakeCodex.mockRestore();
    spawned.mockRestore();
    files.mockRestore();
    process.env = env;
  }
  const each = exit ? "timed_out" : { ok: true };
  expect(replies).toEqual(expected ?? [each, each]);
  return { dirs, runs };
}

const after = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1];
const inside = (dir: string, root: string) => `${dir}/`.startsWith(`${root}/`);

const DISABLED_CODEX_TOOLS = [
  "shell_tool",
  "unified_exec",
  "code_mode_host",
  "view_image",
  "sleep_tool",
  "multi_agent_v2",
];

afterEach(() => {
  setSystemTime();
});

test("a model call has no tools, no MCP, no settings, no secrets, and runs in an empty folder outside the repo and his data", async () => {
  setSystemTime(new Date("2026-12-16T12:00:00Z"));
  const { dirs, runs } = await spawnBoth();
  expect(runs).toHaveLength(2);
  const [claude, codex] = runs;
  if (claude === undefined || codex === undefined) {
    throw new Error("expected claude and codex runs");
  }
  // An ordinary call keeps what it was shown and what came back.
  expect(dirs.map((d) => readdirSync(d).toSorted())).toEqual([
    ["claude.jsonl", "input.json"],
    ["codex.txt", "input.json"],
  ]);
  // A subscription call is not billed: claude's list-price equivalent is worked out when read (memory/runs/spends.ts).
  const [claudeLine] = readFileSync(
    join(LOG_DIR, `${new Date().toISOString().slice(0, 10)}.jsonl`),
    "utf8"
  )
    .trim()
    .split("\n")
    .slice(-2);
  expect(claudeLine).toContain('"engine":"claude"');
  expect(claudeLine).not.toContain("costUsd");
  expect(claude.argv[0]).toBe(claudeProgram());
  expect(after(claude.argv, "--tools")).toBe("");
  expect(claude.argv).toContain("--strict-mcp-config");
  expect(after(claude.argv, "--setting-sources")).toBe("");
  expect(after(codex.argv, "-s")).toBe("read-only");
  expect(after(codex.argv, "-C")).toBe(codex.cwd);
  for (const tool of DISABLED_CODEX_TOOLS) {
    expect(codex.argv[codex.argv.indexOf(tool) - 1]).toBe("--disable");
  }
  expect(codex.argv.join(" ")).not.toContain("mcp_servers");
  for (const flag of [
    "--ignore-user-config",
    "--ignore-rules",
    "project_doc_max_bytes=0",
    'web_search="disabled"',
  ]) {
    expect(codex.argv).toContain(flag);
  }
  // The allowed names carry no secret, whatever the system adds to them.
  const allowed = MODEL_ENV;
  expect(allowed.filter((k) => SECRETISH.test(k))).toEqual([]);
  const {
    CLAUDE_CODE_AUTO_CONNECT_IDE,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,
    ENABLE_CLAUDEAI_MCP_SERVERS,
    ...claudeEnv
  } = claude.env;
  expect(CLAUDE_CODE_AUTO_CONNECT_IDE).toBe("0");
  expect(CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe("1");
  expect(ENABLE_CLAUDEAI_MCP_SERVERS).toBe("false");
  for (const key of Object.keys(claudeEnv)) {
    expect(allowed).toContain(key);
  }
  const codexAllowed = [...allowed, "CODEX_HOME"];
  for (const key of Object.keys(codex.env)) {
    expect(codexAllowed).toContain(key);
  }
  // Its own home, so ~/.codex/AGENTS.md never reaches the model.
  expect(codex.env.CODEX_HOME).toBe(join(MACHINE_DIR, "codex"));
  for (const r of [claude, codex]) {
    expect(r.empty).toBe(true);
    for (const root of [
      LIFE_CODE_DIR,
      OWNER_DATA_DIR,
      join(homedir(), "Life"),
    ]) {
      expect(inside(r.cwd, root)).toBe(false);
    }
  }
});

/** The folders a run's CLIs were given to write in. */
const foldersOf = (runs: Run[]) =>
  runs.flatMap(({ argv, cwd }) =>
    argv.includes("-o") ? [cwd, dirname(after(argv, "-o") ?? "")] : [cwd]
  );

test("an ephemeral call to a model CLI keeps nothing on disk, answered or failed, and is still logged", async () => {
  const { dirs, runs } = await spawnBoth({ ephemeral: true });
  expect(runs).toHaveLength(2);
  expect(dirs.flatMap((d) => readdirSync(d))).toEqual([]);
  // Codex answers through a file: in a folder of the call's own, gone with it.
  expect(foldersOf(runs)).toHaveLength(3);
  expect(foldersOf(runs).filter((d) => existsSync(d))).toEqual([]);
  expect(
    logEvents(logFileOf(new Date().toISOString()), "model.run")
      .slice(-2)
      .map((l) => [l.engine, l.ok])
  ).toEqual([
    ["claude", true],
    ["codex", true],
  ]);
  // 143: how a CLI ends when its time is up.
  const cut = await spawnBoth({ ephemeral: true, timeoutMs: 500 }, 143);
  expect(cut.runs).toHaveLength(2);
  expect(cut.dirs.flatMap((d) => readdirSync(d))).toEqual([]);
  expect(foldersOf(cut.runs).filter((d) => existsSync(d))).toEqual([]);
  // Any other call asks once more when its time runs out.
  expect((await spawnBoth({ timeoutMs: 500 }, 143)).runs).toHaveLength(4);
});

test("an ephemeral call to an API engine keeps nothing on disk, and is asked once when its time runs out", async () => {
  const routes = spyOn(catalog, "readOpenRouterRoute").mockImplementation(
    (_model, _speed, o) => {
      const hosts = [o?.pin ?? "deepinfra/fp8"];
      return Promise.resolve({
        hosts,
        isCurrent: () => true,
        provider: catalog.providerOfHosts(hosts),
        until: Infinity,
      });
    }
  );
  const dir = mkdtempSync(join(tmpdir(), "life-ephemeral-"));
  const old = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "made-up";
  const reply = {
    choices: [{ delta: { content: '{"ok":true}' }, finish_reason: "stop" }],
    provider: "deepinfra",
    usage: { completion_tokens: 1, cost: 0.1, prompt_tokens: 1 },
  };
  const fetched = spyOn(globalThis, "fetch").mockImplementation(
    fakeFetch(() =>
      Promise.resolve(
        new Response(`data: ${JSON.stringify(reply)}\n\ndata: [DONE]\n\n`)
      )
    )
  );
  const ask = (opts: { ephemeral?: boolean; timeoutMs?: number }) =>
    askOnce({
      dir,
      input: { a: 1 },
      llm: {
        engine: "openrouter",
        model: `openrouter:${FLASH_MODEL}@deepinfra/fp8,morph/fp8=none`,
      },
      prompt: "eval-judge.v4",
      reads: ONE_READ,
      run: "r",
      ...opts,
    });
  try {
    expect(await ask({ ephemeral: true })).toEqual({ ok: true });
    expect(readdirSync(dir)).toEqual([]);
    fetched.mockClear();
    fetched.mockImplementation(
      fakeFetch(
        (_input, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new Error("aborted"))
            );
          })
      )
    );
    await expect(ask({ ephemeral: true, timeoutMs: 20 })).rejects.toThrow(
      "time ran out"
    );
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    routes.mockRestore();
    fetched.mockRestore();
    process.env.OPENROUTER_API_KEY = old;
    if (old === undefined) {
      delete process.env.OPENROUTER_API_KEY;
    }
  }
});

test("one-deadline: a slow host list on OpenRouter uses up the call's time, and the words are never sent after it", async () => {
  const hosts = spyOn(catalog, "readOpenRouterRoute").mockImplementation(
    async (_model, _speed, options) => {
      if (options?.pin === undefined) await Bun.sleep(150);
      return {
        hosts: ["deepinfra/fp8"],
        isCurrent: () => true,
        until: Infinity,
        provider: catalog.providerOfHosts(["deepinfra/fp8"]),
      };
    }
  );
  const fetched = spyOn(globalThis, "fetch").mockImplementation(
    fakeFetch(() => Promise.resolve(new Response("busy", { status: 503 })))
  );
  const old = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "made-up";
  const ask = (timeoutMs: number, at = "auto:balanced") =>
    askOnce({
      dir: "unused",
      ephemeral: true,
      input: { a: 1 },
      llm: {
        engine: "openrouter",
        model: `openrouter:${FLASH_MODEL}@${at}=none`,
      },
      prompt: "eval-judge.v4",
      reads: ONE_READ,
      run: "r",
      timeoutMs,
    }).catch(failureNameOf);
  try {
    expect(await ask(50)).toBe("timed_out");
    expect(fetched).not.toHaveBeenCalled();
    // With time left it goes.
    expect(await ask(5000)).toBe("http_503");
    expect(fetched).toHaveBeenCalledTimes(1);

    // A host that fails once the time is up is the last: no other is tried or logged as tried.
    fetched.mockClear();
    fetched.mockImplementation(
      fakeFetch(async () => {
        await Bun.sleep(100);
        return new Response("busy", { status: 503 });
      })
    );
    const today = logFileOf(new Date().toISOString());
    const retries = logEvents(today, "model.retry").length;
    expect(await ask(50, "deepinfra/fp8,morph/fp8")).toBe("timed_out");
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(logEvents(today, "model.retry")).toHaveLength(retries);
  } finally {
    hosts.mockRestore();
    fetched.mockRestore();
    process.env.OPENROUTER_API_KEY = old;
    if (old === undefined) {
      delete process.env.OPENROUTER_API_KEY;
    }
  }
});

test("one-deadline: Codex's own catalog read uses up the call's time, and no program starts after it", async () => {
  const slow = await spawnBoth({ ephemeral: true, timeoutMs: 1200 }, 0, 400);
  // Claude has no step before it: nearly all its time; Codex what its catalog left.
  expect(slow.runs.map((r) => (r.timeout ?? 0) > 900)).toEqual([true, false]);
  expect(slow.runs[1]?.timeout).toBeLessThanOrEqual(800);
  const late = await spawnBoth({ ephemeral: true, timeoutMs: 100 }, 0, 400, [
    { ok: true },
    "timed_out",
  ]);
  expect(late.runs).toHaveLength(1);
});

const SECRETISH = /KEY|TOKEN|SECRET/i;

/** How code could start a model CLI: an argv or a shell command that begins with one, one found by `readProgram`/`claudeProgram`, or the managed executable. */
const STARTS_MODEL = [
  /\[\s*["'`][^"'`]*\b(?:claude|codex)["'`]/,
  /\$`\s*\S*\b(?:claude|codex)\b/,
  /\b(?:CODEX(?:_BIN|_COMPONENT_ROOT)?|resolveManagedCodex|ensureManagedCodex|stageAndVerifyCodexBinary|claudeProgram)\b/,
  /readProgram\(\s*["'`](?:claude|codex)["'`]\s*\)/,
  /\[\s*process\.execPath/,
];
const RUNS_PROGRAMS =
  /Bun\.spawn|Bun\.\$|\bexec(?:ve)?\(|spawnSync|child_process|\brunModelCli\(|\bfirstLine\(/;
// Any mention of the Claude Agent SDK counts as starting `claude`.
const isUsingClaudeSdk = (text: string) =>
  text.includes("@anthropic-ai/claude-agent-sdk");

// Life's own model calls are its providers' (`models/providers/`); the agent service's runtimes run inside the embedded T3, never a model CLI of their own;
// voice.ts stopped spawning processes directly in #4193;
// host/setup/provider-sign-in.ts installs Claude Code and runs its own sign-in, never a model call.
test("only Life's providers and voice start the model CLIs", async () => {
  const code = repoFiles(
    LIFE_CODE_DIR,
    ["apps/server/src", "scripts"],
    [".ts"]
  ).filter((f) => !f.endsWith(".test.ts"));
  const texts = await Promise.all(
    code.map((f) => Bun.file(join(LIFE_CODE_DIR, f)).text())
  );
  expect(
    code.filter(
      (_, i) =>
        isUsingClaudeSdk(texts[i] ?? "") ||
        (RUNS_PROGRAMS.test(texts[i] ?? "") &&
          STARTS_MODEL.some((p) => p.test(texts[i] ?? "")))
    )
  ).toEqual([
    "apps/server/src/host/setup/provider-sign-in.ts",
    "apps/server/src/models/providers/claude.ts",
    "apps/server/src/models/providers/codex/codex-component.ts",
    "apps/server/src/models/providers/codex/codex.ts",
    "apps/server/src/models/voice-model-call.ts",
    // Replays a past agent turn in a sandbox, on a copy (the owner's yes of 2 Jan 2027).
    "scripts/evals/replay-turns.ts",
  ]);
});

test("the Codex quota: the fuller window and its reset; no window or no answer is none", () => {
  const limits = (primary: unknown, secondary: unknown = null) =>
    JSON.stringify({ id: 2, result: { rateLimits: { primary, secondary } } });
  expect(
    quotaOf(
      limits(
        {
          resetsAt: 1_793_085_398,
          usedPercent: 91,
          windowDurationMins: 10_080,
        },
        { resetsAt: null, usedPercent: 40 }
      )
    )
  ).toEqual({ resetsAt: "2026-10-27T07:16:38.000Z", used: 91 });
  expect(quotaOf(limits({ usedPercent: 10 }, { usedPercent: 60 }))).toEqual({
    resetsAt: null,
    used: 60,
  });
  expect(quotaOf(limits(null))).toBeUndefined();
  expect(quotaOf('{"error":{"message":"no"},"id":2}')).toBeUndefined();
  expect(quotaOf(undefined)).toBeUndefined();
});

test("codex's tokens: each turn.completed's usage, summed; other lines ignored", () => {
  const turn = (input: number, cached: number, output: number) =>
    JSON.stringify({
      type: "turn.completed",
      usage: {
        cached_input_tokens: cached,
        input_tokens: input,
        output_tokens: output,
        reasoning_output_tokens: 0,
      },
    });
  const events = [
    '{"type":"thread.started","thread_id":"t"}',
    turn(21_195, 12_288, 9),
    "not json",
    turn(5, 0, 1),
    "",
  ].join("\n");
  expect(codexTokens(events)).toEqual({
    cached: 12_288,
    input: 21_200,
    output: 10,
  });
  expect(codexTokens("")).toEqual({ cached: 0, input: 0, output: 0 });
});

test("claude's tokens: input counts its cache reads and writes, as codex's does", () => {
  expect(
    claudeTokens({
      cache_creation_input_tokens: 30,
      cache_read_input_tokens: 200,
      input_tokens: 5,
      output_tokens: 7,
    })
  ).toEqual({ cached: 200, input: 235, output: 7 });
});

test("each provider's model and effort by tier", () => {
  for (const tier of TIERS) {
    const routes = routesOf(llmFor(tier, "openrouter").model, "openrouter");
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.map((r) => r.router)).toEqual(routes.map(() => "openrouter"));
  }
  expect(llmFor("fast", "claude")).toEqual({
    effort: undefined,
    engine: "claude",
    model: "haiku",
  });
  // The judge is the yardstick: fixed to what the stored baselines were graded at, whatever the working tiers do.
  expect(llmSpec(llmFor("judge", "claude"))).toBe("claude/sonnet");
  expect(llmSpec(llmFor("judge", "codex"))).toBe("codex/gpt-6.1-sol/medium");
  expect(llmSpec(llmFor("judge", "openrouter"))).toBe(
    "openrouter/openrouter:deepseek/deepseek-v4.1-flash-1214@deepinfra/fp8,morph/fp8=high"
  );
  // The app asks for every key an engine's routes need.
  expect(engineKeys().openrouter).toEqual(["OPENROUTER_API_KEY"]);
});

test("the AI integration's check lists every key its engine takes, each with the page where it is made", async () => {
  // Offline and no keys set: no call leaves the test.
  const offline = spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("offline")
  );
  const was = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "made-up";
  try {
    expect((await readEngineCheck("openrouter")).keys).toEqual([
      {
        name: "OPENROUTER_API_KEY",
        opens: "https://openrouter.ai/settings/keys",
        set: true,
      },
    ]);
  } finally {
    offline.mockRestore();
    if (was === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = was;
  }
});

test("a route: its router (the engine's when left out), model, hosts and effort", () => {
  expect(
    routesOf("a/b:free@h1,h2/fp8=medium openrouter:x/y@r", "openrouter")
  ).toEqual([
    { effort: "medium", host: "h1", model: "a/b:free", router: "openrouter" },
    {
      effort: "medium",
      host: "h2/fp8",
      model: "a/b:free",
      router: "openrouter",
    },
    { effort: undefined, host: "r", model: "x/y", router: "openrouter" },
  ]);
  expect(() => routesOf("nope:x/y@h", "openrouter")).toThrow(
    "no router like nope"
  );
});

test("subscription providers declare a quota reader; an API engine has none", async () => {
  expect(hasQuota("claude")).toBe(true);
  expect(await quota("openrouter")).toBeUndefined();
  expect(hasQuota("codex")).toBe(true);
  expect(hasQuota("openrouter")).toBe(false);
});

test("one call holds the provider's context, less the answer: his engine reads the busiest day whole", () => {
  const chars = (engine: "claude" | "openrouter") =>
    callCharsOf({ engine, model: "m" });
  // The busiest day of his first 64 days was 508k characters (9 Nov 2026).
  expect(chars("openrouter")).toBeGreaterThan(2_000_000);
  expect(chars("claude")).toBeLessThan(chars("openrouter"));
  expect(chars("claude")).toBeGreaterThan(0);
});

test("piRouteOf runs on OpenRouter's zero-retention cheap hosts", () => {
  expect(piRouteOf().hosts).toEqual(["deepinfra/fp8", "morph/fp8"]);
});

test("subscription memory runs on the cheapest level unless he picks another, which changes ordinary memory only", () => {
  const before = settings().memoryTier;
  try {
    setSettings({ memoryTier: null });
    const judge = llmFor("judge", "claude");
    const instant = llmFor("instant", "claude");
    const flash = llmFor("deep", "openrouter");
    for (const [tier, model, effort] of [
      ["fast", "haiku", "low"],
      ["main", "sonnet", "medium"],
      ["deep", "opus", "high"],
    ] as const) {
      setSettings({ memoryTier: tier });
      expect(llmFor("main", "claude").model).toBe(model);
      expect(llmFor("fast", "codex").effort).toBe(effort);
      expect(llmFor("judge", "claude")).toEqual(judge);
      expect(llmFor("instant", "claude")).toEqual(instant);
      expect(llmFor("deep", "openrouter")).toEqual(flash);
    }
    setSettings({ memoryTier: null });
    for (const tier of ["fast", "main", "deep"] as const) {
      expect(llmFor(tier, "claude").model).toBe("haiku");
      expect(llmFor(tier, "codex").effort).toBe("low");
    }
  } finally {
    setSettings({ memoryTier: before ?? null });
  }
});

test("a single call for the main session runs on the model he picked for it, else on his engine's judge", () => {
  const picked = (instanceId: string, model?: string) =>
    mainSessionLlm({ defaultSelection: { instanceId, model } }).model;
  expect(picked("claudeAgent", "claude-sonnet-5-6")).toBe("claude-sonnet-5-6");
  expect(
    mainSessionLlm({
      defaultSelection: { instanceId: "claudeAgent" },
      instanceDefaults: { claudeAgent: { model: "claude-opus-5-6" } },
    })
  ).toMatchObject({ engine: "claude", model: "claude-opus-5-6" });
  expect(
    mainSessionLlm({
      defaultSelection: { instanceId: "claudeAgent", model: "claude-opus-5-6" },
      roleSelections: { main: { instanceId: "codex", model: "gpt-6.3-astra" } },
    })
  ).toMatchObject({ engine: "codex", model: "gpt-6.3-astra" });
  expect(picked("opencode", "some-model")).toBe(llmFor("judge").model);
  expect(mainSessionLlm(undefined).model).toBe(llmFor("judge").model);
});

test("a pinned level keeps its model past his pick of memory's level, and the portraits' engine follows his main one unless he picks", () => {
  const before = settings();
  try {
    for (const memoryTier of [null, "fast", "main"] as const) {
      setSettings({ memoryTier });
      expect(llmFor("deep", "claude", { isTierPinned: true }).model).toBe(
        "opus"
      );
      expect(llmFor("deep", "claude").model).not.toBe("opus");
    }
    setSettings({ engine: "openrouter", portraitEngine: null });
    expect(readPortraitEngine()).toBe("openrouter");
    setSettings({ portraitEngine: "claude" });
    expect(readPortraitEngine()).toBe("claude");
    expect(readEngine()).toBe("openrouter");
  } finally {
    setSettings({
      engine: before.engine ?? null,
      memoryTier: before.memoryTier ?? null,
      portraitEngine: before.portraitEngine ?? null,
    });
  }
});

test("deferred AI refuses model dispatch even with an ambient provider", async () => {
  const prior = settings().aiDeferred;
  try {
    setSettings({ aiDeferred: true });
    await expect(
      askOnce({
        dir: tmpdir(),
        input: {},
        llm: { engine: "claude", model: "fake", effort: "high" },
        prompt: "eval-judge.v4",
        reads: ONE_READ,
        run: "r",
      })
    ).rejects.toThrow("Choose an AI account");
  } finally {
    setSettings({ aiDeferred: prior ?? null });
  }
});
