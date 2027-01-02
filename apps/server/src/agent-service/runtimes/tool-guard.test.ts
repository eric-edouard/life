import { describe, expect, it, test } from "bun:test";

import { READS_THREAD } from "../../agent-service-reads/t3-thread-class";
import { UNLINKED } from "../../core/agent-acts";
import { CONNECTOR_WRITES, OWNER_WRITES } from "../../core/write-allowlists";
import { agentActOf, programsOf } from "./action-classifier";
import type { GuardedCall } from "./tool-guard";
import {
  delegationRefusalOf,
  mainHelperRefusalOf,
  providerAskRefusalOf,
  readsRefusalOf,
  sendRefusalOf,
} from "./tool-guard";

// The send guard over a table of made-up tool calls: each write to Life as him refused; sends, reads and drafts let through.

const facts = {};
const bash = (command: string): GuardedCall => ({
  tool_input: { command },
  tool_name: "Bash",
});
const mcp = (name: string, input: unknown = {}): GuardedCall => ({
  tool_input: input,
  tool_name: `mcp__${name}`,
});

const REFUSED: [string, GuardedCall][] = [
  ...[
    "claude_ai_Life__answer_request_for_owner",
    "2dc4e169_2994__submit_request_for_owner",
    "x__change_directory_entry",
    "x__change_registered_agent",
    "x__change_todo_item",
    "x__correct_memory",
    "x__save_owner_words_to_memory",
    "x__ask_life",
    // A server id holding `__` is not the agent tool server, however it starts.
    "agent_service__x__submit_request_for_owner",
    // Codex's shortened names (`<what is left>_<12 hex>`): a write cut to fit, told apart from a twin, or cut whole.
    "codex_apps__a_long_life_connector_name__change_registe_0123456789ab",
    "codex_apps__life__save_owner_words_to_memory_abcdef012345",
    "codex_apps__a_very_long_connector_name_cut_short__0123456789ab",
    // pi's (`<what is left>_<8 hex>`), cut in the tool's name or inside the server's id.
    "life__change_registered_ag_0123abcd",
    "a_very_long_server_id_that_fills_the_whole_na_0123abcd",
  ].map((n): [string, GuardedCall] => [`his connector's write ${n}`, mcp(n)]),
  ["his word from a shell", bash("bun life ask 'hi'")],
  [
    "his instruction from a shell",
    bash("bun life instructions add --scope all --text t --said t"),
  ],
  [
    "his setting changed from a shell",
    bash(
      'bun life settings set preferences.calendarReminderMinutes 2 --said "ok"'
    ),
  ],
  [
    "a control of his window pressed from a shell",
    bash("bun life settings choose limit none --confirmed"),
  ],
  [
    "his setting reset from a shell",
    bash(
      'bun life settings reset preferences.calendarReminderMinutes --said "ok"'
    ),
  ],
  [
    "his instructions converted from a shell",
    bash("bun life instructions convert-v2 --dry-run"),
  ],
  [
    "his instruction deleted from a shell",
    bash("bun life instructions delete ins_0123456789ab --said t"),
  ],
  [
    "a correction of his memory from a shell",
    bash(
      `bun life memory correct '{"kind":"wrong","observations":["obs_0123456789ab"]}'`
    ),
  ],
  [
    "his answer to a card from a shell",
    bash("bun life memory answer-request-for-owner person:inf_kit this-is"),
  ],
  [
    "a deletion from his memory from a shell",
    bash(`bun life memory delete '{"refs":["obs_0123456789ab"],"said":"t"}'`),
  ],
  [
    "his word from an agent's shell that cleared the agents' mark (`UNDER_AGENT_ENV`)",
    bash(
      "env -u LIFE_AGENT_SERVICE_AGENT bun apps/server/src/agent-service/life-entry.ts ask hi"
    ),
  ],
  [
    "iMessage automation's live test",
    bash("bun life imessage-automation check"),
  ],
];

