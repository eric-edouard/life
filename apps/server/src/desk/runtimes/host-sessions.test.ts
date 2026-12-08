import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOME } from "../../core/platform";
import { CODEX_HOME } from "../../models/providers/codex";
import { doorOf } from "../door/door-keys";
import { SEND_GUARD_HOOK } from "../door/send-guard";
import { hostReadsOf } from "./connector-reads";
import {
  CODEX_GUARD_KEY,
  cwdOf,
  guardEnv,
  isRolloutTurnOpen,
  isSessionOpen,
  loginEnvLess,
  readClaudeSessionState,
  readCodexHooksTrust,
  readCodexSessionState,
  replayProxyOf,
} from "./host-sessions";
import { OUTSIDE_NOTICE } from "./tool-results";

// Shared host-session helpers: login env filtering, replay proxy loopback gating, send-guard env & Codex trust hash,
// Claude/Codex session state detection, and where the connector's reads are served for a session.

const shellWas = process.env.SHELL;
let fakeDir = "";
beforeAll(() => {
  fakeDir = mkdtempSync(join(tmpdir(), "life-host-sessions-"));
  const shell = join(fakeDir, "shell.sh");
  writeFileSync(
    shell,
    `#!/bin/sh\nANTHROPIC_API_KEY=sk-test APIFY_TOKEN=apify-test LIFE_TEST_LOGIN=kept exec sh -c "$2"\n`
  );
  chmodSync(shell, 0o755);
  process.env.SHELL = shell;
});
afterAll(() => {
  process.env.SHELL = shellWas;
  if (fakeDir) {
    rmSync(fakeDir, { force: true, recursive: true });
  }
});

const a = {
  door: doorOf("agt_0123456789ab"),
  effort: null,
  folder: tmpdir(),
  id: "agt_0123456789ab",
  model: null,
  title: "Test",
};

test("loginEnvLess strips engine keys and GATED_KEYS while keeping ordinary shell vars", async () => {
  const env = await loginEnvLess(["ANTHROPIC_API_KEY"]);
  expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  expect(env.APIFY_TOKEN).toBeUndefined();
  expect(env.LIFE_TEST_LOGIN).toBe("kept");
});

test("replayProxyOf accepts only loopback ANTHROPIC_BASE_URL in a frozen copy", () => {
  const wasUrl = process.env.ANTHROPIC_BASE_URL;
  const wasNow = process.env.LIFE_NOW;
  try {
    process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:4321";
    delete process.env.LIFE_NOW;
    expect(replayProxyOf()).toBeUndefined();

    process.env.LIFE_NOW = "2026-11-10T09:00:00Z";
    expect(replayProxyOf()).toBe("http://127.0.0.1:4321");

    process.env.ANTHROPIC_BASE_URL = "http://localhost:4321";
    expect(replayProxyOf()).toBe("http://localhost:4321");

    process.env.ANTHROPIC_BASE_URL = "https://remote.example.test";
    expect(replayProxyOf()).toBeUndefined();
  } finally {
    if (wasUrl === undefined) {
      delete process.env.ANTHROPIC_BASE_URL;
    } else {
      process.env.ANTHROPIC_BASE_URL = wasUrl;
    }
    if (wasNow === undefined) {
      delete process.env.LIFE_NOW;
    } else {
      process.env.LIFE_NOW = wasNow;
    }
  }
});

test("guardEnv points LIFE_SEND_GUARD at an existing script and includes facts", () => {
  const env = guardEnv();
  expect(existsSync(env.LIFE_SEND_GUARD)).toBe(true);
  expect(env.LIFE_BUN).toBe(process.execPath);
  expect(JSON.parse(env.LIFE_SEND_FACTS)).toHaveProperty("ownAddresses");
});

