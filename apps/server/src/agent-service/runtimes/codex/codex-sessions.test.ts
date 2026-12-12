import { afterAll, beforeAll, describe, expect, it, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODEX_HOME } from "../../../models/runtime-auth";
import { SEND_GUARD_HOOK } from "../send-guard";
import { OUTSIDE_NOTICE } from "../tool-results";

import {
  CODEX_GUARD_KEY,
  codexSpentSinceOf,
  isRolloutTurnOpen,
  mainCodexHome,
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

test("Codex's guard hook after a call gives the notice by the tool's name alone: the agent tool server stays silent, an outside result naming the agent tool server still gets the notice", async () => {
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
  expect(
    await run({ tool_name: "mcp__desk__set_assignment_wake_conditions" })
  ).toBe("");
  // The connector's reads come wrapped from their source.
  expect(
    await run({ tool_name: "mcp__life_connector__read_chat_history" })
  ).toBe("");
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
    isRolloutTurnOpen(
      [
        JSON.stringify({ payload: { type: "task_started" } }),
        JSON.stringify({ payload: { type: "task_complete" } }),
      ].reverse()
    )
  ).toBe(false);
  expect(
    isRolloutTurnOpen(
      [
        JSON.stringify({ payload: { type: "task_started" } }),
        JSON.stringify({ payload: { type: "turn_aborted" } }),
      ].reverse()
    )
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

describe("codexSpentSinceOf", () => {
  /** A made-up `token_count` line at `at`: the thread's total then (`input` with `cached` of it, `out`). */
  const count = (at: string, totals: string): string =>
    `{"type":"event_msg","timestamp":"2026-12-01T${at}Z","payload":{"type":"token_count","info":${totals}}}`;
  const lines = [
    count(
      "09:00:00",
      '{"total_token_usage":{"input_tokens":1000,"cached_input_tokens":800,"output_tokens":50}}'
    ),
    count("10:30:00", "null"),
    count(
      "11:00:00",
      '{"total_token_usage":{"input_tokens":1500,"cached_input_tokens":1100,"output_tokens":80}}'
    ),
    count(
      "11:05:00",
      '{"total_token_usage":{"input_tokens":2500,"cached_input_tokens":1900,"output_tokens":120}}'
    ),
    "not json",
  ].reverse();

  it("is the thread's last total less its total at `since`", () => {
    // Input includes cached reads: 1500 in, 1100 of them cached, 70 out since 10:00.
    expect(codexSpentSinceOf(lines, "2026-12-01T10:00:00Z")).toMatchObject({
      tokensCached: 1100,
      tokensIn: 400,
      tokensOut: 70,
    });
    expect(codexSpentSinceOf(lines, "")).toMatchObject({ tokensOut: 120 });
    expect(codexSpentSinceOf(lines, "2026-12-02T00:00:00Z")).toBeUndefined();
  });
});

describe("codex parity", () => {
  it("the main home shares refreshed auth and excludes personal instructions", async () => {
    const home = join(fakeDir, "codex-home");

    const own = join(fakeDir, "personal");
    await mkdir(join(own, "sessions"), { recursive: true });
    await Promise.all(
      ["auth.json", "AGENTS.md", "config.toml"].map((name) =>
        writeFile(join(own, name), "fake login")
      )
    );
    await mainCodexHome(own, home);
    expect(await readFile(join(home, "auth.json"), "utf8")).toBe("fake login");
    await writeFile(join(own, "replacement"), "refreshed");
    await rename(join(own, "replacement"), join(own, "auth.json"));
    expect(
      await readFile(join(await mainCodexHome(own, home), "auth.json"), "utf8")
    ).toBe("refreshed");
    expect(
      await Promise.all(
        ["AGENTS.md", "config.toml"].map((name) =>
          Bun.file(join(home, name)).exists()
        )
      )
    ).toStrictEqual([false, false]);
  });

  it("codex-recovery-tail: recent state and spend stop before older history", () => {
    const recent: () => Generator<string> =
      function* recent(): Generator<string> {
        yield "not json";
        yield '{"payload":{"type":"task_complete"}}';
        yield '{"timestamp":"2026-12-01T12:00:00Z","payload":{"info":{"total_token_usage":{"output_tokens":9}}}}';
        yield '{"timestamp":"2026-12-01T11:00:00Z","payload":{"info":{"total_token_usage":{"output_tokens":2}}}}';
        throw new Error("read past the boundary");
      };
    expect(isRolloutTurnOpen(recent())).toBe(false);
    expect(codexSpentSinceOf(recent(), "2026-12-01T11:00:00Z")).toMatchObject({
      tokensOut: 7,
    });
  });
});
