import { expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIFE_STATE_DIR } from "../../core/paths";
import { runHeard } from "./pi-connection";
import { PI_EXTENSION_ENV } from "./pi-extension";
import {
  lifeProviderOf,
  piReadsOf,
  piRowOf,
  readClaudeHooks,
  readClaudeInstructions,
} from "./pi-runtime";
import { setupPiRuntime } from "./test-pi-runtime";

setDefaultTimeout(30_000);

const { agent, dir, provider } = setupPiRuntime();

/** Runs `f` as a frozen copy's (a question case's second Life, `LIFE_NOW`), whose agents read it. */
async function asFrozenCopy<T>(f: () => Promise<T> | T) {
  process.env.LIFE_NOW = "2026-11-10T09:00:00Z";
  try {
    return await f();
  } finally {
    delete process.env.LIFE_NOW;
  }
}

test("his own agent reads his Claude instructions, imports followed from the file's folder, and his Claude hooks; a missing file is none", () => {
  const claude = mkdtempSync(join(tmpdir(), "life-pi-claude-"));
  writeFileSync(join(claude, "shared.md"), "# Shared rules\n@more.md");
  writeFileSync(join(claude, "more.md"), "More");
  writeFileSync(join(claude, "CLAUDE.md"), "First line\n@shared.md\nLast line");
  writeFileSync(
    join(claude, "settings.json"),
    JSON.stringify({
      hooks: {
        PreToolUse: [{ hooks: [{ command: "true", type: "command" }] }],
      },
    })
  );
  expect(readClaudeInstructions(claude)).toBe(
    "First line\n# Shared rules\nMore\nLast line"
  );
  expect(readClaudeHooks(claude)).toEqual([
    { hooks: [{ command: "true", type: "command" }] },
  ]);
  expect(readClaudeInstructions(dir)).toBeUndefined();
  expect(readClaudeHooks(dir)).toEqual([]);
});

test("his own agent's spawn carries his instructions, hooks, own mark and the connector's reads; a demo's none, its door's tools alone; a frozen copy's the reads over its own data", async () => {
  const claude = mkdtempSync(join(tmpdir(), "life-pi-claude-"));
  writeFileSync(join(claude, "CLAUDE.md"), "His rules");
  const place = {
    claude,
    dir: mkdtempSync(join(tmpdir(), "life-pi-place-")),
    provider: provider.providerOf({}),
  };
  const own = await piRowOf(true, place).spawn(agent, "ref-own", true);
  expect(own.env[PI_EXTENSION_ENV.own]).toBe("1");
  expect(own.env[PI_EXTENSION_ENV.hooks]).toBe("[]");
  expect(readFileSync(join(place.dir, "agent", "AGENTS.md"), "utf8")).toBe(
    "His rules"
  );
  const second = await piRowOf(false, place).spawn(agent, "ref-second", true);
  expect(second.env[PI_EXTENSION_ENV.own]).toBeUndefined();
  expect(second.env[PI_EXTENSION_ENV.hooks]).toBeUndefined();
  expect(second.env[PI_EXTENSION_ENV.reads]).toBeUndefined();
  expect(second.env[PI_EXTENSION_ENV.search]).toBeUndefined();
  // Its door's tools alone: no built-in tool, no `web_fetch` or `subagent`.
  expect(second.command.join(" ")).toContain("--tools mcp__desk__*");
  const copy = await asFrozenCopy(() =>
    piRowOf(false, place).spawn(agent, "ref-copy", true)
  );
  expect(copy.env[PI_EXTENSION_ENV.reads]).toContain('"connector-reads"');
  expect(copy.command.join(" ")).toContain(
    "--tools mcp__desk__*,mcp__life_connector__*"
  );
  expect(own.env[PI_EXTENSION_ENV.reads]).toContain('"connector-reads"');
  expect(existsSync(join(place.dir, "agent", "AGENTS.md"))).toBe(false);
});

