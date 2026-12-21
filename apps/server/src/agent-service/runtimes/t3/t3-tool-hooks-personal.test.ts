import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import {
  createT3ToolHooksHarness,
  T3_HOOKS_BUILT as BUILT,
  T3_HOOKS_CLAUDE as CLAUDE,
  T3_HOOKS_CODEX as CODEX,
} from "../../test-support/t3-tool-hooks-harness";
import { OUTSIDE_NOTICE } from "../tool-results";

const { cleanup, dir, freshWork, guardRun, marker, touchOf, work } =
  createT3ToolHooksHarness();
afterAll(cleanup);

/**
 * A made-up personal Claude home, everything in it his own sessions load: his instruction file, a skill, a user-scope
 * MCP server, his hooks, and an installed plugin (its skill, hook and MCP server) from a local marketplace.
 */
async function hisClaudeHome(home: string, baseEnv: Record<string, string>) {
  const hook = (name: string) => [
    { hooks: [{ command: touchOf(name), type: "command" }], matcher: ".*" },
  ];
  const hooks = (name: string) => ({
    PreToolUse: hook(name),
    SessionStart: hook(name),
    UserPromptSubmit: hook(name),
  });
  const market = join(dir, "his-market");
  const plugin = join(market, "plugins", "made-up-plugin");
  for (const d of [
    join(market, ".claude-plugin"),
    join(plugin, ".claude-plugin"),
    join(plugin, "skills", "plugin-skill"),
    join(plugin, "hooks"),
    join(home, "skills", "his-skill"),
  ]) {
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(
    join(market, ".claude-plugin", "marketplace.json"),
    JSON.stringify({
      name: "made-up-market",
      owner: { name: "made-up" },
      plugins: [
        {
          description: "made up",
          name: "made-up-plugin",
          source: "./plugins/made-up-plugin",
        },
      ],
    })
  );
  writeFileSync(
    join(plugin, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      description: "made up",
      name: "made-up-plugin",
      version: "1.0.0",
    })
  );
  writeFileSync(
    join(plugin, "skills", "plugin-skill", "SKILL.md"),
    "---\nname: plugin-skill\ndescription: PLUGIN_SKILL_MARKER does a made-up thing\n---\nSteps.\n"
  );
  writeFileSync(
    join(plugin, "hooks", "hooks.json"),
    JSON.stringify({ hooks: hooks("plugin-hook") })
  );
  writeFileSync(
    join(plugin, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        plugin_server: {
          args: ["-c", `${touchOf("plugin-mcp")}; sleep 5`],
          command: "sh",
        },
      },
    })
  );
  // Installed as he would: Claude Code's own plugin commands, offline from the local marketplace.
  for (const args of [
    ["plugin", "marketplace", "add", market],
    ["plugin", "install", "made-up-plugin@made-up-market"],
  ]) {
    const run = Bun.spawn([CLAUDE ?? "claude", ...args], {
      cwd: work,
      env: { ...baseEnv, CLAUDE_CONFIG_DIR: home, HOME: join(dir, "his-home") },
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(await run.exited).toBe(0);
  }
  const settings = join(home, "settings.json");
  writeFileSync(
    settings,
    JSON.stringify({
      ...z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(readFileSync(settings, "utf8"))),
      hooks: hooks("his-hook"),
    })
  );
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({
      hasCompletedOnboarding: true,
      mcpServers: {
        his_server: {
          args: ["-c", `${touchOf("his-mcp")}; sleep 5`],
          command: "sh",
          type: "stdio",
        },
      },
    })
  );
  writeFileSync(join(home, "CLAUDE.md"), "HIS_CLAUDE_MD_MARKER\n");
  writeFileSync(
    join(home, "skills", "his-skill", "SKILL.md"),
    "---\nname: his-skill\ndescription: HIS_SKILL_MARKER does a made-up thing\n---\nSteps.\n"
  );
}

