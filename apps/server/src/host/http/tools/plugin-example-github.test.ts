import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

import { insideDataTagOf } from "../../../core/data-tag";
import { LIFE_CODE_DIR, LIFE_STATE_DIR } from "../../../core/paths";
import { sourceByName } from "../../../memory/units/sources";
import { closePlugins, loadPlugins } from "../../../plugins/loader";
import {
  consumePluginActionProposal,
  PLUGIN_ACTION_PROPOSAL_ID_RE,
  registerPendingPluginAction,
  settlePluginAction,
} from "../../../plugins/plugin-actions";
import {
  listPluginSettingRows,
  preparePluginSettingChange,
} from "../../../plugins/plugin-settings";
import {
  installPluginFromDir,
  listInstalledPlugins,
} from "../../../plugins/plugin-state";
import { buildServer } from "../mcp";

const createdDirs: string[] = [];
const originalPath = process.env.PATH;

function makeTempDir(prefix = "life-plugin-gh-e2e-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

function writeFakeGh(binDir: string, commentLogPath: string): void {
  const script = `#!/bin/sh
if [ "$1" != "api" ]; then
  echo "unexpected gh command: $*" >&2
  exit 1
fi
case "$2" in
  notifications*)
    cat <<'JSON'
[
  {
    "id": "notif-1",
    "reason": "mention",
    "unread": true,
    "updated_at": "2026-12-20T10:15:00Z",
    "repository": { "full_name": "octocat/hello-world" },
    "subject": { "title": "Fix greeting copy", "type": "PullRequest" }
  }
]
JSON
    ;;
  repos/octocat/hello-world/pulls*)
    cat <<'JSON'
[
  {
    "number": 42,
    "title": "Add greeting tests",
    "draft": false,
    "updated_at": "2026-12-20T11:00:00Z",
    "html_url": "https://github.com/octocat/hello-world/pull/42",
    "user": { "login": "octocat" }
  }
]
JSON
    ;;
  repos/octocat/hello-world/issues/42/comments)
    echo "$2 $3 $4" >> ${JSON.stringify(commentLogPath)}
    cat <<'JSON'
{
  "id": 9001,
  "html_url": "https://github.com/octocat/hello-world/issues/42#issuecomment-9001"
}
JSON
    ;;
  *)
    echo "unexpected gh api endpoint: $2" >&2
    exit 1
    ;;
esac
`;
  const ghPath = join(binDir, "gh");
  writeFileSync(ghPath, script);
  chmodSync(ghPath, 0o755);
}

const McpResponseSchema = z.object({
  result: z.object({
    content: z
      .array(z.object({ text: z.string(), type: z.string() }))
      .optional(),
    isError: z.boolean().optional(),
    tools: z
      .array(
        z.object({
          annotations: z
            .object({
              destructiveHint: z.boolean().optional(),
              readOnlyHint: z.boolean().optional(),
            })
            .optional(),
          description: z.string().optional(),
          name: z.string(),
        })
      )
      .optional(),
  }),
});

async function mcpCall(
  mode: "connector" | "reads",
  method: string,
  params: object = {}
) {
  const handler = createMcpHandler(() => buildServer(mode).mcp);
  const res = await handler.fetch(
    new Request("http://127.0.0.1/mcp", {
      body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      method: "POST",
    })
  );
  const body = await res.text();
  const data = body.split("\n").find((line) => line.startsWith("data:"));
  return McpResponseSchema.parse(
    JSON.parse(data === undefined ? body : data.slice(5))
  );
}

afterEach(() => {
  closePlugins();
  process.env.PATH = originalPath;
  rmSync(join(LIFE_STATE_DIR, "plugin-data", "github-example"), {
    force: true,
    recursive: true,
  });
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

async function expectReadOnlyToolsListed(
  mode: "connector" | "reads",
  names: readonly string[]
): Promise<void> {
  const listed = await mcpCall(mode, "tools/list");
  const tools = listed.result.tools ?? [];
  for (const name of names) {
    const entry = tools.find((t) => t.name === name);
    expect(entry).toBeDefined();
    expect(entry?.annotations?.readOnlyHint).toBe(true);
    expect(entry?.annotations?.destructiveHint).toBe(false);
  }
}

async function callPluginToolJson(
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  const res = await mcpCall("reads", "tools/call", { arguments: args, name });
  expect(res.result.isError).toBe(false);
  const raw = res.result.content?.[0]?.text ?? "";
  expect(raw).toContain(`<life-data from="${name}"`);
  return JSON.parse(insideDataTagOf(raw)) as unknown;
}

describe("examples/plugins/github E2E", () => {
  test("installs, configures settings, syncs source, serves MCP tools & card-gated actions, and closes cleanly", async () => {
    const fakeBinDir = makeTempDir("life-fake-gh-");
    const commentLogPath = join(
      makeTempDir("life-fake-gh-log-"),
      "comments.log"
    );
    writeFakeGh(fakeBinDir, commentLogPath);
    process.env.PATH = `${fakeBinDir}:${originalPath ?? ""}`;

    const pluginsDir = makeTempDir("life-plugins-dir-");
    const dataRoot = join(LIFE_STATE_DIR, "plugin-data");
    const exampleDir = resolve(LIFE_CODE_DIR, "examples/plugins/github");

    // 1. Install reference plugin from repo directory.
    const installed = installPluginFromDir(exampleDir, { dir: pluginsDir });
    expect(installed.id).toBe("github-example");
    expect(installed.enabled).toBe(true);

    // 2. listInstalledPlugins reports subprocess mode, capabilities, permissions, and settings.
    const [info] = listInstalledPlugins(pluginsDir);
    expect(info).toMatchObject({
      capabilities: ["source", "tools", "actions"],
      id: "github-example",
      permissions: {
        dataDir: true,
        network: ["api.github.com"],
        secrets: ["GH_TOKEN"],
      },
    });
    expect(info?.settings?.map((s) => s.key)).toEqual([
      "repo",
      "maxItems",
      "includeRead",
    ]);

    // 3. Declarative settings appear under plugins (with built-in _enabled and _chats) and persist via preparePluginSettingChange.
    const settingRows = listPluginSettingRows(pluginsDir, dataRoot);
    expect(settingRows.map((r) => [r.key, r.section])).toEqual([
      ["plugin.github-example._enabled", "plugins"],
      ["plugin.github-example._chats", "plugins"],
      ["plugin.github-example.repo", "plugins"],
      ["plugin.github-example.maxItems", "plugins"],
      ["plugin.github-example.includeRead", "plugins"],
    ]);
    expect(
      (
        await preparePluginSettingChange(
          "plugin.github-example.repo",
          "octocat/hello-world",
          pluginsDir,
          dataRoot
        ).commit()
      ).after
    ).toBe("octocat/hello-world");

    // 4. loadPlugins spawns the real subprocess and passes settings.repo in initialize.
    expect(await loadPlugins(pluginsDir)).toEqual({
      loaded: ["github-example"],
      skipped: [],
    });

    // 5. source.sync() fetches events via fake gh and source.read(since) returns valid SourceEvents.
    const source = sourceByName("github-example");
    expect(source).toBeDefined();
    expect(source?.sync).toBeDefined();
    await source?.sync?.();
    const events =
      source && source.kind !== "voice"
        ? (source.read?.(new Date("2026-12-01T00:00:00Z")) ?? [])
        : [];
    expect(events).toEqual([
      {
        at: "2026-12-20T10:15:00Z",
        chat: "octocat/hello-world",
        chatName: "octocat/hello-world",
        fromMe: false,
        id: "notif-1",
        sender: "octocat/hello-world",
        source: "github-example",
        text: "[PullRequest] Fix greeting copy (mention)",
      },
    ]);

    // 6. Both reads and connector MCP modes list all 3 plugin tools as read-only.
    const expectedTools = [
      "github_example_notifications",
      "github_example_open_prs",
      "github_example_comment_issue",
    ];
    await expectReadOnlyToolsListed("reads", expectedTools);
    await expectReadOnlyToolsListed("connector", expectedTools);

    // 7. github_example_open_prs with omitted repo uses settings.repo ("octocat/hello-world") and wraps in <life-data>.
    expect(await callPluginToolJson("github_example_open_prs", {})).toEqual([
      {
        author: "octocat",
        draft: false,
        number: 42,
        title: "Add greeting tests",
        updatedAt: "2026-12-20T11:00:00Z",
        url: "https://github.com/octocat/hello-world/pull/42",
      },
    ]);

    // 8. github_example_open_prs rejects path-traversal repo segments.
    for (const badRepo of ["../user", "octocat/.."]) {
      const rejected = await mcpCall("reads", "tools/call", {
        arguments: { repo: badRepo },
        name: "github_example_open_prs",
      });
      expect(rejected.result.isError).toBe(true);
      expect(rejected.result.content?.[0]?.text ?? "").toContain(
        "Invalid repo"
      );
    }

    // 9. github_example_comment_issue returns a <life-data>-wrapped PluginActionProposal + payload + pp_ proposalId without executing writes.
    const ProposalResponseSchema = z.object({
      actionName: z.string(),
      confirmLabel: z.string(),
      details: z.string(),
      payload: z.record(z.string(), z.unknown()),
      pluginId: z.string(),
      proposalId: z.string().regex(PLUGIN_ACTION_PROPOSAL_ID_RE),
      summary: z.string(),
      title: z.string(),
    });
    const proposed = ProposalResponseSchema.parse(
      await callPluginToolJson("github_example_comment_issue", {
        body: "Looks good to ship!",
        issueNumber: 42,
        repo: "octocat/hello-world",
      })
    );
    expect(proposed).toEqual({
      actionName: "comment_issue",
      confirmLabel: "Post comment",
      details: "Looks good to ship!",
      payload: {
        body: "Looks good to ship!",
        issueNumber: 42,
        repo: "octocat/hello-world",
      },
      pluginId: "github-example",
      proposalId: proposed.proposalId,
      summary: "Comment on octocat/hello-world#42",
      title: "Comment on octocat/hello-world#42",
    });
    expect(existsSync(commentLogPath)).toBe(false);

    // 9b. Settling with "deny" never invokes fake gh.
    const deniedProposal = consumePluginActionProposal(proposed.proposalId);
    await registerPendingPluginAction(
      "dec_ghdeny000001",
      {
        actionName: deniedProposal.actionName,
        payload: deniedProposal.payload,
        pluginId: deniedProposal.pluginId,
        installId: deniedProposal.installId,
        requestedAt: "2026-12-25T12:00:00.000Z",
      },
      pluginsDir
    );
    expect(
      await settlePluginAction("dec_ghdeny000001", ["deny"], pluginsDir)
    ).toEqual({
      actionName: "comment_issue",
      executed: false,
      pluginId: "github-example",
    });
    expect(existsSync(commentLogPath)).toBe(false);

    // 9c. Settling with "allow" invokes actions.execute on fake gh strictly once.
    const proposedAgain = ProposalResponseSchema.parse(
      await callPluginToolJson("github_example_comment_issue", {
        body: "Looks good to ship!",
        issueNumber: 42,
        repo: "octocat/hello-world",
      })
    );
    const allowedProposal = consumePluginActionProposal(
      proposedAgain.proposalId
    );
    await registerPendingPluginAction(
      "dec_ghallow00001",
      {
        actionName: allowedProposal.actionName,
        payload: allowedProposal.payload,
        pluginId: allowedProposal.pluginId,
        installId: allowedProposal.installId,
        requestedAt: "2026-12-25T12:01:00.000Z",
      },
      pluginsDir
    );
    expect(
      await settlePluginAction("dec_ghallow00001", ["allow"], pluginsDir)
    ).toEqual({
      actionName: "comment_issue",
      executed: true,
      pluginId: "github-example",
      result: {
        html_url:
          "https://github.com/octocat/hello-world/issues/42#issuecomment-9001",
        id: 9001,
      },
    });
    expect(
      await settlePluginAction("dec_ghallow00001", ["allow"], pluginsDir)
    ).toBeNull();
    const commentCalls = readFileSync(commentLogPath, "utf-8")
      .trim()
      .split("\n");
    expect(commentCalls).toEqual([
      "repos/octocat/hello-world/issues/42/comments -f body=Looks good to ship!",
    ]);

    // 10. closePlugins shuts down the subprocess and unregisters tools/actions.
    closePlugins();
    const afterClose = await mcpCall("connector", "tools/list");
    expect(
      (afterClose.result.tools ?? []).some((t) =>
        t.name.startsWith("github_example_")
      )
    ).toBe(false);
  });
});