const LET_THROUGH: [string, GuardedCall][] = [
  ["a mail search", mcp("0f00__search_threads", { query: "from:x" })],
  ["a draft", mcp("0f00__create_draft", { body: "hi", to: ["a@b.co"] })],
  ["an event of his own", mcp("cal__create_event", { summary: "Gym" })],
  [
    "an event with him only",
    mcp("cal__create_event", { attendees: ["owner@work.example"] }),
  ],
  ["the asks' timings", bash("bun life asks --from 2026-12-01")],
  ["his instructions read", bash("bun life instructions list")],
  ["his memory searched", bash("bun life memory search delete")],
  ["his connector's read", mcp("claude_ai_Life__read_pending_owner_requests")],
  [
    "his connector's read, shortened by Codex",
    mcp("codex_apps__a_long_life_connector_name__read_matt_0123456789ab"),
  ],
  ["his connector's read, shortened by pi", mcp("life__read_matt_0123abcd")],
  [
    "Life's own card",
    mcp("agent_service__submit_request_for_owner", { question: "Send?" }),
  ],
  [
    "a web page",
    mcp("claude-in-chrome__navigate", { url: "https://example.com" }),
  ],
  [
    "isolated browser command on a normal website",
    bash(`life browser open "https://example.com"`),
  ],
  [
    "an act in the isolated browser it keeps open",
    bash("life browser click web_0123456789abcdef 0-12"),
  ],
  // No app, site or mail program is named in code (his words of 24 Dec 2026): the agent's brief holds sends.
  ["a mail connector's send", mcp("0f00__send_message", { to: ["a@b.co"] })],
  ["an answer to an invitation", mcp("cal__respond_to_event")],
  [
    "an event inviting someone",
    mcp("cal__create_event", { attendees: ["friend@example.org"] }),
  ],
  [
    "a browser opening a chat",
    mcp("claude-in-chrome__navigate", { url: "https://web.whatsapp.com/" }),
  ],
  [
    "computer use on a chat app",
    mcp("computer-use__app_type", { app: "Messages" }),
  ],
  ...[
    "open https://wa.me/15550100",
    "gog --account x gmail send --to a@b.co --body hi",
    "resend emails send --to friend@example.org --from a@send.example",
    "imsg send --to +15550100 'hi'",
    "ls ~/Documents && git status",
  ].map((command): [string, GuardedCall] => [command, bash(command)]),
];

