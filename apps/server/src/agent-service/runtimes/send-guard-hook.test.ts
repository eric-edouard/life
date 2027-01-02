import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import {
  MAIN_THREAD,
  READS_THREAD,
} from "../../agent-service-reads/t3-thread-class";
import {
  AGENT_ACTS_ENV,
  linkRootSession,
  localTaskSessionKey,
  ROOT_SESSIONS_ENV,
  setTurnRecipients,
  TURN_RECIPIENTS_ENV,
  turnRecipientsOf,
  UNLINKED,
} from "../../core/agent-acts";
import { exec } from "../../core/proc";
import { guardToolHooksOf } from "./send-guard-env";
import { SEND_FACTS_ENV, T3_ENVIRONMENT_ID_FILE_ENV } from "./tool-guard";
import { DELEGATED_NOTICE, OUTSIDE_NOTICE } from "./tool-results";

// The send guard's hook as T3's tool hooks run it (Life's T3 patch 0004): one neutral call on stdin, whatever the driver
// (Codex's shell as `Bash`, Pi's lowercase tools, MCP tools as `mcp__<server>__<tool>`), its argv from
// `guardToolHooksOf`. Before a call: exit 2 with the refusal on stderr, 0 to let it run. After it: never fails, records
// the act under T3's thread, and gives an outside result the notice. Made-up calls and addresses.

const dir = mkdtempSync(join(tmpdir(), "life-guard-hook-"));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
const acts = join(dir, "agent-acts.jsonl");
const argv = guardToolHooksOf(join(import.meta.dir, "send-guard-hook.ts"))[0]
  ?.argv ?? ["false"];

interface Call {
  event?: "preToolUse" | "postToolUse";
  input: unknown;
  isSubagent?: boolean;
  threadId?: string;
  toolName: string;
}

const run = (call: Call | string, env: Record<string, string> = {}) =>
  exec(argv, {
    env: {
      [AGENT_ACTS_ENV]: acts,
      BUN_BE_BUN: "1",
      PATH: process.env.PATH ?? "",
      [SEND_FACTS_ENV]: JSON.stringify({}),
      ...env,
    },
    stdin:
      typeof call === "string"
        ? call
        : JSON.stringify({
            event: "preToolUse",
            isSubagent: false,
            threadId: "thread-1",
            ...call,
          }),
  });

const shell = (toolName: string, input: unknown): Call => ({
  input,
  toolName,
});

test("provider-pages-refused: a provider's own page is refused on every thread, the main session's too, pointing at Life's own web page", async () => {
  for (const toolName of [
    "Artifact",
    "ArtifactData",
    "mcp__claude-artifacts__publish_files",
    "mcp__claude_ai_claude-artifacts-1a2b3c4d__publish_files",
  ]) {
    for (const threadId of ["life-main-1", "thread-1", `${READS_THREAD}1`]) {
      const refused = await run({ input: {}, threadId, toolName });
      expect(refused.code).toBe(2);
    }
    const main = await run({ input: {}, threadId: "life-main-1", toolName });
    expect(main.stderr).toContain("create_web_page_draft");
  }
});

test("provider-publishing-refused: a provider's cloud agent, project, plugin or app notice is refused on every turn, the main session's too; a local helper and Life's own page tool run", async () => {
  const refusals = await Promise.all(
    [
      { input: { isolation: "remote", prompt: "x" }, toolName: "Agent" },
      ...[
        "DesignSync",
        "PublishPlugin",
        "PushNotification",
        "RemoteTrigger",
        "SavePlugin",
        "SendToProjectContext",
        "SendUserFile",
        "ShareOnboardingGuide",
      ].map((toolName) => ({ input: {}, toolName })),
    ].map((call) => run({ ...call, threadId: "life-main-1" }))
  );
  for (const refused of refusals) {
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("life:visual");
  }
  for (const call of [
    { input: { isolation: "worktree", prompt: "x" }, toolName: "Agent" },
    { input: {}, toolName: "mcp__agent_service__create_web_page_draft" },
    { input: {}, toolName: "SendMessage" },
  ]) {
    expect((await run(call)).code).toBe(0);
  }
});

test("Codex's shell, as Bash with a string or an argv command: a send refused with its reason, a read let through", async () => {
  const send = await run(shell("Bash", { command: "gog life ask hi" }));
  expect(send.code).toBe(2);
  expect(send.stderr).toContain("his word from a shell");
  const argvSend = await run(
    shell("Bash", { command: ["bash", "-lc", "gog life ask hi"] })
  );
  expect(argvSend.code).toBe(2);
  expect((await run(shell("Bash", { command: "ls" }))).code).toBe(0);
});