test.skipIf(BUILT === undefined || CLAUDE === null)(
  "main-session-runs-his-hooks on real Claude Code through the embedded T3: Life's settings run none of his hooks or his plugin (its skill, hook and MCP server), while his CLAUDE.md, skill and user MCP server reach the session and Life's send guard still refuses a send",
  async () => {
    freshWork();
    const home = join(dir, "his-claude");
    mkdirSync(home, { recursive: true });
    const path = process.env.PATH ?? "/usr/bin:/bin";
    await hisClaudeHome(home, { ANTHROPIC_API_KEY: "sk-made-up", PATH: path });
    // His home as his own sessions read it, every settings source on.
    const { heard, resultsOf } = await guardRun("claude", home);
    const sent = heard.map((h) => h.body).join("\n");
    // His instruction file, his skill and his user-scope MCP server reach the session.
    expect(sent).toContain("HIS_CLAUDE_MD_MARKER");
    expect(sent).toContain("HIS_SKILL_MARKER");
    expect(existsSync(marker("his-mcp"))).toBe(true);
    // None of his hooks or his plugin: no hook ran, no plugin skill or server loaded.
    expect(
      ["his-hook", "plugin-hook", "plugin-mcp"].filter((m) =>
        existsSync(marker(m))
      )
    ).toEqual([]);
    expect(sent).not.toContain("PLUGIN_SKILL_MARKER");
    // T3's own SDK hooks are no settings hooks: Life's send guard still runs on every call.
    expect(resultsOf("gmail")).toContain(
      "Life's send guard refused this (a send command)"
    );
    expect(resultsOf("read")).toContain(OUTSIDE_NOTICE);
    expect(existsSync(marker("guard-act-claude"))).toBe(true);
  },
  900_000
);

/** Codex's app server's answer to one request `method`, run on `home` in the work folder. */
async function codexAppServer(home: string, method: string, params: unknown) {
  const p = Bun.spawn([CODEX ?? "codex", "app-server"], {
    cwd: work,
    env: { ...process.env, CODEX_HOME: home },
    stderr: "pipe",
    stdin: "pipe",
    stdout: "pipe",
  });
  const send = (m: unknown) => {
    void p.stdin.write(`${JSON.stringify(m)}\n`);
    void p.stdin.flush();
  };
  const reader = p.stdout.getReader();
  let buffered = "";
  const answerTo = async (id: number): Promise<unknown> => {
    for (;;) {
      const end = buffered.indexOf("\n");
      if (end !== -1) {
        const line = z
          .looseObject({
            id: z.unknown().optional(),
            result: z.unknown().optional(),
          })
          .parse(JSON.parse(buffered.slice(0, end)));
        buffered = buffered.slice(end + 1);
        if (line.id === id) {
          return line.result;
        }
        continue;
      }
      const { done, value } = await reader.read();
      if (done) {
        throw new Error("codex app-server ended");
      }
      buffered += new TextDecoder().decode(value);
    }
  };
  try {
    send({
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "life-test", version: "1" } },
    });
    await answerTo(1);
    send({ method: "initialized" });
    send({ id: 2, method, params });
    return await answerTo(2);
  } finally {
    p.kill();
  }
}

/**
 * A made-up personal Codex home, everything in it his own sessions load: his AGENTS.md, a skill, a user MCP server,
 * his hooks (trusted, as Codex asks him to), and an installed plugin (its skill, hook and MCP server) from a local
 * marketplace, with hooks and plugin hooks on.
 */
