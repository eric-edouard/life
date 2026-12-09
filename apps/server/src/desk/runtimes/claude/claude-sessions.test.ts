import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME } from "../../../core/platform";
import {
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