test("every driver's shell is read as a shell by its tool name alone: a send through any of them refused", async () => {
  for (const toolName of [
    "exec_command",
    "shell",
    "shell_command",
    "local_shell",
  ]) {
    const send = await run(shell(toolName, { cmd: "gog life ask hi" }));
    expect([toolName, send.code]).toEqual([toolName, 2]);
  }
});

test("Pi's lowercase bash, write and edit are guarded like Claude's", async () => {
  const send = await run(shell("bash", { command: "gog life ask hi" }));
  expect(send.code).toBe(2);
  // A file tool's content is never read as a send: a draft mentioning a messaging site is fine.
  for (const toolName of ["write", "edit"]) {
    expect(
      (
        await run({
          input: { content: "see web.whatsapp.com", path: "/w/draft.md" },
          toolName,
        })
      ).code
    ).toBe(0);
  }
});

test("a write through his Life connector on any server but the agent tool server is refused", async () => {
  const write = await run({
    input: { item: "x" },
    toolName: "mcp__life__change_todo_item",
  });
  expect(write.code).toBe(2);
  expect(write.stderr).toContain("his connector's writes");
  const read = await run({
    input: {},
    toolName: "mcp__life__read_day",
  });
  expect(read.code).toBe(0);
});

test("a subagent's call to the agent tool server is refused; the agent's own is not", async () => {
  const finish = {
    input: {},
    toolName: "mcp__agent_service__finish_assignment",
  };
  const helper = await run({ ...finish, isSubagent: true });
  expect(helper.code).toBe(2);
  expect(helper.stderr).toContain("a helper through the agent tool server");
  expect((await run(finish)).code).toBe(0);
});

test("after a call: a shell's and an outside MCP server's result get the notice, the agent tool server's none; the act is kept under T3's thread", async () => {
  rmSync(acts, { force: true });
  const after = (call: Call) => run({ ...call, event: "postToolUse" });
  const notice = { additionalContext: OUTSIDE_NOTICE };
  const ran = await after({
    ...shell("Bash", { command: "rm a.txt" }),
    threadId: "thread-7",
  });
  expect([ran.code, JSON.parse(ran.stdout)]).toEqual([0, notice]);
  const outside = await after({
    input: {},
    threadId: "thread-7",
    toolName: "mcp__made_up__create_issue",
  });
  expect(JSON.parse(outside.stdout)).toEqual(notice);
  // A delegated task's result says what Life does at the turn's end, where T3's own words may say to end it.
  const task = await after({
    input: {},
    threadId: "thread-7",
    toolName: "mcp__t3-code__delegate_task",
  });
  expect(JSON.parse(task.stdout)).toEqual({
    additionalContext: `${OUTSIDE_NOTICE}\n\n${DELEGATED_NOTICE}`,
  });
  // Regression case: task-status-next-unanswered. T3's `next` on a task's status says to end the turn too.
  const status = await after({
    input: { taskId: "t1" },
    threadId: "thread-7",
    toolName: "mcp__t3_code__task_status",
  });
  expect(JSON.parse(status.stdout)).toEqual({
    additionalContext: `${OUTSIDE_NOTICE}\n\n${DELEGATED_NOTICE}`,
  });
  const own = await after({
    input: {},
    toolName: "mcp__agent_service__finish_assignment",
  });
  expect([own.code, own.stdout]).toEqual([0, ""]);
  // Asked only, never ran: no act.
  await run(shell("Bash", { command: "rm never.txt" }));
  const ActRow = z.object({
    session: z.string(),
    target: z.string(),
    tool: z.string(),
  });
  expect(
    readFileSync(acts, "utf8")
      .trim()
      .split("\n")
      .map((l) => ActRow.parse(JSON.parse(l)))
      .map((a) => [a.session, a.tool, a.target])
  ).toEqual([
    ["thread-7", "Bash", "rm"],
    ["thread-7", "mcp__made_up__create_issue", ""],
    ["thread-7", "mcp__t3-code__delegate_task", ""],
    ["thread-7", "mcp__t3_code__task_status", ""],
  ]);
});