describe("send restrictions", () => {
  it("every write to Life as him is refused, with a reason", () => {
    for (const [what, call] of REFUSED) {
      expect(sendRefusalOf(call, facts), what).toContain(
        "Life's send guard refused this"
      );
    }
  });

  it("sends, reads, drafts and Life's own card are let through", () => {
    for (const [what, call] of LET_THROUGH) {
      expect([what, sendRefusalOf(call, facts)]).toEqual([what, undefined]);
    }
  });
});
// Regression case: t3-orchestration-tools-listed. T3 gives every session its own server, whatever the runtime: no
// agent launches, steers, waits on or reads Life's internal T3 threads, schedules, or changes T3's servers, under any
// form of the name. Owner-linked peer environments stay reachable on unscoped full-power turns via discovery, task
// tools, and verified peer-forwarding tools with a non-self environmentId.
test("t3-orchestration-tools-listed: local embedded T3 tools stay refused while discovery, tasks and verified non-self peer tools run", () => {
  const withSelf = { ...facts, t3EnvironmentId: "env-self" };
  for (const [tool, input] of [
    ["mcp__t3-code__t3_thread_launch", {}],
    ["mcp__t3-code__schedule_task", {}],
    ["mcp__t3-code__t3_mcp_server_update", {}],
    ["mcp__t3_code__t3_thread_read", {}],
    ["mcp__t3-code-direct__t3_thread_wait", {}],
  ] as const) {
    const refusal = sendRefusalOf(
      { tool_input: input, tool_name: tool },
      withSelf
    );
    expect(refusal).toContain("T3's own tools");
    expect(refusal).toContain("embedded runtime");
    expect(refusal).toContain("personal T3");
    expect(refusal).toContain("--project <path>");
    expect(refusal).toContain("statev2.sqlite");
  }
  expect(
    sendRefusalOf(
      { tool_input: {}, tool_name: "mcp__t3-code__t3_thread_launch" },
      { ...withSelf, owner: "Avery" }
    )
  ).toContain("Avery's personal T3");
  // A wait for a background command says what holds here: it dies with the turn (a promised render did, 23 Dec 2026).
  expect(
    sendRefusalOf(
      { tool_input: {}, tool_name: "mcp__t3-code__t3_background_wait" },
      withSelf
    )
  ).toContain("Stay in the turn until the command is done");
  // Malformed delegate_task targets (bad JSON or arrays) stay refused.
  for (const target of ["{not json", "[]", []]) {
    expect(
      sendRefusalOf(
        {
          tool_input: { target, task: "x" },
          tool_name: "mcp__t3-code__delegate_task",
        },
        withSelf
      )
    ).toContain("T3's own tools");
  }
  // Verified peer-forwarding tools require a known self id and a strictly distinct non-empty environmentId.
  for (const tool of [
    "mcp__t3-code__t3_project_list",
    "mcp__t3-code__t3_thread_list",
    "mcp__t3-code__t3_thread_read",
    "mcp__t3-code__t3_thread_search",
    "mcp__t3-code__t3_thread_launch",
    "mcp__t3-code__t3_thread_send",
    "mcp__t3-code__t3_thread_wait",
    "mcp__t3-code__t3_thread_interrupt",
    "mcp__t3-code__t3_thread_update",
    "mcp__t3-code__t3_worktree_list",
  ]) {
    expect(
      sendRefusalOf(
        { tool_input: { environmentId: "env-peer" }, tool_name: tool },
        withSelf
      ),
      tool
    ).toBeUndefined();
    // Self-targeting bypass, empty/missing id, or unknown self id all fail closed.
    for (const [label, input, f] of [
      ["missing environmentId", {}, withSelf],
      ["empty environmentId", { environmentId: "  " }, withSelf],
      ["self environmentId", { environmentId: "env-self" }, withSelf],
      ["unknown self id", { environmentId: "env-peer" }, facts],
    ] as const) {
      expect(
        sendRefusalOf({ tool_input: input, tool_name: tool }, f),
        `${tool} (${label})`
      ).toContain("T3's own tools");
    }
  }
  // Local-only, config, scheduling, preview, device, pairing, handoff and unknown tools stay refused even with a peer id (and from helpers).
  for (const tool of [
    "mcp__t3-code__create_threads",
    "mcp__t3-code__schedule_task",
    "mcp__t3-code__list_scheduled_tasks",
    "mcp__t3-code__delete_scheduled_task",
    "mcp__t3-code__run_scheduled_task_now",
    "mcp__t3-code__t3_mcp_server_update",
    "mcp__t3-code__t3_mcp_servers_read",
    "mcp__t3-code__t3_environment_preferences_update",
    "mcp__t3-code__t3_environment_link",
    "mcp__t3-code__t3_environment_unlink",
    "mcp__t3-code__t3_thread_handoff",
    "mcp__t3-code__t3_background_wait",
    "mcp__t3-code__preview_open",
    "mcp__t3-code__device_list",
    "mcp__t3-code__t3_worktree_handoff",
    "mcp__t3-code__t3_worktree_status",
    "mcp__t3-code__unknown_future_tool",
  ]) {
    for (const isHelper of [false, true]) {
      expect(
        sendRefusalOf(
          {
            isHelper,
            tool_input: { environmentId: "env-peer" },
            tool_name: tool,
          },
          withSelf
        ),
        `${tool} (isHelper=${String(isHelper)})`
      ).toContain("T3's own tools");
    }
  }
  // Full-power turns keep normal local access to the owner's personal T3 via the `t3` CLI; read-only turns still refuse Bash.
  for (const command of [
    "t3 thread list --project /tmp/demo",
    "t3 thread show thr_123",
    't3 thread start --project /tmp/demo "hello"',
    't3 thread send thr_123 "follow up"',
  ]) {
    expect(sendRefusalOf(bash(command), withSelf)).toBeUndefined();
  }
  expect(readsRefusalOf(`${READS_THREAD}1`, "Bash")).toContain("read-only");
  expect(
    readsRefusalOf(`${READS_THREAD}1`, "mcp__t3-code__t3_environment_links")
  ).toContain("read-only");
  for (const [tool, input] of [
    ["mcp__t3-code__t3_environment_links", {}],
    ["mcp__t3-code__t3_environment_read", {}],
    ["mcp__t3-code__t3_environment_read", { environmentId: "env-peer" }],
    ["mcp__t3-code__orchestrator_capabilities", {}],
    ["mcp__t3-code__orchestrator_capabilities", { environmentId: "env-peer" }],
    [
      "mcp__t3-code__delegate_task",
      { mode: "wait", target: { providerInstanceId: "codex" }, task: "x" },
    ],
    [
      "mcp__t3-code__delegate_task",
      { mode: "wait", target: { environmentId: "env-peer" }, task: "x" },
    ],
    [
      "mcp__t3-code__delegate_task",
      {
        mode: "wait",
        target: JSON.stringify({ environmentId: "env-peer" }),
        task: "x",
      },
    ],
    // Async is the agent's choice: Life stops what the turn leaves. A brief may name the word.
    ["mcp__t3_code_direct__delegate_task", { mode: "async", task: "x" }],
    [
      "mcp__t3-code__delegate_task",
      {
        task: "explain what environmentId means",
        target: JSON.stringify({ providerInstanceId: "codex" }),
      },
    ],
    ["mcp__t3_code__task_status", { taskId: "t1" }],
    ["mcp__t3-code-direct__task_cancel", { taskId: "t1" }],
  ] as const) {
    expect(
      sendRefusalOf({ tool_input: input, tool_name: tool }, withSelf),
      tool
    ).toBeUndefined();
  }
  for (const tool of [
    "mcp__agent_service__finish_assignment",
    "mcp__life_connector__read_day",
    "mcp__t3docs__search",
    "mcp__made_up_t3_code__read",
  ]) {
    expect(
      sendRefusalOf({ tool_input: {}, tool_name: tool }, withSelf)
    ).toBeUndefined();
  }
});

