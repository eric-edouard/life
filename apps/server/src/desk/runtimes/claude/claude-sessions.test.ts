import { describe, expect, it, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME } from "../../../core/platform";
import {
  claudeSpentSinceOf,
  isSessionOpen,
  readClaudeSessionState,
  replayProxyOf,
} from "./claude-sessions";

// Claude Code's host sessions: replay proxy loopback gating and session state detection.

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

test("readClaudeSessionState reports gone and idle", async () => {
  const missingRef = "00000000-0000-0000-0000-000000000000";
  expect(await isSessionOpen(missingRef)).toBe(false);
  expect(await readClaudeSessionState(missingRef)).toBe("gone");

  // Made-up Claude transcript under HOME/.claude/projects
  const claudeRef = "test-claude-made-up";
  const claudeDir = join(HOME, ".claude", "projects", "test-proj-made-up");
  try {
    mkdirSync(claudeDir, { recursive: true });
    writeFileSync(join(claudeDir, `${claudeRef}.jsonl`), "{}\n");
    expect(await readClaudeSessionState(claudeRef)).toBe("idle");
  } finally {
    rmSync(claudeDir, { force: true, recursive: true });
  }
});

describe("claudeSpentSinceOf", () => {
  /** A made-up answer line at `at` (`id`, spending `out`); `type`: another line's kind. */
  const line = ({
    at,
    id,
    out,
    type = "assistant",
  }: {
    at: string;
    id: string;
    out: number;
    type?: string;
  }): string =>
    `{"type":"${type}","timestamp":"2026-12-01T${at}Z","message":{"id":"${id}","usage":{"input_tokens":5,"cache_creation_input_tokens":10,"cache_read_input_tokens":100,"output_tokens":${out}}}}`;
  const lines = [
    line({ at: "09:00:00", id: "msg_old", out: 7 }),
    line({ at: "11:00:00", id: "msg_user", out: 999, type: "user" }),
    // One answer written as two lines (its thinking, then its tool call): its last line counts.
    line({ at: "11:01:00", id: "msg_a", out: 1 }),
    line({ at: "11:01:01", id: "msg_a", out: 20 }),
    line({ at: "11:02:00", id: "msg_b", out: 30 }),
    "not json",
  ];

  it("counts each answer after `since` once, across its content-block lines", () => {
    expect(claudeSpentSinceOf(lines, "2026-12-01T10:00:00Z")).toMatchObject({
      tokensCached: 200,
      tokensIn: 30,
      tokensOut: 50,
    });
    expect(claudeSpentSinceOf(lines, "")).toMatchObject({ tokensOut: 57 });
    expect(claudeSpentSinceOf(lines, "2026-12-02T00:00:00Z")).toBeUndefined();
  });
});
