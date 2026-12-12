import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RULES_HEADING } from "../../apps/server/src/core/life-names";
import { fingerprintOf, replayProxy } from "./model-replay";

const SSE = 'event: message_stop\ndata: {"type":"message_stop"}\n\n';
const ask = (url: string, messages: unknown, extra = {}) =>
  fetch(`${url}/v1/messages?beta=true`, {
    body: JSON.stringify({ messages, model: "m", stream: true, ...extra }),
    method: "POST",
  });

test("a reply is recorded once, replayed without the provider, a changed ask is refused in replay, and a caller without the secret path is refused", async () => {
  let upstreamCalls = 0;
  const upstream = Bun.serve({
    fetch: () => {
      upstreamCalls += 1;
      return new Response(SSE, {
        headers: { "content-type": "text/event-stream" },
      });
    },
    // Match the caller: macOS lets a wildcard and a loopback listener share a port.
    hostname: "127.0.0.1",
    port: 0,
  });
  const file = join(mkdtempSync(join(tmpdir(), "replay-")), "recordings.jsonl");
  const words = [
    {
      content: [{ text: "Where do things stand?", type: "text" }],
      role: "user",
    },
  ];

  const record = replayProxy(
    file,
    "record",
    `http://127.0.0.1:${upstream.port}`
  );
  expect(await (await ask(record.url, words)).text()).toBe(SSE);
  expect(await (await ask(record.url, words)).text()).toBe(SSE);
  record.stop();
  expect(upstreamCalls).toBe(1);

  const replay = replayProxy(
    file,
    "replay",
    `http://127.0.0.1:${upstream.port}`
  );
  // Claude Code's own parts (system prompt, metadata, reminders) change nothing.
  const same = await ask(
    replay.url,
    [
      {
        content: [
          {
            text: "<system-reminder>Today is 1 March</system-reminder>\n",
            type: "text",
          },
          { text: "Where do things stand?", type: "text" },
        ],
        role: "user",
      },
    ],
    { metadata: { user_id: "another" }, system: "another prompt" }
  );
  expect(await same.text()).toBe(SSE);
  const changed = await ask(replay.url, [
    { content: "Who is Ana?", role: "user" },
  ]);
  expect(changed.status).toBe(400);
  // Without its secret path, not even a recorded ask is answered.
  const stranger = await ask(new URL(replay.url).origin, words);
  expect(stranger.status).toBe(403);
  replay.stop();
  upstream.stop(true);
  expect(upstreamCalls).toBe(1);
  expect(replay.misses).toHaveLength(1);
});

test("a fingerprint leaves out Claude Code's reminders, cache marks, built-in tools, metadata and environment message, and keeps what shapes the answer", () => {
  const plain = JSON.stringify({
    messages: [{ content: [{ text: "Hi", type: "text" }], role: "user" }],
    model: "m",
    tools: [{ name: "mcp__life_connector__search" }],
  });
  const dressed = JSON.stringify({
    messages: [
      {
        content: [
          { text: "<system-reminder>cwd /x</system-reminder>", type: "text" },
          { cache_control: { type: "ephemeral" }, text: "Hi", type: "text" },
        ],
        role: "user",
      },
      {
        content: [{ text: "cwd /agents/agt_1", type: "text" }],
        role: "system",
      },
    ],
    metadata: { user_id: "session-1" },
    model: "m",
    system: "Claude Code 9.9",
    tools: [{ name: "Read" }, { name: "mcp__life_connector__search" }],
  });
  expect(fingerprintOf("POST", "/v1/messages", dressed)).toBe(
    fingerprintOf("POST", "/v1/messages", plain)
  );
  const shaped = (extra: object) =>
    fingerprintOf(
      "POST",
      "/v1/messages",
      JSON.stringify({ ...JSON.parse(plain), ...extra })
    );
  const answers = (order: string[], folder: string) =>
    fingerprintOf(
      "POST",
      "/v1/messages",
      JSON.stringify({
        messages: [
          {
            content: order.map((id) => ({
              content: `Output has been saved to /Users/x/.claude/projects/${folder}/tool-results/${id}.txt`,
              tool_use_id: id,
              type: "tool_result",
            })),
            role: "user",
          },
        ],
        model: "m",
      })
    );
  // Answers to calls made at once, in the order they ended; a long one saved under the case's own folder.
  expect(answers(["t1", "t2"], "agt-1")).toBe(answers(["t2", "t1"], "agt-2"));
  expect(
    new Set([
      shaped({}),
      shaped({ stream: true }),
      shaped({ thinking: { type: "adaptive" } }),
      shaped({ output_config: { effort: "low" } }),
    ]).size
  ).toBe(4);
});

