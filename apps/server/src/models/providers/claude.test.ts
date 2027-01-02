import { describe, expect, it, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { setSettings, settings } from "../../core/settings";
import { claude, claudeEnvOf, claudeQuotaOf } from "./claude";

const NOW = new Date("2026-12-10T12:00:00Z");
const reply = (result: string, fields = {}) =>
  JSON.stringify({
    local_command: "usage",
    num_turns: 0,
    result,
    total_cost_usd: 0,
    ...fields,
  });

test("claude-quota-reserve-stops-heavy-work: usage reads the fullest subscription window, not a model-specific allowance", () => {
  expect(
    claudeQuotaOf(
      reply(
        [
          "Current session: 24% used · resets Dec 10 at 1:30pm (UTC)",
          "Current week (all models): 81% used · day 1 of 7 · resets Dec 16 at 12pm (UTC)",
          "Current week (Fable): 99% used · resets Dec 16 at 12pm (UTC)",
        ].join("\n")
      ),
      NOW
    )
  ).toEqual({ resetsAt: "2026-12-16T12:00:00.000Z", used: 81 });
});

test("Claude usage refuses model replies, cost, missing limits and malformed JSON", () => {
  for (const text of [
    "not json",
    reply("no plan limits"),
    reply("Current week (all models): 90% used · resets Feb 31 at 12pm (UTC)"),
    reply("", { num_turns: 1 }),
    reply("", { total_cost_usd: 1 }),
  ]) {
    expect(claudeQuotaOf(text, NOW)).toBeUndefined();
  }
});

test("Claude usage reads midnight, noon and a weekly reset across New Year", () => {
  expect(
    claudeQuotaOf(
      reply("Current week (all models): 75% used · resets Jan 2 at 12am (UTC)"),
      new Date("2026-12-30T12:00:00Z")
    )
  ).toEqual({ resetsAt: "2027-01-02T00:00:00.000Z", used: 75 });
});

test("an expired December quota window is not held for another year in January", () => {
  expect(
    claudeQuotaOf(
      reply(
        "Current week (all models): 99% used · resets Dec 31 at 12pm (UTC)"
      ),
      new Date("2027-01-01T12:00:00Z")
    )
  ).toBeUndefined();
});

const LOGIN_DIR = "/tmp/claude-b";

/**
 * The `CLAUDE_CONFIG_DIR` each of the provider's three runs (a call, its quota, its sign-in check) starts `claude` with,
 * by a fake `claude` first on PATH.
 */
const readConfigDirs = async (): Promise<string[]> => {
  const bin = await mkdtemp(join(tmpdir(), "life-claude-"));
  await writeFile(
    join(bin, "claude"),
    `#!/bin/sh\necho "\${CLAUDE_CONFIG_DIR:-default}" >> ${bin}/dirs.log\necho '{"is_error":false,"loggedIn":true,"result":""}'\n`,
    { mode: 0o755 }
  );
  const path = Bun.env.PATH;
  Bun.env.PATH = `${bin}:${path}`;
  try {
    // One line each, the same when the login is set: their order doesn't matter.
    await Promise.all([
      claude.ask({
        dir: bin,
        images: [],
        input: {},
        llm: { engine: "claude", model: "m" },
        system: "s",
      }),
      claude.quota?.(),
      claude.check?.(),
    ]);
    return (await readFile(join(bin, "dirs.log"), "utf8")).trim().split("\n");
  } finally {
    Bun.env.PATH = path;
    await rm(bin, { force: true, recursive: true });
  }
};

test("claudeEnvOf disables Claude Code non-essential traffic, cloud MCP servers, and IDE auto-connect on all platforms", () => {
  expect(claudeEnvOf()).toMatchObject({
    CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  });
  expect(claudeEnvOf(LOGIN_DIR)).toMatchObject({
    CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CONFIG_DIR: LOGIN_DIR,
    ENABLE_CLAUDEAI_MCP_SERVERS: "false",
  });
});

describe("the claude provider's login", () => {
  it("claude-provider-uses-configured-login: Life's own claude calls, quota and check run on the agent service's Claude login, else the default", async (): Promise<void> => {
    const was = settings().agentService;
    try {
      expect(await readConfigDirs()).toStrictEqual([
        "default",
        "default",
        "default",
      ]);
      setSettings({
        agentService: {
          ...was,
          claudeLogin: { configDir: LOGIN_DIR, email: "sam@example.com" },
        },
      });
      expect(await readConfigDirs()).toStrictEqual([
        LOGIN_DIR,
        LOGIN_DIR,
        LOGIN_DIR,
      ]);
    } finally {
      setSettings({ agentService: was ?? {} });
    }
  });
});

test.each([
  [`echo '{"loggedIn":true,"authMethod":"claude.ai"}'`, true, undefined],
  [`echo '{"loggedIn":false}'; exit 1`, false, undefined],
  // Regression (#4994): a crash or words that aren't its answer read as signed out, and told him so.
  ["exit 1", false, true],
  ["echo 'Segmentation fault'; exit 139", false, true],
  ["kill -9 $$", false, true],
] as const)(
  "claude-unread-is-not-signed-out: `%s` is signed in %p, unread %p",
  async (script, signedIn, isUnread) => {
    const bin = await mkdtemp(join(tmpdir(), "life-claude-"));
    await writeFile(join(bin, "claude"), `#!/bin/sh\n${script}\n`, {
      mode: 0o755,
    });
    const path = Bun.env.PATH;
    Bun.env.PATH = `${bin}:${path}`;
    try {
      const check = await claude.check?.();
      expect([check?.signedIn, check?.isUnread]).toEqual([signedIn, isUnread]);
    } finally {
      Bun.env.PATH = path;
      await rm(bin, { force: true, recursive: true });
    }
  }
);
