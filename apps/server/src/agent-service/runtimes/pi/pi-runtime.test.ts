import { expect, setDefaultTimeout, test } from "bun:test";
import {
  appendFileSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  TEST_LAUNCH_WITHIN_MS,
  TEST_RUNTIME_TIMEOUT_MS,
} from "../../test-support/test-launch";
import { setupPiRuntime } from "../../test-support/test-pi-runtime";
import { AGENT_CONTEXT_TOKENS, agentWindowOf } from "../contract";
import { PI_EXTENSION_ENV } from "./pi-extension";
import {
  compactionOf,
  lifeProviderOf,
  outputTokensOf,
  PI_CLI,
  piRuntime,
  sessionConfigOf,
} from "./pi-runtime";
import { closeDanglingCalls, INTERRUPTED } from "./pi-session-repair";

setDefaultTimeout(TEST_RUNTIME_TIMEOUT_MS);

const { agent, dir, row, provider, compactAt: COMPACT_AT } = setupPiRuntime();

test("a first turn makes the session, ends with its usage, and the next turn resumes it", async () => {
  const pi = piRuntime(row, TEST_LAUNCH_WITHIN_MS);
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

test("a turn that ends past its compaction point: pi compacts its session before the turn ends, the summary in its spend", async () => {
  // This short session has something to compact only when pi keeps no recent turn.
  const pi = piRuntime(
    {
      ...row,
      async spawn(...args) {
        const s = await row.spawn(...args);
        const file = join(sessionConfigOf(dir, args[1]), "settings.json");
        const settings = JSON.parse(readFileSync(file, "utf8"));
        writeFileSync(
          file,
          JSON.stringify({ ...settings, compaction: { keepRecentTokens: 1 } })
        );
        return s;
      },
    },
    TEST_LAUNCH_WITHIN_MS
  );
  const before = provider.asked.length;
  const run = await pi.start(agent, "[big]");
  const ended = await run.ended;
  expect(ended.ok).toBe(true);
  // The turn's call, then the summary's, both billed.
  expect(provider.asked.length - before).toBe(2);
  expect(ended.usage?.billedUsd).toBe(0.002);
  expect(ended.usage?.contextLast).toBe(COMPACT_AT + 3);
  const { env } = await row.spawn(
    { ...agent, rules: "Made-up rules." },
    run.ref,
    false
  );
  expect(env[PI_EXTENSION_ENV.rules]).toBe("Made-up rules.");
});

test("a rate limit, a quota or a server error is never read as a context overflow; an overflow still is (the patched pi)", async () => {
  // The chunk of pi's bundle that holds pi-ai's `isContextOverflow`, as root `patchedDependencies` patches it.
  const { isContextOverflow } = await import(
    join(dirname(PI_CLI), "chunks", "chunk-P5VHIEWH.js")
  );
  const isOverflow = (errorMessage: string) =>
    isContextOverflow({
      errorMessage,
      stopReason: "error",
      usage: { cacheRead: 0, input: 0, output: 0 },
    });
  expect(
    isOverflow("429 Too many tokens, please wait before trying again.")
  ).toBe(false);
  expect(
    isOverflow("openai API error (503): token limit exceeded upstream")
  ).toBe(false);
  expect(isOverflow("Error: insufficient_quota, too many tokens")).toBe(false);
  expect(isOverflow("prompt is too long: 213462 tokens > 200000 maximum")).toBe(
    true
  );
});

test("every registered agent works in 300k of context; a smaller model keeps its own window", () => {
  expect(AGENT_CONTEXT_TOKENS).toBe(300_000);
  expect(agentWindowOf(1_000_000)).toBe(300_000);
  expect(agentWindowOf(200_000)).toBe(200_000);
  // pi's model has a 1M window: the agent's is capped at 300k, its answer sized from that.
  const [model] = lifeProviderOf().models ?? [];
  expect(model).toMatchObject({
    contextWindow: 300_000,
    maxTokens: outputTokensOf(300_000),
  });
});

test("a small window compacts inside its window and keeps only part of it whole; a large one as before", () => {
  // 32k: pi's 16k reserve, an eighth kept whole (pi's 20k would keep everything and summarize nothing).
  expect(compactionOf(32_768)).toEqual({
    keepRecentTokens: 4096,
    reserveTokens: 16_384,
  });
  // 8k: pi's 16k reserve would trigger at once; half of it instead.
  expect(compactionOf(8192)).toEqual({
    keepRecentTokens: 1024,
    reserveTokens: 4096,
  });
  expect(compactionOf(300_000)).toEqual({
    keepRecentTokens: 20_000,
    reserveTokens: 16_384,
  });
});

test("a small window leaves room to read: its answer takes at most a quarter of it, a large one half, never past the cap", () => {
  expect(outputTokensOf(32_768)).toBe(8192);
  expect(outputTokensOf(131_072)).toBe(65_536);
  expect(outputTokensOf(1_048_576)).toBe(131_072);
});

test("a session left with a call that has no result resumes with that call closed as interrupted, its outcome unknown", async () => {
  const pi = piRuntime(row, TEST_LAUNCH_WITHIN_MS);
  const first = await pi.start(agent, "Your brief.");
  await first.ended;
  // Its process gone (a crash), the session file as it left it.
  await pi.stop(first.ref);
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