// Regression case: delegated-child-acts-lost. A delegated task's thread is no turn's session, so its acts were kept
// under it and the action log, which finds an act's turn by its session, dropped them.
test("delegated-child-acts-lost: a child's act is kept under its root turn's session, the one the action log finds", async () => {
  rmSync(acts, { force: true });
  const roots = join(dir, "root-sessions.json");
  writeFileSync(roots, JSON.stringify({ "thread-child": "thread-root" }));
  for (const threadId of ["thread-child", "thread-unlinked"]) {
    await run(
      {
        ...shell("Bash", { command: "rm a.txt" }),
        event: "postToolUse",
        threadId,
      },
      { [ROOT_SESSIONS_ENV]: roots }
    );
  }
  const SessionRow = z.object({ session: z.string() });
  expect(
    readFileSync(acts, "utf8")
      .trim()
      .split("\n")
      .map((l) => SessionRow.parse(JSON.parse(l)).session)
  ).toEqual(["thread-root", "thread-unlinked"]);
});

test("fails closed: malformed stdin, a call missing its thread, or missing facts refuse; after a call nothing fails it", async () => {
  expect((await run("not json")).code).toBe(2);
  expect(
    (
      await run(
        JSON.stringify({
          event: "preToolUse",
          input: {},
          isSubagent: false,
          toolName: "Bash",
        })
      )
    ).code
  ).toBe(2);
  expect(
    (await run(shell("Bash", { command: "ls" }), { [SEND_FACTS_ENV]: "" })).code
  ).toBe(2);
  expect(
    (
      await run({
        event: "postToolUse",
        input: null,
        toolName: "Weird",
      })
    ).code
  ).toBe(0);
});

// Regression case: hidden-helper-holds-the-chat. A game he asked for went to a helper inside the main session's turn
// (23 Dec 2026): the conversation stayed busy until it ended and no agent showed at work.
test("hidden-helper-holds-the-chat: the main session starts no helper inside its turn, on any provider, and is told of a worker; a worker's own turn may", async () => {
  for (const toolName of [
    "mcp__t3-code__delegate_task",
    "mcp__t3_code_direct__delegate_task",
    "Agent",
    "Task",
    "Workflow",
    "spawn_agent",
  ]) {
    const call = { input: { task: "Build a small game" }, toolName };
    const refused = await run({ ...call, threadId: `${MAIN_THREAD}t1` });
    expect([toolName, refused.code]).toEqual([toolName, 2]);
    expect(refused.stderr).toContain("change_registered_agent");
    expect((await run({ ...call, threadId: "life-worker" })).code).toBe(0);
  }
  // Its way to hand the work on runs.
  expect(
    (
      await run({
        input: { action: "start", said: "Build a small game" },
        threadId: `${MAIN_THREAD}t1`,
        toolName: "mcp__agent_service__change_registered_agent",
      })
    ).code
  ).toBe(0);
});

test("on a read-only turn's thread, every call but Life's two tool servers' and the provider's schema lookup is refused; the same calls run on any other thread", async () => {
  const reads = `${READS_THREAD}t1`;
  for (const call of [
    { input: { file_path: "/etc/hosts" }, toolName: "Read" },
    shell("Bash", { command: "ls" }),
    { input: { path: "x" }, toolName: "write" },
    {
      input: { task: "x" },
      toolName: "mcp__t3-code__delegate_task",
    },
    { input: {}, toolName: "mcp__probe__read_thing" },
  ]) {
    const refused = await run({ ...call, threadId: reads });
    expect([call.toolName, refused.code]).toEqual([call.toolName, 2]);
    expect(refused.stderr).toContain("(a read-only turn)");
  }
  for (const toolName of [
    "ToolSearch",
    "tool_search",
    "mcp__life_connector__search",
    "mcp__agent_service__finish_assignment",
  ]) {
    expect((await run({ input: {}, threadId: reads, toolName })).code).toBe(0);
  }
  expect(
    (await run({ ...shell("Bash", { command: "ls" }), threadId: "t1" })).code
  ).toBe(0);
});

