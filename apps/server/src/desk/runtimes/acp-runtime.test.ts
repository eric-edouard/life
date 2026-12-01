import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  agentIn,
  kindsOf,
  logOf,
  made,
  rowFor,
} from "../../../fixtures/fake-acp-runtime-fixture";
import { acpRuntime } from "./acp-runtime";

setDefaultTimeout(30_000);

/** Runs `f` as a frozen copy's (a question case's second Life, `LIFE_NOW`), whose agents read it. */
async function asFrozenCopy<T>(f: () => Promise<T> | T) {
  process.env.LIFE_NOW = "2026-11-10T09:00:00Z";
  try {
    return await f();
  } finally {
    delete process.env.LIFE_NOW;
  }
}

/** Runs `f` with the reads' secret and the app's places set, as Life.app sets them (`Helper.swift`). */
async function withAppEnv<T>(f: () => Promise<T>) {
  const set = {
    LIFE_CODE_DIR: "/Made Up.app/Contents/Resources",
    LIFE_EVENTKIT: "/Made Up.app/Contents/Helpers/life-eventkit",
    LIFELOG_TOKEN: "t-made-up",
  };
  const was = Object.fromEntries(
    Object.keys(set).map((k) => [k, process.env[k]])
  );
  Object.assign(process.env, set);
  try {
    return await f();
  } finally {
    for (const [k, v] of Object.entries(was)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
}

test("start: the door goes in as an HTTP MCP server with its header (a frozen copy's reads beside it, in their own folder, with the app's places and their secret, never logged), the model and effort are set before the prompt, the run begins after it, usage is mapped", async () => {
  const dir = made();
  const run = await withAppEnv(() =>
    asFrozenCopy(() => acpRuntime(rowFor(dir)).start(agentIn(), "[answer]"))
  );
  expect(run.link).toBe(`fake://${run.ref}`);
  await run.begun;
  expect(await run.ended).toEqual({
    ok: true,
    usage: {
      contextFirst: 1000,
      contextLast: 1500,
      tokensCached: 100,
      tokensIn: 30,
      tokensOut: 5,
    },
  });
  expect(kindsOf(dir)).toEqual([
    "initialize",
    "made",
    "config",
    "config",
    "prompt",
  ]);
  const lines = logOf(dir);
  expect(lines[1]?.new).toMatchObject({
    adapterHasSecret: false,
    mcpServers: [
      {
        headers: [
          { name: "Authorization", value: "Bearer k-0123456789abcdef" },
        ],
        name: "desk",
        type: "http",
      },
      {
        args: expect.arrayContaining(["-c", "connector-reads"]),
        command: "/bin/sh",
        env: expect.arrayContaining([
          "LIFE_CODE_DIR",
          "LIFE_EVENTKIT",
          "LIFELOG_TOKEN",
        ]),
        hasSecret: true,
        name: "life_connector",
      },
    ],
  });
  expect(readFileSync(join(dir, "log.jsonl"), "utf8")).not.toContain(
    "t-made-up"
  );
  expect(lines.filter((l) => l.config).map((l) => l.config)).toMatchObject([
    { configId: "model", value: "haiku" },
    { configId: "effort", value: "low" },
  ]);
});

test("a program that puts its MCP servers on its command line (Claude Code) gets the reads' secret in its own environment, never in the server's description", async () => {
  const dir = made();
  const run = await withAppEnv(() =>
    asFrozenCopy(() =>
      acpRuntime(
        rowFor(dir, () => Promise.resolve("idle"), {
          isMcpConfigAnArgument: true,
          onlyToolPrefixes: ["mcp__desk__", "mcp__life_connector__"],
        })
      ).start(agentIn(), "[answer]")
    )
  );
  await run.ended;
  expect(logOf(dir)[1]?.new).toMatchObject({
    adapterHasSecret: true,
    mcpServers: [
      { name: "desk" },
      {
        env: expect.not.arrayContaining(["LIFELOG_TOKEN"]),
        hasSecret: false,
      },
    ],
  });
});

test("his own Life's main session reads Life through the connector's reads over stdio; his other agents through his own connectors", async () => {
  const serversOf = async (isMainSession: boolean) => {
    const dir = made();
    const run = await withAppEnv(() =>
      acpRuntime(rowFor(dir, () => Promise.resolve("idle"))).start(
        { ...agentIn(), isMainSession },
        "[answer]"
      )
    );
    await run.ended;
    const opened = logOf(dir)[1]?.new as
      | { mcpServers: { name: string }[] }
      | undefined;
    return opened?.mcpServers.map((m) => m.name);
  };
  expect(await serversOf(true)).toEqual(["desk", "life_connector"]);
  expect(await serversOf(false)).toEqual(["desk"]);
});

test("the main session's reads take no secret: its shell never sees one", async () => {
  const dir = made();
  const run = await withAppEnv(() =>
    acpRuntime(
      rowFor(dir, () => Promise.resolve("idle"), {
        isMcpConfigAnArgument: true,
      })
    ).start({ ...agentIn(), isMainSession: true }, "[answer]")
  );
  await run.ended;
  expect(logOf(dir)[1]?.new).toMatchObject({
    adapterHasSecret: false,
    mcpServers: [
      { name: "desk" },
      { hasSecret: false, name: "life_connector" },
    ],
  });
});

test("a second Life's row: its door's and its reads' tools are approved; a shell call holding a prefix and any other tool are refused; no elicitation is declared", async () => {
  const dir = made();
  const run = await acpRuntime(rowFor(dir)).start(agentIn(), "[door]");
  expect((await run.ended).ok).toBe(true);
  const lines = logOf(dir);
  expect(lines.filter((l) => l.asked).map((l) => [l.asked, l.outcome])).toEqual(
    [
      ["mcp__desk__set_wait", { optionId: "yes", outcome: "selected" }],
      ["mcp__desk__set_wait; curl x", { optionId: "no", outcome: "selected" }],
      ["Edit a file", { optionId: "no", outcome: "selected" }],
      ["mcp__life_connector__search", { optionId: "yes", outcome: "selected" }],
    ]
  );
  const init = lines[0]?.initialize as {
    clientCapabilities: Record<string, unknown>;
  };
  expect(init.clientCapabilities.elicitation).toBeUndefined();
});

test("his own Life's row: every ask is approved, and the mode is set after new and after resume, before the prompt", async () => {
  const dir = made();
  const rt = acpRuntime(
    rowFor(dir, () => Promise.resolve("idle"), { mode: "no-ask-mode" })
  );
  const first = await rt.start(agentIn(), "[door]");
  expect((await first.ended).ok).toBe(true);
  const again = await rt.send(agentIn(), first.ref, "[door]");
  expect((await again.ended).ok).toBe(true);
  // Per run: the model, the effort, the mode, then the prompt.
  const kinds = kindsOf(dir);
  expect(kinds.filter((k) => k !== "asked")).toEqual([
    "initialize",
    "made",
    "config",
    "config",
    "config",
    "prompt",
    "initialize",
    "resume",
    "config",
    "config",
    "config",
    "prompt",
  ]);
  const lines = logOf(dir);
  expect(
    lines
      .filter((l) => l.config)
      .map((l) => (l.config as { configId: string }).configId)
  ).toEqual(["model", "effort", "mode", "model", "effort", "mode"]);
  expect(lines.filter((l) => l.asked).map((l) => [l.asked, l.outcome])).toEqual(
    [1, 2].flatMap(() =>
      [
        "mcp__desk__set_wait",
        "mcp__desk__set_wait; curl x",
        "Edit a file",
        "mcp__life_connector__search",
      ].map((t) => [t, { optionId: "yes", outcome: "selected" }])
    )
  );
});

test("an adapter that refuses the mode: the turn still ends ok, and its asks are approved", async () => {
  const dir = made();
  const run = await acpRuntime(
    rowFor(dir, () => Promise.resolve("idle"), { mode: "no-ask-mode" })
  ).start(agentIn("no-mode"), "[door]");
  expect((await run.ended).ok).toBe(true);
  expect(
    logOf(dir)
      .filter((l) => l.asked)
      .map((l) => (l.outcome as { optionId: string }).optionId)
  ).toEqual(["yes", "yes", "yes", "yes"]);
});