test("every role's agent on pi gets the same powers: its door, the connector's reads, web_search, subagents and the send guard in Life's extension, no tool cut", async () => {
  // A runtime's agent carries no role (`Agent`): what differs by role is the door's, the same on every runtime.
  const place = {
    claude: mkdtempSync(join(tmpdir(), "life-pi-claude-")),
    dir: mkdtempSync(join(tmpdir(), "life-pi-roles-")),
    provider: provider.providerOf({}),
  };
  const keys = [
    PI_EXTENSION_ENV.doorKey,
    PI_EXTENSION_ENV.doorUrl,
    PI_EXTENSION_ENV.own,
    PI_EXTENSION_ENV.reads,
    PI_EXTENSION_ENV.search,
  ];
  for (const title of [
    "Agent: Ask Life",
    "Agent: Caretaker",
    "Agent: Personal",
    "Agent: a made-up project",
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: one spawn read at a time
    const s = await piRowOf(true, place).spawn(
      { ...agent, title },
      `ref-${title}`,
      true
    );
    expect(keys.filter((k) => !s.env[k])).toEqual([]);
    expect(s.env[PI_EXTENSION_ENV.reads]).toContain('"connector-reads"');
    expect(s.command).toContain("-e");
    expect(s.command).not.toContain("--tools");
  }
});

test("the connector's reader gets its Life's place as it is (the app's code and EventKit tool too), never another of Life's variables: pi's `$NAME` and leading `!` escaped, in Life's state folder", () => {
  const app = {
    LIFE_CODE_DIR: process.env.LIFE_CODE_DIR,
    LIFE_EVENTKIT: process.env.LIFE_EVENTKIT,
  };
  process.env.LIFE_NOW = "!a$b";
  process.env.LIFE_DESK_KEY = "a-made-up-key";
  process.env.LIFE_CODE_DIR = "/Made Up.app/Contents/Resources";
  process.env.LIFE_EVENTKIT = "/Made Up.app/Contents/Helpers/life-eventkit";
  try {
    const entry = piReadsOf();
    expect(entry.cwd).toBe(LIFE_STATE_DIR);
    expect((entry.env as Record<string, string>).LIFE_NOW).toBe("$!a$$b");
    expect(entry.env.LIFE_CODE_DIR).toBe("/Made Up.app/Contents/Resources");
    expect(entry.env.LIFE_EVENTKIT).toBe(
      "/Made Up.app/Contents/Helpers/life-eventkit"
    );
    expect(entry.env.LIFE_DESK_KEY).toBeUndefined();
    expect(entry.env.BUN_BE_BUN).toBe("");
    expect(entry.args.at(-1)).toBe("connector-reads");
  } finally {
    delete process.env.LIFE_NOW;
    delete process.env.LIFE_DESK_KEY;
    for (const [k, v] of Object.entries(app)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
});

test("a spending tool's model usage adds to the turn's billed dollars and tokens, its searches' prices to its search dollars apart, any other tool's never; a search without its price nulls them", () => {
  const usage = {
    billedUsd: 0,
    contextFirst: null,
    contextLast: null,
    searchUsd: 0,
    tokensCached: 0,
    tokensIn: 0,
    tokensOut: 0,
  };
  const spent = {
    cacheRead: 0,
    cacheWrite: 0,
    cost: { total: 0.005, totalFromProvider: true },
    input: 3,
    output: 0,
    totalTokens: 3,
  };
  const c = { onBegun: () => undefined, usage };
  for (const toolName of ["web_search", "subagent", "mcp__made_up__read"]) {
    runHeard(c, {
      result: {
        details: {
          searchUsd: [0.001],
          ...(toolName === "web_search" ? {} : { usage: [spent] }),
        },
      },
      toolName,
      type: "tool_execution_end",
    });
  }
  expect(usage).toMatchObject({
    billedUsd: 0.005,
    searchUsd: 0.002,
    tokensIn: 3,
  });
  runHeard(c, {
    result: { details: { searchUsd: [undefined, 0.001] } },
    toolName: "web_search",
    type: "tool_execution_end",
  });
  expect(usage).toMatchObject({ billedUsd: 0.005, searchUsd: null });
});

test("piRowOf routes fast sessions to fastProvider and background sessions to cheap provider, both zero-retention", async () => {
  const cheap = lifeProviderOf("cheap");
  const fast = lifeProviderOf("fast");
  const routingOf = (p: ReturnType<typeof lifeProviderOf>) => {
    const model = p.models?.[0];
    return model && "compat" in model
      ? (
          model.compat as
            | { openRouterRouting?: { only: string[]; zdr: boolean } }
            | undefined
        )?.openRouterRouting
      : undefined;
  };
  const cheapRouting = routingOf(cheap);
  const fastRouting = routingOf(fast);
  expect(cheapRouting?.zdr).toBe(true);
  expect(fastRouting?.zdr).toBe(true);
  expect(cheapRouting?.only).toEqual(["deepinfra/fp8", "morph/fp8"]);
  expect(fastRouting?.only).toEqual([
    "morph/fast",
    "together/fast",
    "baseten/fast",
    "deepinfra/fp8",
    "morph/fp8",
  ]);
  const place = {
    claude: mkdtempSync(join(tmpdir(), "life-pi-claude-")),
    dir: mkdtempSync(join(tmpdir(), "life-pi-speed-")),
    fastProvider: provider.providerOf({ only: ["morph/fast"], zdr: true }),
    provider: provider.providerOf({ only: ["deepinfra/fp8"], zdr: true }),
  };
  const row = piRowOf(false, place);
  const bg = await row.spawn({ ...agent, routeSpeed: "cheap" }, "ref-bg", true);
  const fg = await row.spawn({ ...agent, routeSpeed: "fast" }, "ref-fg", true);
  const def = await row.spawn(agent, "ref-def", true);
  expect(bg.env[PI_EXTENSION_ENV.provider]).toContain('"deepinfra/fp8"');
  expect(def.env[PI_EXTENSION_ENV.provider]).toContain('"deepinfra/fp8"');
  expect(fg.env[PI_EXTENSION_ENV.provider]).toContain('"morph/fast"');
});

test("main session on pi runs with isolated tools, no skills or context files, no web search, and leaves AGENTS.md and results/ intact", async () => {
  const claude = mkdtempSync(join(tmpdir(), "life-pi-claude-"));
  writeFileSync(join(claude, "CLAUDE.md"), "His global rules");
  const place = {
    claude,
    dir: mkdtempSync(join(tmpdir(), "life-pi-main-")),
    provider: provider.providerOf({}),
  };
  const agentDir = join(place.dir, "agent");
  const resultsDir = join(agentDir, "results");
  mkdirSync(resultsDir, { recursive: true });
  writeFileSync(join(resultsDir, "kept.txt"), "prior tool output");

  const row = piRowOf(true, place);
  await row.spawn(agent, "ref-regular", true);
  const main = await row.spawn(
    { ...agent, isMainSession: true },
    "ref-main",
    true
  );

  expect(main.command).toContain("--no-context-files");
  expect(main.command).toContain("--no-skills");
  expect(main.command.join(" ")).toContain(
    "--tools bash,read,mcp__desk__*,mcp__life_connector__*"
  );
  expect(main.env[PI_EXTENSION_ENV.own]).toBe("1");
  expect(main.env[PI_EXTENSION_ENV.main]).toBe("1");
  expect(main.env[PI_EXTENSION_ENV.reads]).toContain('"connector-reads"');
  expect(main.env[PI_EXTENSION_ENV.search]).toBeUndefined();
  // Main session omits reader secrets from LIFE_CONNECTOR_READS (parity with Claude/Codex).
  const prevVoiceToken = process.env.VOICE_TOKEN;
  process.env.VOICE_TOKEN = "made-up-voice-token";
  try {
    expect(piReadsOf(true).env.VOICE_TOKEN).toBe("made-up-voice-token");
    expect(piReadsOf(false).env.VOICE_TOKEN).toBeUndefined();
  } finally {
    if (prevVoiceToken === undefined) {
      delete process.env.VOICE_TOKEN;
    } else {
      process.env.VOICE_TOKEN = prevVoiceToken;
    }
  }
  // Concurrent regular agents' AGENTS.md and results/ stay intact, with no leftover atomic-write temp files.
  expect(readFileSync(join(agentDir, "AGENTS.md"), "utf8")).toBe(
    "His global rules"
  );
  expect(readFileSync(join(resultsDir, "kept.txt"), "utf8")).toBe(
    "prior tool output"
  );
  expect(readdirSync(agentDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
});

test("the failures stop counts only invalid calls and resets on a success (bug A)", () => {
  const c: Parameters<typeof runHeard>[0] = {
    onBegun: () => undefined,
    usage: {
      contextFirst: null,
      contextLast: null,
      tokensCached: 0,
      tokensIn: 0,
      tokensOut: 0,
    },
  };
  const end = (isError: boolean, text: string) =>
    runHeard(c, {
      isError,
      result: { content: [{ text }] },
      toolName: "bash",
      type: "tool_execution_end",
    });
  // Failing commands and guard refusals are answers, never a loop.
  for (let i = 0; i < 6; i += 1) {
    end(true, "Command exited with code 1");
  }
  end(true, "Life's send guard refused this call.");
  expect(c.stopWhy).toBeUndefined();
  for (let i = 0; i < 4; i += 1) {
    end(true, 'Validation failed for tool "bash":\n  - command: required');
  }
  end(false, "ok");
  for (let i = 0; i < 4; i += 1) {
    end(true, 'Tool "bash" not found');
  }
  expect(c.stopWhy).toBeUndefined();
  end(true, 'Invalid arguments for tool "bash": bad JSON');
  expect(c.stopWhy).toBe("bash was called wrong 5 times");
});