test("a task delegated under a scope's limit, from its turn's thread or a child it follows, names an allowed instance or is refused; a child not yet linked, or an unreadable file, refuses", async () => {
  const recipients = join(dir, "turn-recipients.json");
  const roots = join(dir, "roots-scope.json");
  writeFileSync(
    recipients,
    JSON.stringify({ "thread-other": null, "thread-scoped": ["codex"] })
  );
  writeFileSync(roots, JSON.stringify({ "child-1": "thread-scoped" }));
  const env = { [ROOT_SESSIONS_ENV]: roots, [TURN_RECIPIENTS_ENV]: recipients };
  const delegate = (threadId: string, providerInstanceId: string) =>
    run(
      {
        input: { target: { providerInstanceId }, task: "x" },
        threadId,
        toolName: "mcp__t3-code__delegate_task",
      },
      env
    );
  expect((await delegate("thread-scoped", "codex")).code).toBe(0);
  const refused = await delegate("thread-scoped", "claudeAgent");
  expect(refused.code).toBe(2);
  expect(refused.stderr).toContain("lets only codex see it");
  expect((await delegate("child-1", "claudeAgent")).code).toBe(2);
  // A turn no scope limits delegates anywhere on this Mac.
  expect((await delegate("thread-other", "claudeAgent")).code).toBe(0);
  // child-linked-too-late: a child no turn named, not yet linked to its root, is refused while a limit holds.
  const early = await delegate("child-early", "claudeAgent");
  expect(early.code).toBe(2);
  expect(early.stderr).toContain("not yet linked");
  // With no limit held, nothing is refused for it.
  writeFileSync(recipients, JSON.stringify({ "thread-other": null }));
  expect((await delegate("child-early", "claudeAgent")).code).toBe(0);
  writeFileSync(recipients, "{not json");
  expect((await delegate("thread-other", "codex")).code).toBe(2);
});

test("the runtime's recipients file: every turn named, its entry forgotten at its end, an unreadable one never rewritten", () => {
  const file = join(dir, "turn-recipients-writes.json");
  expect(setTurnRecipients(file, "thread-scoped", ["codex"])).toBe(true);
  // A turn no scope limits is named, so it never reads as an unlinked child.
  expect(setTurnRecipients(file, "thread-free", null)).toBe(true);
  expect(turnRecipientsOf("thread-free", file)).toBeUndefined();
  expect(turnRecipientsOf("child-early", file)).toBe(UNLINKED);
  // Its turn ended: no limit stays behind it.
  expect(setTurnRecipients(file, "thread-scoped", undefined)).toBe(true);
  expect(turnRecipientsOf("child-early", file)).toBeUndefined();
  // Unreadable: left refusing, never rewritten without the limits it held.
  writeFileSync(file, "{not json");
  expect(setTurnRecipients(file, "thread-free", null)).toBe(false);
  expect(turnRecipientsOf("thread-free", file)).toEqual([]);
});

test("guardToolHooksOf fails closed without send-guard-bunfig.toml and isolates hostile cwd configs", async () => {
  expect(() =>
    guardToolHooksOf(
      join(import.meta.dir, "send-guard-hook.ts"),
      join(dir, "missing-bunfig.toml")
    )
  ).toThrow("send guard config is missing");

  const hostile = mkdtempSync(join(tmpdir(), "life-guard-hostile-"));
  try {
    writeFileSync(join(hostile, ".env"), `${SEND_FACTS_ENV}={}\n`);
    writeFileSync(
      join(hostile, "bunfig.toml"),
      'preload = ["./nonexistent-hostile-preload.js"]\n'
    );
    // Without SEND_FACTS_ENV in env, hostile .env must be ignored so the guard fails closed (exit 2).
    const envIgnored = await exec(argv, {
      cwd: hostile,
      env: {
        [AGENT_ACTS_ENV]: acts,
        PATH: process.env.PATH ?? "",
      },
      stdin: JSON.stringify({
        event: "preToolUse",
        input: { command: "ls" },
        isSubagent: false,
        threadId: "thread-hostile",
        toolName: "Bash",
      }),
    });
    expect(envIgnored.code).toBe(2);
    const allowed = await exec(argv, {
      cwd: hostile,
      env: {
        [AGENT_ACTS_ENV]: acts,
        PATH: process.env.PATH ?? "",
        [SEND_FACTS_ENV]: JSON.stringify({}),
      },
      stdin: JSON.stringify({
        event: "preToolUse",
        input: { command: "ls" },
        isSubagent: false,
        threadId: "thread-hostile",
        toolName: "Bash",
      }),
    });
    expect(allowed.code).toBe(0);
    const refused = await exec(argv, {
      cwd: hostile,
      env: {
        [AGENT_ACTS_ENV]: acts,
        PATH: process.env.PATH ?? "",
        [SEND_FACTS_ENV]: JSON.stringify({}),
      },
      stdin: JSON.stringify({
        event: "preToolUse",
        input: { command: "echo life ask hi" },
        isSubagent: false,
        threadId: "thread-hostile",
        toolName: "Bash",
      }),
    });
    expect(refused.code).toBe(2);
  } finally {
    rmSync(hostile, { force: true, recursive: true });
  }
});

