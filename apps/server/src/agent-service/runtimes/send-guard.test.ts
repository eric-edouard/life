import { describe, expect, it, test } from "bun:test";

import { CONNECTOR_WRITES, OWNER_WRITES } from "../../core/write-allowlists";
import type { GuardedCall } from "./send-guard";
import {
  agentActOf,
  delegationRefusalOf,
  programsOf,
  READS_THREAD,
  readsRefusalOf,
  sendRefusalOf,
} from "./send-guard";

// The send guard over a table of made-up tool calls: each kind of send refused, reads, drafts and his own mail let through.

const facts = {
  ownAddresses: ["owner@example.com", "owner@work.example"],
};
const bash = (command: string): GuardedCall => ({
  tool_input: { command },
  tool_name: "Bash",
});
const mcp = (name: string, input: unknown = {}): GuardedCall => ({
  tool_input: input,
  tool_name: `mcp__${name}`,
});

const REFUSED: [string, GuardedCall][] = [
  [
    "a web fetch of a messaging site (neither shell nor MCP)",
    {
      tool_input: { url: "https://web.whatsapp.com/" },
      tool_name: "web_fetch",
    },
  ],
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
  ["a mail connector's send", mcp("0f00__send_message", { to: ["a@b.co"] })],
  ["a mail connector's reply", mcp("0f00__reply", { body: "ok" })],
  ["a mail connector's forward", mcp("0f00__forward")],
  ["Codex's Gmail plugin send", mcp("codex_apps__gmail_send_email")],
  ["Beeper's send", mcp("beeper__send_message", { chatID: "x" })],
  // A server id holding `__` is not the agent tool server, however it starts.
  ["a send behind a door-like id", mcp("agent_service__x__send_message")],
  // Any send-named tool is refused, even through the agent tool server.
  [
    "a send named through the agent tool server",
    mcp("agent_service__send_message", { text: "hi" }),
  ],
  ["an answer to an invitation", mcp("cal__respond_to_event")],
  [
    "an event inviting someone",
    mcp("cal__create_event", { attendees: ["friend@example.org"] }),
  ],
  [
    "an event update inviting someone",
    mcp("cal__update_event", { attendees: [{ email: "friend@example.org" }] }),
  ],
  [
    "a browser opening WhatsApp",
    mcp("claude-in-chrome__navigate", { url: "https://web.whatsapp.com/" }),
  ],
  [
    "playwriter CLI opening WhatsApp",
    bash(
      `playwriter -s 1 -e 'await state.page.goto("https://web.whatsapp.com")'`
    ),
  ],
  [
    "computer use on Messages",
    mcp("computer-use__app_type", { app: "Messages" }),
  ],
  ["agent-desktop on WhatsApp", bash("agent-desktop type --app WhatsApp hi")],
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
  ["gog's mail send", bash("gog --account x gmail send --to a@b.co --body hi")],
  [
    "gog's mail reply",
    bash("gog --account x gmail reply --thread t --body ok"),
  ],
  ["gog's mail forward", bash("gog gmail forward --id m --to a@b.co")],
  [
    "gog's event with attendees",
    bash("gog calendar create --attendees friend@example.org --title t"),
  ],
  [
    "resend to a display name",
    bash(
      'resend emails send --to "Bob <bob@example.org>" --from a@send.example'
    ),
  ],
  [
    "resend to a list after one of his",
    bash("resend emails send --to owner@example.com bob@example.org"),
  ],
  ["imsg", bash("imsg send --to +15550100 'hi'")],
  [
    "imessage-cli",
    bash("imessage-cli react C0FFEE12-CAFE-4BAD-8ACE-1234FACE5678 heart"),
  ],
  [
    "iMessage automation's live test",
    bash("bun life imessage-automation check"),
  ],
  [
    "osascript telling Messages to send",
    bash(
      `osascript -e 'tell application "Messages" to send "hi" to buddy "x"'`
    ),
  ],
  [
    "resend to someone else",
    bash("resend emails send --to friend@example.org --from a@send.example"),
  ],
  [
    "resend to him and someone else",
    bash("resend emails send --to owner@example.com,friend@example.org"),
  ],
  [
    "resend with no recipient named",
    bash("resend emails send --file mail.json"),
  ],
  // Every way a shell opens WhatsApp's page.
  ...[
    "open https://wa.me/15550100",
    'cd /tmp && open "https://web.whatsapp.com"',
    "osascript -e 'open location \"https://web.whatsapp.com\"'",
    "npx agent-browser open https://web.whatsapp.com",
    "Start-Process https://wa.me/15550100",
    "cmd /c start https://wa.me/15550100",
    "bash -lc open https://web.whatsapp.com",
    "bash -lc 'open https://web.whatsapp.com'",
    "bun x playwriter -s 1 -e 'goto(\"https://web.whatsapp.com\")'",
    // The web-automation skill's own forms: a quoted path, and Safari's MCP fed the address.
    `"$HOME/.bun/bin/playwriter" -s 1 -e 'goto("https://web.whatsapp.com")'`,
    "echo https://web.whatsapp.com | /usr/bin/safaridriver --mcp",
  ].map((command): [string, GuardedCall] => [command, bash(command)]),
  [
    "the skill's quoted playwriter path in PowerShell",
    {
      tool_input: {
        command: `& "$env:USERPROFILE\\.bun\\bin\\playwriter" -s 1 -e 'goto("https://web.whatsapp.com")'`,
      },
      tool_name: "PowerShell",
    },
  ],
  [
    "a Playwriter tool",
    mcp("playwriter__execute", { code: 'goto("https://web.whatsapp.com")' }),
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
    "playwriter CLI on a normal website",
    bash(`playwriter -s 1 -e 'await state.page.goto("https://example.com")'`),
  ],
  ["computer use on Notes", mcp("computer-use__app_type", { app: "Notes" })],
  // His word of 24 Dec 2026 ("cut it back"): only Messages and WhatsApp stay closed.
  ...["Telegram", "LINE", "Messenger", "Mail", "Signal", "Beeper"].map(
    (app): [string, GuardedCall] => [
      `computer use on ${app}`,
      mcp("computer-use__app_type", { app }),
    ]
  ),
  ...[
    "https://mail.google.com",
    "https://www.instagram.com/direct/t/1",
    "https://www.messenger.com",
    "https://web.telegram.org",
    "https://www.linkedin.com/messaging",
    "https://chat.line.biz",
  ].map((url): [string, GuardedCall] => [
    `a shell opening ${url}`,
    bash(`open ${url}`),
  ]),
  ["a command", bash("ls ~/Documents && git status")],
  ["gog reading mail", bash("gog --account x gmail search 'from:y'")],
  [
    "resend to him",
    bash("resend emails send --to owner@example.com --from a@send.example"),
  ],
  // Naming WhatsApp's address opens nothing.
  ...[
    "rg -n wa.me apps",
    'grep -rn "web.whatsapp.com" apps',
    "git log -S web.whatsapp.com",
  ].map((command): [string, GuardedCall] => [command, bash(command)]),
  [
    "a web search naming WhatsApp's address",
    { tool_input: { query: "wa.me link format" }, tool_name: "web_search" },
  ],
  [
    "a note written with a messaging link in it",
    {
      tool_input: { content: "https://wa.me/15550100", path: "n.md" },
      tool_name: "write",
    },
  ],
];

