import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_ACTS_ENV } from "../../core/agent-acts";
import { AGENT_POST_SIGNATURE, OWNER_WRITES } from "../../core/names";
import { CODEX } from "../../core/platform";
import { exec } from "../../core/proc";
import { CODEX_GUARD_KEY, readCodexHooksTrust } from "./codex/codex-sessions";
import { markTurnStopped } from "./plan-spending";
import {
  agentActOf,
  type GuardedCall,
  programsOf,
  SEND_GUARD_HOOK,
  SPENDING_STOPS_ENV,
  sendRefusalOf,
} from "./send-guard";

const SHA256 = /^sha256:[0-9a-f]{64}$/;

// The send guard over a table of made-up tool calls: each kind of send refused, reads, drafts and his own mail let through.

const facts = {
  ownAddresses: ["owner@example.com", "owner@work.example"],
  postRepos: ["acme/hub"],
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
    "claude_ai_Life__answer_decision",
    "2dc4e169_2994__request_decision",
    "x__change_directory_entry",
    "x__change_registered_agent",
    "x__change_todo_item",
    "x__correct_memory",
    "x__tell_life",
    "x__ask_main_session",
    // A server id holding `__` is not the door, however it starts.
    "desk__x__request_decision",
    // Codex's shortened names (`<what is left>_<12 hex>`): a write cut to fit, told apart from a twin, or cut whole.
    "codex_apps__a_long_life_connector_name__change_registe_0123456789ab",
    "codex_apps__life__tell_life_abcdef012345",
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
  // A server id holding `__` is not the door, however it starts.
  ["a send behind a door-like id", mcp("desk__x__send_message")],
  // Only Life work's hand-off passes: any other send-named tool, even at the door, is refused.
  ["a send named at the door", mcp("desk__send_message", { text: "hi" })],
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
    "a browser opening Gmail",
    mcp("playwriter__execute", {
      code: "page.goto('https://mail.google.com')",
    }),
  ],
  ["a shell opening a DM", bash("open https://www.instagram.com/direct/t/1")],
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
    "his instruction deleted from a shell",
    bash("bun life instructions delete ins_0123456789ab --said t"),
  ],
  [
    "his word from a shell, its env cleared",
    bash(
      "env -u LIFE_DESK_AGENT bun apps/server/src/desk/life-entry.ts ask hi"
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
  [
    "a signed post chained to an unlisted repo",
    bash(
      `gh issue comment 1 --repo acme/hub --body "x\n${AGENT_POST_SIGNATURE}" && gh issue comment 2 --repo other/x --body hi`
    ),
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
  [
    "a comment on a repo not listed",
    bash(
      `gh issue comment 3 --repo other/repo --body "x\n${AGENT_POST_SIGNATURE}"`
    ),
  ],
  [
    "a comment with no repo named",
    bash(`gh issue comment 3 --body "x\n${AGENT_POST_SIGNATURE}"`),
  ],
  ["a comment unsigned", bash(`gh pr comment 3 --repo acme/hub --body "x"`)],
  [
    "a comment from a file",
    bash("gh issue create --repo acme/hub --title t --body-file b.md"),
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
  ["his connector's read", mcp("claude_ai_Life__read_inbox")],
  [
    "his connector's read, shortened by Codex",
    mcp("codex_apps__a_long_life_connector_name__read_matt_0123456789ab"),
  ],
  ["his connector's read, shortened by pi", mcp("life__read_matt_0123abcd")],
  ["Life's own card", mcp("desk__request_decision", { question: "Send?" })],
  [
    "a web page",
    mcp("claude-in-chrome__navigate", { url: "https://example.com" }),
  ],
  ["computer use on Notes", mcp("computer-use__app_type", { app: "Notes" })],
  ["a command", bash("ls ~/Documents && git status")],
  ["gog reading mail", bash("gog --account x gmail search 'from:y'")],
  [
    "resend to him",
    bash("resend emails send --to owner@example.com --from a@send.example"),
  ],
  [
    "a signed comment on his listed repo",
    bash(
      `gh issue comment 3 --repo acme/hub --body "Found it.\n${AGENT_POST_SIGNATURE}"`
    ),
  ],
  ["reading issues", bash("gh issue list --repo other/repo")],
  [
    "a note written with a messaging link in it",
    {
      tool_input: { content: "https://wa.me/15550100", path: "n.md" },
      tool_name: "write",
    },
  ],
];

test("every kind of send is refused, with a reason that names a card", () => {
  for (const [what, call] of REFUSED) {
    expect([what, sendRefusalOf(call, facts)]).toEqual([
      what,
      expect.stringContaining("Life's send guard refused this"),
    ]);
  }
});

test("reads, drafts, Life's own card and what goes to him alone are let through", () => {
  for (const [what, call] of LET_THROUGH) {
    expect([what, sendRefusalOf(call, facts)]).toEqual([what, undefined]);
  }
});

test("a refused GitHub post says what to fix", () => {
  expect(
    sendRefusalOf(bash(`gh pr comment 3 --repo acme/hub --body "x"`), facts)
  ).toContain(AGENT_POST_SIGNATURE);
});

test("the hook's own command: exit 2 with the reason for a send, 0 for a read, 2 when its facts are missing (fails closed)", async () => {
  const run = (call: GuardedCall, env: Record<string, string>) =>
    exec(["sh", "-c", SEND_GUARD_HOOK.command], {
      env: {
        LIFE_BUN: process.execPath,
        LIFE_SEND_GUARD: join(import.meta.dir, "send-guard-hook.ts"),
        PATH: process.env.PATH ?? "",
        ...env,
      },
      stdin: JSON.stringify(call),
    });
  const withFacts = { LIFE_SEND_FACTS: JSON.stringify(facts) };
  const send = await run(bash("imsg send --to +15550100 hi"), withFacts);
  expect([send.code, send.stderr]).toEqual([
    2,
    expect.stringContaining("a send command"),
  ]);
  expect((await run(bash("ls"), withFacts)).code).toBe(0);
  expect((await run(bash("ls"), {})).code).toBe(2);
  expect(
    (await run(bash("ls"), { ...withFacts, LIFE_SEND_GUARD: "" })).code
  ).toBe(2);
});

test("a helper's call to the door is refused, the agent's own and a helper's other calls are not", async () => {
  const door = { tool_input: {}, tool_name: "mcp__desk__finish" };
  expect(sendRefusalOf({ ...door, isHelper: true }, facts)).toContain(
    "a helper at the door"
  );
  expect(sendRefusalOf(door, facts)).toBeUndefined();
  // Codex runs the guard on every tool its matcher names: MCP servers' too, the door's and any other.
  for (const tool of ["mcp__desk__finish", "mcp__made_up__send", "Bash"]) {
    expect(new RegExp(`^(${SEND_GUARD_HOOK.matcher})$`).test(tool)).toBe(true);
  }
  expect(
    sendRefusalOf({ ...bash("ls"), isHelper: true }, facts)
  ).toBeUndefined();
  // Codex: the hook tells a helper by its session file's first line, which names its parent thread.
  const dir = mkdtempSync(join(tmpdir(), "life-codex-session-"));
  const fileOf = (meta: object) => {
    const file = join(dir, `${crypto.randomUUID()}.jsonl`);
    writeFileSync(
      file,
      `${JSON.stringify({ payload: meta, type: "session_meta" })}\n`
    );
    return file;
  };
  const run = (transcript_path: string) =>
    exec(["sh", "-c", SEND_GUARD_HOOK.command], {
      env: {
        LIFE_BUN: process.execPath,
        LIFE_SEND_FACTS: JSON.stringify(facts),
        LIFE_SEND_GUARD: join(import.meta.dir, "send-guard-hook.ts"),
        PATH: process.env.PATH ?? "",
      },
      stdin: JSON.stringify({ ...door, transcript_path }),
    });
  const helper = fileOf({
    id: "t2",
    parent_thread_id: "t1",
    thread_source: "subagent",
  });
  expect((await run(helper)).code).toBe(2);
  expect((await run(fileOf({ id: "t1", parent_thread_id: null }))).code).toBe(
    0
  );
  expect((await run(join(dir, "missing.jsonl"))).code).toBe(0);
});

test("the hook keeps a call once it ran (Codex's `PostToolUse`) as an act, a helper's under its parent thread; a call only asked, or a read, is none", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-agent-acts-"));
  const acts = join(dir, "agent-acts.jsonl");
  const helper = join(dir, "helper.jsonl");
  writeFileSync(
    helper,
    `${JSON.stringify({ payload: { id: "t2", parent_thread_id: "t1", thread_source: "subagent" }, type: "session_meta" })}\n`
  );
  const run = (call: object) =>
    exec(["sh", "-c", SEND_GUARD_HOOK.command], {
      env: {
        [AGENT_ACTS_ENV]: acts,
        LIFE_BUN: process.execPath,
        LIFE_SEND_FACTS: JSON.stringify(facts),
        LIFE_SEND_GUARD: join(import.meta.dir, "send-guard-hook.ts"),
        PATH: process.env.PATH ?? "",
      },
      stdin: JSON.stringify(call),
    });
  const ran = { hook_event_name: "PostToolUse" };
  // Asked: the guard lets it through, nothing is kept yet.
  expect((await run({ ...bash("rm a.txt"), session_id: "t1" })).code).toBe(0);
  await run({ ...bash("rm a.txt"), ...ran, session_id: "t1" });
  await run({
    ...bash("rm b.txt"),
    ...ran,
    session_id: "t2",
    transcript_path: helper,
  });
  await run({ ...bash("ls"), ...ran, session_id: "t1" });
  expect(
    (await run({ ...bash("imsg send --to +15550100 hi"), session_id: "t1" }))
      .code
  ).toBe(2);
  // After a call, the hook never fails it, even unreadable.
  expect((await run({ ...ran, tool_name: 1 })).code).toBe(0);
  expect(
    readFileSync(acts, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .map((a) => [a.session, a.target])
  ).toEqual([
    ["t1", "rm"],
    ["t1", "rm"],
  ]);
});

test("a Codex turn past its spending stop has every call but the door's refused with its line, by its mark; any other turn's pass", async () => {
  const stops = mkdtempSync(join(tmpdir(), "life-spending-stops-"));
  markTurnStopped("turn-1", "This work has used 2.50 dollars.", stops);
  const run = (call: object) =>
    exec(["sh", "-c", SEND_GUARD_HOOK.command], {
      env: {
        LIFE_BUN: process.execPath,
        LIFE_SEND_FACTS: JSON.stringify({ ownAddresses: [], postRepos: [] }),
        LIFE_SEND_GUARD: join(import.meta.dir, "send-guard-hook.ts"),
        [SPENDING_STOPS_ENV]: stops,
        PATH: process.env.PATH ?? "",
      },
      stdin: JSON.stringify(call),
    });
  const ls = { tool_input: { command: "ls" }, tool_name: "Bash" };
  const refused = await run({ ...ls, turn_id: "turn-1" });
  expect(refused.code).toBe(2);
  expect(refused.stderr).toContain("This work has used 2.50 dollars.");
  expect(
    (
      await run({
        tool_input: {},
        tool_name: "mcp__desk__finish",
        turn_id: "turn-1",
      })
    ).code
  ).toBe(0);
  expect((await run({ ...ls, turn_id: "turn-2" })).code).toBe(0);
  expect((await run({ ...ls, turn_id: "../turn-1" })).code).toBe(0);
});

test.skipIf(!(await Bun.file(CODEX).exists()))(
  "the pinned Codex gives the guard's hooks before and after a call a hash to trust, from an empty home",
  async () => {
    const home = mkdtempSync(join(tmpdir(), "life-codex-"));
    const trust = await readCodexHooksTrust(CODEX, {
      CODEX_HOME: home,
      HOME: home,
    });
    expect(Object.keys(trust)).toEqual([
      CODEX_GUARD_KEY,
      CODEX_GUARD_KEY.replace("pre_tool_use", "post_tool_use"),
    ]);
    expect(Object.values(trust)).toEqual(
      new Array(2).fill({ trusted_hash: expect.stringMatching(SHA256) })
    );
  },
  30_000
);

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
  for (const tool_name of [
    "mcp__made_up__read_page",
    "mcp__desk__finish",
    "mcp__life_connector__read_chats",
    "Read",
    "WebFetch",
  ]) {
    expect(agentActOf({ tool_input: { url: "u" }, tool_name })).toBeUndefined();
  }
});

test("every command that writes as him is refused in an agent's shell", () => {
  const calls = Object.entries(OWNER_WRITES).flatMap(([command, verbs]) =>
    verbs === true ? [command] : verbs.map((v) => `${command} ${v}`)
  );
  expect(calls.length).toBeGreaterThan(1);
  for (const c of calls) {
    expect(sendRefusalOf(bash(`bun life ${c} x --said x`), facts)).toBeTruthy();
  }
});

// Regression case: send-guard-refuses-agent-post-repos.
test("send-guard-refuses-agent-post-repos: an agent never changes the repos it may post to, however it runs the CLI", () => {
  for (const command of [
    "bun life send-guard repos add acme/site --said 'let it post' --yes",
    "cd ~/Life && bun apps/server/src/desk/life-entry.ts send-guard repos remove acme/site --said x --yes",
    "life send-guard  repos add acme/site --said x",
  ]) {
    expect([command, sendRefusalOf(bash(command), facts)]).toEqual([
      command,
      expect.any(String),
    ]);
  }
  // Reading what Life lets through is not a write.
  expect(
    sendRefusalOf(bash("bun life settings list agents"), facts)
  ).toBeUndefined();
});

test("owner-write-directory-design: all shell forms refuse directory, design and setup language writes", () => {
  for (const prefix of [
    "bun life",
    "bun apps/server/src/desk/life-entry.ts",
    "life",
  ]) {
    for (const write of [
      "change-directory-entry '{}'",
      "setup-languages '[\"English\"]'",
      ...["set", "reset-all", "undo", "save", "publish"].map(
        (verb) => `design ${verb} x --said x`
      ),
    ]) {
      expect(sendRefusalOf(bash(`${prefix} ${write}`), facts)).toBeTruthy();
    }
  }
});

test("settings-final-owner-write-gates: setup and pairing shell bypasses are refused", () => {
  for (const command of ["pair --link", "pair list", "pair agent"]) {
    expect(
      sendRefusalOf(bash(`bun life ${command}`), facts),
      command
    ).toBeTruthy();
  }
  for (const verb of ["status", "check example"]) {
    expect(
      sendRefusalOf(bash(`bun life web-address ${verb}`), facts)
    ).toBeUndefined();
  }
});

test("settings-owner-write-remaining-gates: credential and live-proof commands belong to the owner", () => {
  for (const command of [
    "voice key elevenLabsKey",
    "voice sign-in-chatgpt",
    "sign-in claude",
    "chat-sync join-proof",
    "chat-sync double-puppet",
    "imessage-automation off",
    "imessage-automation check",
  ]) {
    expect(
      sendRefusalOf(bash(`bun life ${command}`), facts),
      command
    ).toBeTruthy();
  }
  for (const command of [
    "voice status",
    "chat-sync status",
    "imessage-automation status",
  ]) {
    expect(
      sendRefusalOf(bash(`bun life ${command}`), facts),
      command
    ).toBeUndefined();
  }
});

test("send-guard-owner-writes-all-forms: every OWNER_WRITES entry is refused in 4 shell forms", () => {
  for (const [command, verbs] of Object.entries(OWNER_WRITES)) {
    const lines =
      verbs === true
        ? [
            `bun life ${command}`,
            `bun life -- ${command}`,
            `bun life ${command} --`,
            `bun life ${command} --yes`,
          ]
        : verbs.flatMap((verb) => [
            `bun life ${command} ${verb}`,
            `bun life -- ${command} ${verb}`,
            `bun life ${command} -- ${verb}`,
            `bun life ${command} --yes ${verb}`,
          ]);
    for (const line of lines) {
      expect(sendRefusalOf(bash(line), facts), line).toContain(
        "Life's send guard refused this"
      );
    }
  }
});