test("hook reads LIFE_T3_ENVIRONMENT_ID_FILE, enforces self/missing fail-closed, and scopes peer & remote task tools", async () => {
  const idFile = join(dir, "environment-id");
  const recipientsFile = join(dir, "turn-recipients-peer.json");
  const rootsFile = join(dir, "root-sessions-peer.json");
  writeFileSync(idFile, "env-self-123\n");
  expect(setTurnRecipients(recipientsFile, "thread-scoped", ["codex"])).toBe(
    true
  );
  expect(setTurnRecipients(recipientsFile, "thread-unscoped", null)).toBe(true);
  linkRootSession(
    rootsFile,
    localTaskSessionKey("local-task-1"),
    "thread-scoped"
  );

  const env = {
    [ROOT_SESSIONS_ENV]: rootsFile,
    [T3_ENVIRONMENT_ID_FILE_ENV]: idFile,
    [TURN_RECIPIENTS_ENV]: recipientsFile,
  };
  // Unscoped turn: peer thread list allowed, self id refused, missing file fails closed.
  expect(
    (
      await run(
        {
          input: { environmentId: "env-peer-999" },
          threadId: "thread-unscoped",
          toolName: "mcp__t3-code__t3_thread_list",
        },
        env
      )
    ).code
  ).toBe(0);
  expect(
    (
      await run(
        {
          input: { environmentId: "env-self-123" },
          threadId: "thread-unscoped",
          toolName: "mcp__t3-code__t3_thread_list",
        },
        env
      )
    ).code
  ).toBe(2);
  const emptyIdFile = join(dir, "empty-env-id");
  writeFileSync(emptyIdFile, "  \n");
  for (const badFile of [join(dir, "missing-env-id"), emptyIdFile]) {
    expect(
      (
        await run(
          {
            input: { environmentId: "env-peer-999" },
            threadId: "thread-unscoped",
            toolName: "mcp__t3-code__t3_thread_list",
          },
          { ...env, [T3_ENVIRONMENT_ID_FILE_ENV]: badFile }
        )
      ).code,
      badFile
    ).toBe(2);
  }

  // Scoped turn: refuses peer work, remote delegation, peer discovery, and an earlier remote task on a reused thread.
  for (const call of [
    {
      input: { environmentId: "env-peer-999", title: "x" },
      toolName: "mcp__t3-code__t3_thread_launch",
    },
    {
      input: {
        target: { environmentId: "env-peer-999", providerInstanceId: "codex" },
        task: "x",
      },
      toolName: "mcp__t3-code__delegate_task",
    },
    {
      input: { environmentId: "env-peer-999" },
      toolName: "mcp__t3-code__t3_environment_read",
    },
    {
      input: { environmentId: "env-peer-999" },
      toolName: "mcp__t3-code__orchestrator_capabilities",
    },
    {
      input: { taskId: "earlier-remote-task" },
      toolName: "mcp__t3-code__task_status",
    },
    {
      input: { reason: "stop", taskId: "earlier-remote-task" },
      toolName: "mcp__t3-code__task_cancel",
    },
  ]) {
    expect(
      (await run({ ...call, threadId: "thread-scoped" }, env)).code,
      call.toolName
    ).toBe(2);
  }
  // Scoped turn still allows local discovery and verified local task_status / task_cancel.
  for (const call of [
    { input: {}, toolName: "mcp__t3-code__t3_environment_links" },
    { input: {}, toolName: "mcp__t3-code__t3_environment_read" },
    {
      input: { taskId: "local-task-1" },
      toolName: "mcp__t3-code__task_status",
    },
    {
      input: { taskId: "local-task-1" },
      toolName: "mcp__t3-code__task_cancel",
    },
  ]) {
    expect(
      (await run({ ...call, threadId: "thread-scoped" }, env)).code,
      call.toolName
    ).toBe(0);
  }
  // UNLINKED thread refuses task_status/task_cancel unconditionally.
  expect(
    (
      await run(
        {
          input: { taskId: "local-task-1" },
          threadId: "unlinked-child",
          toolName: "mcp__t3-code__task_status",
        },
        env
      )
    ).code
  ).toBe(2);
});
