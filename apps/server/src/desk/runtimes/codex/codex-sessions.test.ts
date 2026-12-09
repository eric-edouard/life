import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODEX_HOME } from "../../../models/providers/codex";
import { SEND_GUARD_HOOK } from "../send-guard";
import { OUTSIDE_NOTICE } from "../tool-results";
import {
  CODEX_GUARD_KEY,
  isRolloutTurnOpen,
  readCodexHooksTrust,
  readCodexSessionState,
} from "./codex-sessions";

// Codex's host sessions: the trust hash its app server gives Life's hooks, the guard hook after a call, and its rollouts' state.

let fakeDir = "";
beforeAll(() => {
  fakeDir = mkdtempSync(join(tmpdir(), "life-codex-sessions-"));
});
afterAll(() => {
  if (fakeDir) {
    rmSync(fakeDir, { force: true, recursive: true });
  }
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
  // A later mtime, as an update leaves.
  utimesSync(fakeCodex, new Date(), new Date("2099-01-01T00:00:00Z"));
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
        LIFE_SEND_GUARD: join(import.meta.dir, "..", "send-guard-hook.ts"),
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

test("readCodexSessionState reports gone, running, and idle once stale", async () => {
  const missingRef = "00000000-0000-0000-0000-000000000000";
  expect(await readCodexSessionState(missingRef, false)).toBe("gone");
  // Made-up Codex rollout under CODEX_HOME/sessions
  const codexRef = "test-codex-made-up";
  const codexDir = join(CODEX_HOME, "sessions", "2026", "12", "02");
  const codexFile = join(codexDir, `rollout-2026-12-02-${codexRef}.jsonl`);
  try {
    mkdirSync(codexDir, { recursive: true });
    writeFileSync(
      codexFile,
      `${JSON.stringify({ payload: { type: "task_started" } })}\n`
    );
    expect(await readCodexSessionState(codexRef, false)).toBe("running");

    // Stale (>10m old) open rollout reads idle.
    const old = new Date("2020-01-01T00:00:00Z");
    utimesSync(codexFile, old, old);
    expect(await readCodexSessionState(codexRef, false)).toBe("idle");
  } finally {
    rmSync(codexFile, { force: true });
  }
});