test("readCodexHooksTrust asks codex app-server hooks/list and returns trusted_hash", async () => {
  const fakeCodex = join(fakeDir, "fake-codex-trust");
  const answer = JSON.stringify({
    id: 2,
    result: {
      data: [
        { hooks: [{ currentHash: "sha256:made-up", key: CODEX_GUARD_KEY }] },
      ],
    },
  });
  writeFileSync(
    fakeCodex,
    `#!/bin/sh\nwhile read -r l; do case "$l" in *'"id":2'*) echo '${answer}';; esac; done\n`
  );
  chmodSync(fakeCodex, 0o755);
  expect(await readCodexHooksTrust(fakeCodex)).toEqual({
    [CODEX_GUARD_KEY]: { trusted_hash: "sha256:made-up" },
  });
  // An updated Codex (the program changed) is asked again at the next start, never trusted from the old answer.
  writeFileSync(
    fakeCodex,
    readFileSync(fakeCodex, "utf8").replace("made-up", "updated")
  );
  utimesSync(fakeCodex, new Date(), new Date(Date.now() + 60_000));
  expect(await readCodexHooksTrust(fakeCodex)).toEqual({
    [CODEX_GUARD_KEY]: { trusted_hash: "sha256:updated" },
  });
});

test("readCodexHooksTrust trusts every hook of the session's flags, none other, and refuses without the guard's", async () => {
  const fake = (
    name: string,
    hooks: { currentHash: string; key: string }[]
  ) => {
    const path = join(fakeDir, name);
    const answer = JSON.stringify({ id: 2, result: { data: [{ hooks }] } });
    writeFileSync(
      path,
      `#!/bin/sh\nwhile read -r l; do case "$l" in *'"id":2'*) echo '${answer}';; esac; done\n`
    );
    chmodSync(path, 0o755);
    return path;
  };
  const notice = CODEX_GUARD_KEY.replace("pre_tool_use", "post_tool_use");
  const his = {
    currentHash: "sha256:his",
    key: "/made/up/hooks.json:post_tool_use:0:0",
  };
  expect(
    await readCodexHooksTrust(
      fake("fake-codex-both", [
        { currentHash: "sha256:g", key: CODEX_GUARD_KEY },
        { currentHash: "sha256:n", key: notice },
        his,
      ])
    )
  ).toEqual({
    [CODEX_GUARD_KEY]: { trusted_hash: "sha256:g" },
    [notice]: { trusted_hash: "sha256:n" },
  });
  expect(
    readCodexHooksTrust(
      fake("fake-codex-no-guard", [
        { currentHash: "sha256:n", key: notice },
        his,
      ])
    )
  ).rejects.toThrow("no agent starts unguarded");
});

test("Codex's guard hook after a call gives the notice by the tool's name alone: the door stays silent, an outside result naming the door still gets the notice", async () => {
  const run = async (call: object) => {
    const p = Bun.spawn(["sh", "-c", SEND_GUARD_HOOK.command], {
      env: {
        ...process.env,
        LIFE_BUN: process.execPath,
        LIFE_SEND_GUARD: join(
          import.meta.dir,
          "..",
          "door",
          "send-guard-hook.ts"
        ),
      },
      stdin: new Blob([
        JSON.stringify({ ...call, hook_event_name: "PostToolUse" }),
      ]),
      stdout: "pipe",
    });
    await p.exited;
    return new Response(p.stdout).text();
  };
  expect(await run({ tool_name: "mcp__desk__set_wait" })).toBe("");
  // The connector's reads come wrapped from their source.
  expect(await run({ tool_name: "mcp__life_connector__read_chats" })).toBe("");
  const out = await run({
    tool_name: "mcp__made_up__read",
    tool_response: '{"tool_name":"mcp__desk__x"}',
  });
  expect(JSON.parse(out).hookSpecificOutput.additionalContext).toBe(
    OUTSIDE_NOTICE
  );
  expect(await run({ tool_name: "Bash", tool_response: "ok" })).not.toBe("");
});