test("a helper's call to the agent tool server is refused, the agent's own and a helper's other calls are not", () => {
  const agentToolConnection = {
    tool_input: {},
    tool_name: "mcp__agent_service__finish_assignment",
  };
  expect(
    sendRefusalOf({ ...agentToolConnection, isHelper: true }, facts)
  ).toContain("a helper through the agent tool server");
  expect(sendRefusalOf(agentToolConnection, facts)).toBeUndefined();
  expect(
    sendRefusalOf({ ...bash("ls"), isHelper: true }, facts)
  ).toBeUndefined();
});

test("an agent's act names the programs a shell ran and the files written, never an argument; reads are no act", () => {
  expect(
    programsOf(
      "cd /x && API_KEY=s3cr3t git push origin main; ls -la | rg foo && /usr/bin/curl -X POST https://a.test"
    )
  ).toEqual(["git push", "curl"]);
  expect(programsOf('echo "hi" && cat f | wc -l')).toEqual([]);
  // A write by redirection is an act, named without its path; fd duplications, /dev/null and quoted text are not.
  expect(programsOf("echo x >> notes.md")).toEqual(["> file"]);
  expect(programsOf('echo x > "my notes.md"')).toEqual(["> file"]);
  expect(programsOf("make &> out.log; make &>> out.log")).toEqual([
    "make",
    "> file",
  ]);
  expect(programsOf("make &> /dev/null")).toEqual(["make"]);
  expect(programsOf("cat a>b && ls 2> err.log")).toEqual(["> file"]);
  expect(
    programsOf('ls 2>&1 >/dev/null; rg x 2> /dev/null; echo "a > b"')
  ).toEqual([]);
  // A secret in a subcommand's place has digits: never kept.
  expect(programsOf("deploy tok3n")).toEqual(["deploy"]);
});