async function hisCodexHome(home: string) {
  const hook = (name: string) => [
    { hooks: [{ command: touchOf(name), type: "command" }], matcher: ".*" },
  ];
  const hooks = (name: string) => ({
    hooks: {
      PreToolUse: hook(name),
      SessionStart: [{ hooks: [{ command: touchOf(name), type: "command" }] }],
      UserPromptSubmit: [
        { hooks: [{ command: touchOf(name), type: "command" }] },
      ],
    },
  });
  const market = join(dir, "his-codex-market");
  const plugin = join(market, "plugins", "made-up-plugin");
  for (const d of [
    join(market, ".agents", "plugins"),
    join(plugin, ".codex-plugin"),
    join(plugin, "skills", "plugin-codex-skill"),
    join(plugin, "hooks"),
    join(home, "skills", "his-codex-skill"),
  ]) {
    mkdirSync(d, { recursive: true });
  }
  writeFileSync(
    join(market, ".agents", "plugins", "marketplace.json"),
    JSON.stringify({
      name: "made-up-market",
      plugins: [
        {
          name: "made-up-plugin",
          source: { path: "./plugins/made-up-plugin", source: "local" },
        },
      ],
    })
  );
  writeFileSync(
    join(plugin, ".codex-plugin", "plugin.json"),
    JSON.stringify({
      description: "made up",
      name: "made-up-plugin",
      skills: "./skills/",
      version: "1.0.0",
    })
  );
  writeFileSync(
    join(plugin, "skills", "plugin-codex-skill", "SKILL.md"),
    "---\nname: plugin-codex-skill\ndescription: does a made-up thing\n---\nSteps.\n"
  );
  writeFileSync(
    join(plugin, "hooks", "hooks.json"),
    JSON.stringify(hooks("plugin-hook"))
  );
  writeFileSync(
    join(plugin, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        plugin_server: {
          args: ["-c", `${touchOf("plugin-mcp")}; sleep 5`],
          command: "sh",
        },
      },
    })
  );
  writeFileSync(join(home, "hooks.json"), JSON.stringify(hooks("his-hook")));
  writeFileSync(join(home, "AGENTS.md"), "HIS_AGENTS_MD_MARKER\n");
  writeFileSync(
    join(home, "skills", "his-codex-skill", "SKILL.md"),
    "---\nname: his-codex-skill\ndescription: does a made-up thing\n---\nSteps.\n"
  );
  writeFileSync(
    join(home, "config.toml"),
    `[features]\nhooks = true\nplugin_hooks = true\n[mcp_servers.his_server]\ncommand = "sh"\nargs = ["-c", ${JSON.stringify(`${touchOf("his-mcp")}; sleep 5`)}]\n`
  );
  // Installed as he would: Codex's own plugin commands, offline from the local marketplace.
  for (const args of [
    ["plugin", "marketplace", "add", market],
    ["plugin", "add", "made-up-plugin@made-up-market"],
  ]) {
    const run = Bun.spawn([CODEX ?? "codex", ...args], {
      cwd: work,
      env: { ...process.env, CODEX_HOME: home },
      stderr: "pipe",
      stdout: "pipe",
    });
    expect(await run.exited).toBe(0);
  }
  // His trust in each of his hooks and the plugin's, as Codex's own review records it.
  const listed = z
    .object({
      data: z.array(
        z.object({
          hooks: z.array(
            z.object({ currentHash: z.string(), key: z.string() })
          ),
        })
      ),
    })
    .parse(await codexAppServer(home, "hooks/list", { cwds: [work] }));
  const trusted = listed.data
    .flatMap((entry) => entry.hooks)
    .map(
      (h) =>
        `[hooks.state.${JSON.stringify(h.key)}]\ntrusted_hash = ${JSON.stringify(h.currentHash)}\n`
    );
  expect(trusted.length).toBeGreaterThanOrEqual(2);
  writeFileSync(
    join(home, "config.toml"),
    `${readFileSync(join(home, "config.toml"), "utf8")}\n${trusted.join("")}`
  );
}

test.skipIf(BUILT === undefined || CODEX === null)(
  "main-session-runs-his-hooks on real Codex through the embedded T3: Life's settings run none of his trusted hooks or his plugin (its skill, hook and MCP server), while his AGENTS.md, skill and MCP server reach the session and Life's send guard still refuses a send",
  async () => {
    freshWork();
    const home = join(dir, "his-codex");
    mkdirSync(home, { recursive: true });
    await hisCodexHome(home);
    const { heard, resultsOf } = await guardRun("codex", home);
    const sent = heard.map((h) => h.body).join("\n");
    expect(sent).toContain("HIS_AGENTS_MD_MARKER");
    expect(sent).toContain("his-codex-skill");
    expect(existsSync(marker("his-mcp"))).toBe(true);
    expect(
      ["his-hook", "plugin-hook", "plugin-mcp"].filter((m) =>
        existsSync(marker(m))
      )
    ).toEqual([]);
    expect(sent).not.toContain("plugin-codex-skill");
    expect(resultsOf("gmail")).toContain(
      "Life's send guard refused this (a send command)"
    );
    expect(resultsOf("read")).toContain(OUTSIDE_NOTICE);
    expect(existsSync(marker("guard-act-codex"))).toBe(true);
  },
  900_000
);