describe("send restrictions", () => {
  it("every kind of send is refused, with a reason that names a card", () => {
    for (const [what, call] of REFUSED) {
      expect([what, sendRefusalOf(call, facts)]).toEqual([
        what,
        expect.stringContaining("Life's send guard refused this"),
      ]);
    }
  });

  it("reads, drafts, Life's own card and what goes to him alone are let through", () => {
    for (const [what, call] of LET_THROUGH) {
      expect([what, sendRefusalOf(call, facts)]).toEqual([what, undefined]);
    }
  });
});
// Regression case: t3-orchestration-tools-listed. T3 gives every session its own server, whatever the runtime: no
// agent launches, steers, waits on or reads a T3 thread, schedules, or changes T3's servers, under any form of the name.
test("t3-orchestration-tools-listed: every T3 tool but a local task is refused on every runtime's name for it; Life's and other tools are not", () => {
  for (const [tool, input] of [
    ["mcp__t3-code__t3_thread_launch", {}],
    ["mcp__t3-code__schedule_task", {}],
    ["mcp__t3-code__t3_mcp_server_update", {}],
    ["mcp__t3_code__t3_thread_read", {}],
    ["mcp__t3-code-direct__t3_thread_wait", {}],
  ] as const) {
    const refusal = sendRefusalOf(
      { tool_input: input, tool_name: tool },
      facts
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
      { ...facts, owner: "Avery" }
    )
  ).toContain("Avery's personal T3");
  // A wait for a background command says what holds here: it dies with the turn (a promised render did, 23 Dec 2026).
  expect(
    sendRefusalOf(
      { tool_input: {}, tool_name: "mcp__t3-code__t3_background_wait" },
      facts
    )
  ).toContain("Stay in the turn until the command is done");
  for (const [tool, input] of [
    // A task in another environment leaves the Mac; a target the guard can't read might.
    [
      "mcp__t3-code__delegate_task",
      { mode: "wait", target: { environmentId: "env_1" }, task: "x" },
    ],
    [
      "mcp__t3-code__delegate_task",
      { mode: "wait", target: '{"environmentId":"env_1"}', task: "x" },
    ],
    ["mcp__t3-code__delegate_task", { target: "{not json", task: "x" }],
    ["mcp__t3-code__orchestrator_capabilities", { environmentId: "env_1" }],
  ] as const) {
    expect(
      sendRefusalOf({ tool_input: input, tool_name: tool }, facts)
    ).toContain("T3's own tools");
  }
  // Full-power turns keep normal local access to the owner's personal T3 via the `t3` CLI; read-only turns still refuse Bash.
  for (const command of [
    "t3 thread list --project /tmp/demo",
    "t3 thread show thr_123",
    't3 thread start --project /tmp/demo "hello"',
    't3 thread send thr_123 "follow up"',
  ]) {
    expect(sendRefusalOf(bash(command), facts)).toBeUndefined();
  }
  expect(readsRefusalOf(`${READS_THREAD}1`, "Bash")).toContain("read-only");
  for (const [tool, input] of [
    [
      "mcp__t3-code__delegate_task",
      { mode: "wait", target: { providerInstanceId: "codex" }, task: "x" },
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
    ["mcp__t3-code__orchestrator_capabilities", {}],
    ["mcp__t3_code__task_status", { taskId: "t1" }],
    ["mcp__t3-code-direct__task_cancel", { taskId: "t1" }],
  ] as const) {
    expect(
      sendRefusalOf({ tool_input: input, tool_name: tool }, facts)
    ).toBeUndefined();
  }
  for (const tool of [
    "mcp__agent_service__finish_assignment",
    "mcp__life_connector__read_day",
    "mcp__t3docs__search",
    "mcp__made_up_t3_code__read",
  ]) {
    expect(
      sendRefusalOf({ tool_input: {}, tool_name: tool }, facts)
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
  ]) {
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

describe("tool-rename-authority", () => {
  it("only registered agents may use the internal handoff", () => {
    for (const name of ["forward_owner_ask_to_agent"]) {
      const agentToolConnection = mcp(`agent_service__${name}`);
      expect(sendRefusalOf(agentToolConnection, facts)).toBeUndefined();
      expect(
        sendRefusalOf({ ...agentToolConnection, isHelper: true }, facts)
      ).toBeDefined();
      expect(sendRefusalOf(mcp(`other__${name}`), facts)).toBeDefined();
      expect(
        sendRefusalOf(mcp(`agent_service__other__${name}`), facts)
      ).toBeDefined();
    }
  });
  it("refuses the retired MCP namespace for handoffs and writes", () => {
    for (const name of ["forward_owner_ask_to_agent", ...CONNECTOR_WRITES]) {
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
    "GOG.EXE GMAIL SEND",
    '& "C:\\Life App\\life.exe" sign-in claude',
    "Send-MailMessage -Subject hello",
    "resend.exe emails send --to other@example.com",
  ]) {
    expect(sendRefusalOf(call(command), facts)).toBeDefined();
  }
  expect(sendRefusalOf(call("Get-Location"), facts)).toBeUndefined();
  expect(agentActOf(call("Set-Content confidential value"))).toEqual({
    target: "Set-Content",
    tool: "PowerShell",
  });
});

test("a task delegated under a scope that limits its recipients names one of them, else it is refused; no scope limits nothing", () => {
  const tool = "mcp__t3-code__delegate_task";
  const to = (providerInstanceId?: string) => ({
    target:
      providerInstanceId !== undefined && providerInstanceId !== ""
        ? { providerInstanceId }
        : undefined,
    task: "x",
  });
  expect(delegationRefusalOf(tool, to("codex"), undefined)).toBeUndefined();
  expect(delegationRefusalOf(tool, to("codex"), ["codex"])).toBeUndefined();
  expect(
    delegationRefusalOf(
      tool,
      { target: JSON.stringify({ providerInstanceId: "codex" }), task: "x" },
      ["codex"]
    )
  ).toBeUndefined();
  expect(delegationRefusalOf(tool, to("pi"), ["codex"])).toContain(
    "lets only codex see it"
  );
  // Naming none leaves T3 to pick: refused, since its pick is not known here.
  expect(delegationRefusalOf(tool, to(), ["codex"])).toBeDefined();
  expect(
    delegationRefusalOf("mcp__t3-code__task_status", {}, ["codex"])
  ).toBeUndefined();
  expect(delegationRefusalOf("Bash", to("pi"), ["codex"])).toBeUndefined();
});