test("tool activity omits read-only calls and private arguments", () => {
  expect(
    agentActOf({ tool_input: { command: "rm -rf build" }, tool_name: "Bash" })
  ).toEqual({ target: "rm", tool: "Bash" });
  expect(
    agentActOf({ tool_input: { command: "git status" }, tool_name: "bash" })
  ).toBeUndefined();
  expect(
    agentActOf({
      tool_input: { content: "a secret", file_path: "/r/a.ts" },
      tool_name: "Write",
    })
  ).toEqual({ target: "/r/a.ts", tool: "Write" });
  expect(
    agentActOf({
      tool_input: {
        command: "*** Begin Patch\n*** Add File: made.txt\n+hi\n*** End Patch",
      },
      tool_name: "apply_patch",
    })
  ).toEqual({ target: "made.txt", tool: "apply_patch" });
  expect(
    agentActOf({
      tool_input: { body: "x" },
      tool_name: "mcp__made_up__create_issue",
    })
  ).toEqual({ target: "", tool: "mcp__made_up__create_issue" });
  for (const toolName of [
    "mcp__made_up__read_page",
    "mcp__agent_service__finish_assignment",
    "mcp__life_connector__read_chat_history",
    "Read",
    "WebFetch",
  ]) {
    expect(
      agentActOf({ tool_input: { url: "u" }, tool_name: toolName })
    ).toBeUndefined();
  }
});

test("send-guard-owner-writes-all-forms: every OWNER_WRITES entry is refused in 4 shell forms and prefixes; status reads stay allowed", () => {
  for (const [command, verbs] of Object.entries(OWNER_WRITES)) {
    const invocations =
      verbs === true
        ? [command, `-- ${command}`, `${command} --`, `${command} --yes`]
        : verbs.flatMap((verb) => [
            `${command} ${verb}`,
            `-- ${command} ${verb}`,
            `${command} -- ${verb}`,
            `${command} --yes ${verb}`,
          ]);
    for (const inv of invocations) {
      expect(sendRefusalOf(bash(`bun life ${inv}`), facts), inv).toContain(
        "Life's send guard refused this"
      );
    }
  }
  for (const prefix of [
    "bun apps/server/src/agent-service/life-entry.ts",
    "life",
    // The installed app's helper runs `pair` by hand since 28 Dec 2026.
    "/Applications/Life.app/Contents/Helpers/life",
    '"/Applications/Life.app/Contents/Helpers/life"',
    "'/Applications/Life.app/Contents/Helpers/life'",
    '"C:/Life/life.exe"',
  ]) {
    for (const inv of [
      "pair",
      '"pair"',
      "'pair' chief",
      '"memory" "delete"',
      '"--" "pair" "chief"',
      '"memory" "--" "delete"',
    ]) {
      expect(sendRefusalOf(bash(`${prefix} ${inv}`), facts), inv).toBeTruthy();
    }
    expect(
      sendRefusalOf(bash(`${prefix} change-directory-entry '{}'`), facts)
    ).toBeTruthy();
    expect(
      sendRefusalOf(bash(`${prefix} design set thread.body.size 17`), facts)
    ).toBeTruthy();
  }
  for (const allowed of [
    "web-address status",
    "web-address check example",
    "voice status",
    "chat-sync status",
    "imessage-automation status",
  ]) {
    expect(
      sendRefusalOf(bash(`bun life ${allowed}`), facts),
      allowed
    ).toBeUndefined();
  }
});

