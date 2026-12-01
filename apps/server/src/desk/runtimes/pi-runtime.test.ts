import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIFE_STATE_DIR } from "../../core/paths";
import { untilAnswers } from "../../core/proc";
import type { Agent, Update } from "./contract";
import { fakePiProvider } from "./fake-pi-provider";
import { type PiRow, runHeard } from "./pi-connection";
import { PI_EXTENSION_ENV } from "./pi-extension";
import {
  compactAtOf,
  piReadsOf,
  piRowOf,
  piRuntime,
  readClaudeHooks,
  readClaudeInstructions,
} from "./pi-runtime";
import { closeDanglingCalls, INTERRUPTED } from "./pi-session-repair";

// The pi runtime over a real pi (the pinned one, run as the helper runs it) and a made-up provider that answers by the
// prompt's words: `[hang]` streams nothing until aborted, `[sep]` an answer holding U+2028, anything else "hello". One case per rule the desk leans on.

setDefaultTimeout(30_000);

/** Where a turn's end compacts on the made-up model's window. */
const COMPACT_AT = compactAtOf(1_048_576);

const provider = fakePiProvider((_n, a) => {
  const last = JSON.stringify(a.body.messages.at(-1));
  if (last.includes("[hang]")) {
    return "hang";
  }
  return {
    text: last.includes("[sep]") ? "one\u2028two" : "hello",
    // A turn past its compaction point; its summary's request is a short one.
    ...(last.includes("[big]") ? { tokens: COMPACT_AT + 1 } : {}),
  };
});
const KEY = "OPENROUTER_API_KEY";
const kept = process.env[KEY];
beforeAll(() => {
  process.env[KEY] = "test-key";
});
afterAll(() => {
  provider.stop();
  process.env[KEY] = kept;
});

const dir = mkdtempSync(join(tmpdir(), "life-pi-runtime-"));
const row = piRowOf(false, {
  claude: dir,
  dir,
  provider: provider.providerOf({ only: ["host/fp8"], zdr: true }),
});
const agent: Agent = {
  door: { key: "door-key", url: `http://127.0.0.1:${provider.port}/door` },
  effort: null,
  folder: dir,
  id: "agt_made",
  model: null,
  title: "Made-up agent",
};

/** Whether a `[hang]` prompt asked since request `from` reached the provider: the turn is running. */
const isHung = (from: number) =>
  provider.asked
    .slice(from)
    .some((a) => JSON.stringify(a.body.messages.at(-1)).includes("[hang]"));

/** Runs `f` as a frozen copy's (a question case's second Life, `LIFE_NOW`), whose agents read it. */
async function asFrozenCopy<T>(f: () => Promise<T> | T) {
  process.env.LIFE_NOW = "2026-11-10T09:00:00Z";
  try {
    return await f();
  } finally {
    delete process.env.LIFE_NOW;
  }
}

test("a first turn makes the session, ends with its usage, and the next turn resumes it", async () => {
  const pi = piRuntime(row);
  const first = await pi.start(agent, "Your brief.");
  await first.begun;
  expect(await first.ended).toEqual({
    ok: true,
    usage: {
      billedUsd: 0.001,
      contextFirst: 12,
      contextLast: 12,
      searchUsd: 0,
      tokensCached: 4,
      tokensIn: 6,
      tokensOut: 2,
    },
  });
  expect(await pi.state(first.ref)).toBe("idle");
  const before = provider.asked.length;
  const next = await pi.send(agent, first.ref, "A wake.");
  expect((await next.ended).ok).toBe(true);
  // The resumed session sends the first exchange back: the brief, its answer, then the wake.
  expect(provider.asked.at(before)?.body.messages.length).toBeGreaterThan(
    provider.asked[before - 1]?.body.messages.length ?? 0
  );
  expect(await pi.state("no-such-session")).toBe("gone");
});

test("a turn that ends past its compaction point compacts its session before it ends, the summary in its spend", async () => {
  // This short session has something to compact only when pi keeps no recent turn.
  const pi = piRuntime({
    ...row,
    async spawn(...args) {
      const s = await row.spawn(...args);
      const file = join(dir, "agent", "settings.json");
      const settings = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(
        file,
        JSON.stringify({ ...settings, compaction: { keepRecentTokens: 1 } })
      );
      return s;
    },
  });
  const before = provider.asked.length;
  const run = await pi.start(agent, "[big]");
  const ended = await run.ended;
  expect(ended.ok).toBe(true);
  // The turn's call, then the summary's, both billed.
  expect(provider.asked.length - before).toBe(2);
  expect(ended.usage?.billedUsd).toBe(0.002);
  expect(ended.usage?.contextLast).toBe(COMPACT_AT + 3);
  expect(pi.pinsRules).toBe(true);
  const { env } = await row.spawn(
    { ...agent, rules: "Made-up rules." },
    run.ref,
    false
  );
  expect(env[PI_EXTENSION_ENV.rules]).toBe("Made-up rules.");
});

test("a turn's end compacts at a share of the model's window; with no window known, only pi's own trigger does", () => {
  expect(COMPACT_AT).toBe(419_430);
  expect(compactAtOf(300_000)).toBe(120_000);
  expect(compactAtOf(undefined)).toBe(Number.POSITIVE_INFINITY);
});