test("a failure, or a stream failed or cut midway, is passed on, never kept: the next ask goes to the provider again", async () => {
  const START = 'event: message_start\ndata: {"type":"message_start"}\n\n';
  const replies = [
    [`${START}event: error\ndata: {"type":"overloaded_error"}\n\n`, 200],
    [START, 200],
    ['{"type":"error"}', 401],
  ] as const;
  for (const [body, status] of replies) {
    let upstreamCalls = 0;
    const upstream = Bun.serve({
      fetch: () => {
        upstreamCalls += 1;
        return new Response(body, {
          headers: { "content-type": "text/event-stream" },
          status,
        });
      },
      hostname: "127.0.0.1",
      port: 0,
    });
    const file = join(
      mkdtempSync(join(tmpdir(), "replay-")),
      "recordings.jsonl"
    );
    const proxy = replayProxy(
      file,
      "record",
      `http://127.0.0.1:${upstream.port}`
    );
    const words = [{ content: "Hi", role: "user" }];
    // biome-ignore lint/performance/noAwaitInLoops: one upstream at a time
    expect(await (await ask(proxy.url, words)).text()).toBe(body);
    await (await ask(proxy.url, words)).text();
    proxy.stop();
    upstream.stop(true);
    expect(upstreamCalls).toBe(2);
  }
});

test("two tool answers that differ only outside reminders have different fingerprints", () => {
  const answered = (text: string) =>
    fingerprintOf(
      "POST",
      "/v1/messages",
      JSON.stringify({
        messages: [
          {
            content: [
              {
                content: `<system-reminder>r</system-reminder>${text}`,
                tool_use_id: "t1",
                type: "tool_result",
              },
            ],
            role: "user",
          },
        ],
        model: "m",
      })
    );
  expect(answered("Ana is in Lyon")).not.toBe(answered("Ana is in Porto"));
});

test("a REST read is replayed by its method, path and query, its content type kept", async () => {
  const upstream = Bun.serve({
    fetch: (req) => Response.json({ path: new URL(req.url).search }),
    hostname: "127.0.0.1",
    port: 0,
  });
  const file = join(mkdtempSync(join(tmpdir(), "replay-")), "recordings.jsonl");
  const record = replayProxy(
    file,
    "record",
    `http://127.0.0.1:${upstream.port}`
  );
  await fetch(`${record.url}/search?q=ana`);
  record.stop();
  upstream.stop(true);
  const replay = replayProxy(file, "replay", "http://127.0.0.1:9");
  const hit = await fetch(`${replay.url}/search?q=ana`);
  expect(hit.headers.get("content-type")).toContain("application/json");
  expect(await hit.json()).toEqual({ path: "?q=ana" });
  expect((await fetch(`${replay.url}/search?q=bo`)).status).toBe(400);
  replay.stop();
});

const LIFE_TOOLS = [
  { name: "mcp__desk__set_assignment_wake_conditions" },
  { name: "mcp__life_connector__search" },
];
test("Life's servers' instructions count in a fingerprint, in the system text or a reminder; the rest of Claude Code's text does not", () => {
  const section = (reads: string, other = "Other server's words.") =>
    `# MCP Server Instructions\n\nThe following MCP servers have provided instructions:\n\n## desk\nThe door.\n\n## life_connector\n${reads}\nCite ids\n\n## zz_other\n${other}\n\nClaude Code's closing words.`;
  const inSystem = (
    reads: string,
    own = "You are Claude Code.",
    other?: string
  ) =>
    fingerprintOf(
      "POST",
      "/v1/messages",
      JSON.stringify({
        messages: [{ content: "Where does Ana live?", role: "user" }],
        system: [{ text: `${own}\n\n${section(reads, other)}`, type: "text" }],
        tools: LIFE_TOOLS,
      })
    );
  const base = inSystem("Life is a memory.");
  expect(inSystem("Life is a memory, changed.")).not.toBe(base);
  expect(inSystem("Life is a memory.", "You are Claude Code, updated.")).toBe(
    base
  );
  expect(
    inSystem("Life is a memory.", undefined, "Other words, changed.")
  ).toBe(base);
  const inReminder = (reads: string) =>
    fingerprintOf(
      "POST",
      "/v1/messages",
      JSON.stringify({
        messages: [
          {
            content: [
              {
                text: `<system-reminder>\n${section(reads)}\n</system-reminder>`,
                type: "text",
              },
              { text: "Where does Ana live?", type: "text" },
            ],
            role: "user",
          },
        ],
        tools: LIFE_TOOLS,
      })
    );
  expect(inReminder("Life is a memory.")).not.toBe(
    inReminder("Life is a memory, changed.")
  );
});

test("An ask's rules count in a fingerprint; Claude Code's own system text before them does not", () => {
  const withRules = (rules: string, own = "You are Claude Code.") =>
    fingerprintOf(
      "POST",
      "/v1/messages",
      JSON.stringify({
        messages: [{ content: "Where does Ana live?", role: "user" }],
        system: [
          { text: `${own}\n\n${RULES_HEADING}\n\n${rules}`, type: "text" },
        ],
        tools: LIFE_TOOLS,
      })
    );
  const base = withRules("You are Life's main session.");
  expect(withRules("You are Life's main session, changed.")).not.toBe(base);
  expect(
    withRules("You are Life's main session.", "You are Claude Code, updated.")
  ).toBe(base);
});