test("send-guard-mention: text that only names an owner write is still refused, quotes can run, and the refusal says how to go on", () => {
  for (const command of [
    'git commit -m "explain bun life memory correct"',
    "sh -c 'bun life ask hi'",
  ]) {
    expect(sendRefusalOf(bash(command), facts), command).toContain(
      "`git commit -F`"
    );
  }
  expect(
    sendRefusalOf(bash("git commit -F /tmp/message.txt"), facts)
  ).toBeUndefined();
});

describe("tool-rename-authority", () => {
  it("only registered agents may use the internal handoff", () => {
    for (const name of ["forward_owner_ask_to_agent"]) {
      const agentToolConnection = mcp(`agent_service__${name}`);
      expect(sendRefusalOf(agentToolConnection, facts)).toBeUndefined();
      expect(
        sendRefusalOf({ ...agentToolConnection, isHelper: true }, facts)
      ).toBeDefined();
    }
  });
  it("refuses the retired MCP namespace for writes", () => {
    for (const name of CONNECTOR_WRITES) {
      expect(sendRefusalOf(mcp(`desk__${name}`), facts)).toBeDefined();
    }
  });
  it("refuses connector writes in full and shortened forms", () => {
    for (const name of CONNECTOR_WRITES) {
      expect(sendRefusalOf(mcp(`life__${name}`), facts)).toBeDefined();
      expect(
        sendRefusalOf(mcp(`life__${name.slice(0, -1)}_0123456789ab`), facts)
      ).toBeDefined();
    }
  });
});

test("Windows Claude checks PowerShell commands and logs only their actions", () => {
  const call = (command: string) => ({
    tool_input: { command },
    tool_name: "PowerShell",
  });
  for (const command of [
    "LIFE.EXE ASK hi",
    '& "C:\\Life App\\life.exe" sign-in claude',
  ]) {
    expect(sendRefusalOf(call(command), facts)).toBeDefined();
  }
  expect(sendRefusalOf(call("Get-Location"), facts)).toBeUndefined();
  expect(agentActOf(call("Set-Content confidential value"))).toEqual({
    target: "Set-Content",
    tool: "PowerShell",
  });
});