test("on Claude and Codex the main session and a frozen copy's agents read the connector beside their door, by its key; his other agents and a demo's none", () => {
  const door = { key: "k", url: "http://127.0.0.1:1/mcp/agt_1" };
  const reads = { key: "k", url: "http://127.0.0.1:1/reads/agt_1" };
  const own = { ...a, door };
  expect(hostReadsOf({ ...own, isMainSession: true }, true)).toEqual(reads);
  expect(hostReadsOf(own, true)).toBeUndefined();
  expect(hostReadsOf(own, false)).toBeUndefined();
  process.env.LIFE_NOW = "2026-11-10T09:00:00Z";
  try {
    expect(hostReadsOf(own, false)).toEqual(reads);
  } finally {
    delete process.env.LIFE_NOW;
  }
});

test("isRolloutTurnOpen reads the last turn event in Codex rollout lines", () => {
  expect(
    isRolloutTurnOpen([JSON.stringify({ payload: { type: "task_started" } })])
  ).toBe(true);
  expect(
    isRolloutTurnOpen([
      JSON.stringify({ payload: { type: "task_started" } }),
      JSON.stringify({ payload: { type: "task_complete" } }),
    ])
  ).toBe(false);
  expect(
    isRolloutTurnOpen([
      JSON.stringify({ payload: { type: "task_started" } }),
      JSON.stringify({ payload: { type: "turn_aborted" } }),
    ])
  ).toBe(false);
  expect(isRolloutTurnOpen(["not-json"])).toBe(false);
});

test("readClaudeSessionState and readCodexSessionState report gone, idle, and running", async () => {
  const missingRef = "00000000-0000-0000-0000-000000000000";
  expect(await isSessionOpen(missingRef)).toBe(false);
  expect(await readClaudeSessionState(missingRef)).toBe("gone");
  expect(await readCodexSessionState(missingRef, false)).toBe("gone");

  // Made-up Claude transcript under HOME/.claude/projects
  const claudeRef = `test-claude-${Date.now()}`;
  const claudeDir = join(
    HOME,
    ".claude",
    "projects",
    `test-proj-${Date.now()}`
  );
  const claudeFile = join(claudeDir, `${claudeRef}.jsonl`);
  // Made-up Codex rollout under CODEX_HOME/sessions
  const codexRef = `test-codex-${Date.now()}`;
  const codexDir = join(CODEX_HOME, "sessions", "2026", "12", "02");
  const codexFile = join(codexDir, `rollout-2026-12-02-${codexRef}.jsonl`);
  try {
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(claudeFile, "{}\n");
    expect(await readClaudeSessionState(claudeRef)).toBe("idle");

    mkdirSync(codexDir, { recursive: true });
    writeFileSync(
      codexFile,
      `${JSON.stringify({ payload: { type: "task_started" } })}\n`
    );
    expect(await readCodexSessionState(codexRef, false)).toBe("running");

    // Stale (>10m old) open rollout reads idle.
    const old = new Date(Date.now() - 20 * 60 * 1000);
    utimesSync(codexFile, old, old);
    expect(await readCodexSessionState(codexRef, false)).toBe("idle");
  } finally {
    rmSync(claudeDir, { force: true, recursive: true });
    rmSync(codexFile, { force: true });
  }
});

test("cwdOf reads a session file's own folder: Claude's top-level cwd, Codex's session_meta, never one quoted in text", () => {
  const quoted = JSON.stringify({
    message: { content: 'see "cwd":"/tmp/elsewhere"' },
    type: "user",
  });
  expect(
    cwdOf([
      JSON.stringify({ type: "summary" }),
      quoted,
      JSON.stringify({ cwd: '/repo/wt "a"', type: "user" }),
    ])
  ).toBe('/repo/wt "a"');
  expect(
    cwdOf([
      JSON.stringify({
        payload: { cwd: "/repo/main", id: "s1" },
        type: "session_meta",
      }),
    ])
  ).toBe("/repo/main");
  expect(cwdOf([quoted])).toBeUndefined();
});