test("a cancel ends what a talk runs and keeps its session open", async () => {
  const pi = piRuntime(row);
  const one = await pi.talk(agent, null, "Hi.", () => undefined);
  expect((await one.ended).ok).toBe(true);
  const from = provider.asked.length;
  const hung = await pi.talk(agent, one.ref, "[hang]", () => undefined);
  await untilAnswers(
    async () => isHung(from) || undefined,
    "the hung turn",
    20_000,
    20
  );
  await pi.cancel(one.ref);
  expect(await hung.ended).toEqual({ ok: false, why: "cancelled" });
  expect(await pi.state(one.ref)).toBe("running");
  await pi.stop(one.ref);
});

test("a session left with a call that has no result resumes with that call closed as interrupted, its outcome unknown", async () => {
  const pi = piRuntime(row);
  const first = await pi.start(agent, "Your brief.");
  await first.ended;
  const sessions = join(dir, "sessions");
  const file = join(
    sessions,
    readdirSync(sessions).find((f) => f.includes(first.ref)) ?? ""
  );
  const last = readFileSync(file, "utf8").trim().split("\n").at(-1) ?? "{}";
  appendFileSync(
    file,
    `${JSON.stringify({
      id: "dangle01",
      message: {
        api: "openai-completions",
        content: [
          {
            arguments: { command: "ls" },
            id: "call_cut",
            name: "bash",
            type: "toolCall",
          },
        ],
        model: "up",
        provider: "life",
        role: "assistant",
        stopReason: "toolUse",
        timestamp: 1,
        usage: {
          cacheRead: 0,
          cacheWrite: 0,
          cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0, total: 0 },
          input: 0,
          output: 0,
          totalTokens: 0,
        },
      },
      parentId: JSON.parse(last).id,
      timestamp: new Date(1).toISOString(),
      type: "message",
    })}\n`
  );
  const before = provider.asked.length;
  expect((await (await pi.send(agent, first.ref, "A wake.")).ended).ok).toBe(
    true
  );
  expect(JSON.stringify(provider.asked[before]?.body.messages)).toContain(
    INTERRUPTED
  );
  // Closed once: the session's last answer has every result now.
  expect(closeDanglingCalls(file)).toBe(0);
});

test("talk keeps one pi across prompts and tells what its model says", async () => {
  const pi = piRuntime(row);
  const heard: Update[] = [];
  const one = await pi.talk(agent, null, "Hi.", (u) => heard.push(u));
  expect((await one.ended).ok).toBe(true);
  expect(heard).toContainEqual({ kind: "words", text: "hello" });
  expect(await pi.state(one.ref)).toBe("running");
  const two = await pi.talk(agent, null, "Again.", () => undefined);
  expect(two.ref).toBe(one.ref);
  expect((await two.ended).ok).toBe(true);
  await pi.stop(one.ref);
  expect(await pi.state(one.ref)).toBe("idle");
});

test("a stop ends a running turn as cancelled", async () => {
  const pi = piRuntime(row);
  const from = provider.asked.length;
  const run = await pi.start(agent, "[hang]");
  await untilAnswers(
    async () => isHung(from) || undefined,
    "the hung turn",
    20_000,
    20
  );
  await pi.stop(run.ref);
  expect(await run.ended).toEqual({ ok: false, why: "cancelled" });
  await expect(run.begun).rejects.toThrow();
});

// Without the extension pi has no provider (it exits) and no guard; the open's own check (`PI_EXTENSION_COMMAND`)
// stands behind that for an extension that fails part way.
test("no turn runs on a pi whose Life extension did not load", async () => {
  const unguarded: PiRow = {
    ...row,
    async spawn(...args) {
      const s = await row.spawn(...args);
      const at = s.command.indexOf("-e");
      return {
        ...s,
        command: s.command.filter((_, i) => i !== at && i !== at + 1),
      };
    },
  };
  await expect(
    piRuntime(unguarded).start(agent, "Your brief.")
  ).rejects.toThrow();
});

test("an answer holding a line separator is heard whole", async () => {
  const heard: Update[] = [];
  const run = await piRuntime(row).talk(agent, null, "[sep]", (u) =>
    heard.push(u)
  );
  expect(await run.ended).toMatchObject({ ok: true, usage: { tokensOut: 2 } });
  expect(heard).toContainEqual({ kind: "words", text: "one\u2028two" });
});

test("a session another process keeps reads as running, and is never sent beside it", async () => {
  const keeper = piRuntime(row);
  const held = await keeper.talk(agent, null, "Hi.", () => undefined);
  await held.ended;
  const other = piRuntime(row);
  expect(await other.state(held.ref)).toBe("running");
  await expect(other.send(agent, held.ref, "A wake.")).rejects.toThrow();
  await keeper.stop(held.ref);
  expect(await other.state(held.ref)).toBe("idle");
});

test("a prompt pi takes as a command ends its turn at once", async () => {
  const run = await piRuntime(row).start(agent, "/life-desk");
  expect(await run.ended).toEqual({
    ok: false,
    why: "pi handled the prompt as a command",
  });
});

test("pi runs its one model by the desk's word, and refuses another", async () => {
  const pi = piRuntime(row);
  expect(
    (await (await pi.start({ ...agent, model: "flash" }, "Hi.")).ended).ok
  ).toBe(true);
  await expect(pi.start({ ...agent, model: "opus" }, "Hi.")).rejects.toThrow(
    "one model"
  );
});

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
  const c = { begun: () => undefined, end: () => undefined, usage };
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