test("a task delegated under a scope that limits its recipients names one of them, else it is refused; scoped and UNLINKED turns block outbound peer calls and unverified task_status/task_cancel", () => {
  const tool = "mcp__t3-code__delegate_task";
  const ctx = {
    isLocalTask: (taskId: string) => taskId === "local-task-1",
    t3EnvironmentId: "env-self",
  };
  const to = (providerInstanceId?: string, environmentId?: string) => ({
    target:
      providerInstanceId !== undefined || environmentId !== undefined
        ? {
            ...(environmentId !== undefined ? { environmentId } : {}),
            ...(providerInstanceId !== undefined && providerInstanceId !== ""
              ? { providerInstanceId }
              : {}),
          }
        : undefined,
    task: "x",
  });
  expect(
    delegationRefusalOf(tool, to("codex"), undefined, ctx)
  ).toBeUndefined();
  expect(
    delegationRefusalOf(tool, to("codex", "env-peer"), undefined, ctx)
  ).toBeUndefined();
  expect(
    delegationRefusalOf(tool, to("codex"), ["codex"], ctx)
  ).toBeUndefined();
  expect(
    delegationRefusalOf(tool, to("codex", "env-self"), ["codex"], ctx)
  ).toBeUndefined();
  expect(
    delegationRefusalOf(
      tool,
      { target: JSON.stringify({ providerInstanceId: "codex" }), task: "x" },
      ["codex"],
      ctx
    )
  ).toBeUndefined();
  expect(delegationRefusalOf(tool, to("pi"), ["codex"], ctx)).toContain(
    "lets only codex see it"
  );
  // Same-named provider instance on another host is still refused while scoped.
  expect(
    delegationRefusalOf(tool, to("codex", "env-peer"), ["codex"], ctx)
  ).toContain("on this Mac");
  expect(
    delegationRefusalOf(tool, to("codex", "env-self"), ["codex"], {})
  ).toContain("on this Mac");
  expect(
    delegationRefusalOf(
      tool,
      { target: "{not json", task: "x" },
      ["codex"],
      ctx
    )
  ).toContain("readable local");
  // Naming none leaves T3 to pick: refused, since its pick is not known here.
  expect(delegationRefusalOf(tool, to(), ["codex"], ctx)).toBeDefined();
  // Scoped turns refuse peer work tools and peer-targeted discovery (which forward caller/matter title).
  for (const [peerTool, input] of [
    ["mcp__t3-code__t3_thread_list", { environmentId: "env-peer" }],
    ["mcp__t3-code__t3_thread_launch", { environmentId: "env-peer" }],
    ["mcp__t3-code__t3_thread_send", { environmentId: "env-peer" }],
    ["mcp__t3-code__t3_environment_read", { environmentId: "env-peer" }],
    ["mcp__t3-code__orchestrator_capabilities", { environmentId: "env-peer" }],
  ] as const) {
    expect(
      delegationRefusalOf(peerTool, input, ["codex"], ctx),
      `scoped ${peerTool}`
    ).toBeDefined();
    expect(
      delegationRefusalOf(peerTool, input, UNLINKED, ctx),
      `unlinked ${peerTool}`
    ).toBeDefined();
  }
  // Local discovery (no outbound peer call) stays allowed on scoped turns.
  for (const [localTool, input] of [
    ["mcp__t3-code__t3_environment_links", {}],
    ["mcp__t3-code__t3_environment_read", {}],
    ["mcp__t3-code__t3_environment_read", { environmentId: "env-self" }],
    ["mcp__t3-code__orchestrator_capabilities", {}],
    ["mcp__t3-code__orchestrator_capabilities", { environmentId: "env-self" }],
  ] as const) {
    expect(
      delegationRefusalOf(localTool, input, ["codex"], ctx),
      localTool
    ).toBeUndefined();
  }
  // task_status / task_cancel: allowed on scoped turns ONLY for a verified local task of this turn; UNLINKED always refused.
  for (const statusTool of [
    "mcp__t3-code__task_status",
    "mcp__t3-code__task_cancel",
  ]) {
    expect(
      delegationRefusalOf(
        statusTool,
        { taskId: "local-task-1" },
        ["codex"],
        ctx
      ),
      `local ${statusTool}`
    ).toBeUndefined();
    expect(
      delegationRefusalOf(
        statusTool,
        { taskId: "earlier-remote-task" },
        ["codex"],
        ctx
      ),
      `earlier remote ${statusTool}`
    ).toContain("local delegated tasks");
    expect(
      delegationRefusalOf(statusTool, {}, ["codex"], ctx),
      `missing taskId ${statusTool}`
    ).toContain("local delegated tasks");
    expect(
      delegationRefusalOf(
        statusTool,
        { taskId: "local-task-1" },
        UNLINKED,
        ctx
      ),
      `unlinked ${statusTool}`
    ).toBeDefined();
  }
  expect(delegationRefusalOf("Bash", to("pi"), ["codex"], ctx)).toBeUndefined();
});

test("isolated threads keep the matching main and read-only protections", () => {
  const main = "life-isolated-main-one";
  const reads = "life-isolated-reads-two";
  expect(mainHelperRefusalOf(main, "delegate_task")).toBeTruthy();
  expect(providerAskRefusalOf(main, "ask_user_question")).toEqual(
    providerAskRefusalOf("life-main-one", "ask_user_question")
  );
  expect(readsRefusalOf(reads, "Bash")).toBeTruthy();
  expect(
    readsRefusalOf(reads, "mcp__agent_service__read_agent_turn_context")
  ).toBeUndefined();
});
