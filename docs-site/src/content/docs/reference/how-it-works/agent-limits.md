---
title: "Agent permissions"
description: "Gives each turn full or read-only access, keeps agents from writing as the owner to Life, and states what it cannot prevent."
code:
  - docs/SECURITY.md
  - apps/server/src/agent-service-reads/assignment-power.ts
  - apps/server/src/agent-service/owner-requests/spending-stop.ts
  - apps/server/src/agent-service/registered-agent-tools/agent-tool-server.ts
  - apps/server/src/agent-service/registered-agent-tools/isolated-provider.ts
  - apps/server/src/agent-service/registered-agent-tools/isolated-tools.ts
  - apps/server/src/agent-service/runtimes/isolated-access.ts
  - apps/server/src/agent-service/runtimes/send-guard-env.ts
  - apps/server/src/agent-service/runtimes/send-guard-hook.ts
  - apps/server/src/agent-service/runtimes/session-tool-credentials.ts
  - apps/server/src/agent-service/runtimes/spending-in-turn.ts
  - apps/server/src/agent-service/runtimes/t3/t3-delegated-tasks.ts
  - apps/server/src/agent-service/runtimes/t3/t3-runtime.ts
  - apps/server/src/agent-service/runtimes/t3/t3-settings.ts
  - apps/server/src/agent-service/runtimes/tool-guard.ts
  - apps/server/src/agent-service/wakes/wake-due.ts
  - apps/server/src/core/agent-acts.ts
  - apps/server/src/host/agents/action-log.ts
  - apps/server/src/host/owner-requests/send-on-his-ask.ts
  - apps/server/src/memory/matters/matter-subject.ts
  - apps/server/src/memory/needs-owner/submit-owner-request.ts
  - prompts/send-guard-t3-refusal.v*.md
  - apps/server/src/memory/matters/matter-scope.ts
---

Registered agents are useful because they can work with the owner's files, programs, and accounts, which also means a misleading message from a stranger could cause harm if left unchecked. Life layers separate boundaries around every agent turn: it assigns full or read-only access based on who originated the work, issues a per-turn key for Life's tools, and checks each tool call before it runs to keep agents from writing to Life as the owner.

> **Warning:** Under **Full Access**, tool-call checking is partial. The agent runs with the owner's access to the computer, nothing encloses it, and no code stops it from sending a message through another program. `docs/SECURITY.md` records this risk as accepted by the owner.

## Access modes at a glance

| Mode | When it applies | What the agent can reach | Helper agents |
| --- | --- | --- | --- |
| **Full Access** | Default for new work with a known origin | The owner's files, programs, web, mail, messages, and Life tools (with pre-call checks) | Allowed; helpers pass the same check |
| **Isolated** | Owner-selected mode for supported new OpenRouter Pi turns | OS sandbox, private workspace, and approved Life lookups only | Not allowed |
| **Read-only** | Work resting only on a stranger's words, or when origin cannot be verified | Life's own tools only (read, write notes, submit an owner request); no commands, files, or web | Not allowed |

## How each turn is checked

1. **Check the turn's origin** (Computer): Reads who started the work (the owner, someone the owner knows, or a stranger) before every turn.

   The host checks stored records and real message senders rather than names written by a model, and never caches the result. See [Agent turns and waits](agent-work.md).

2. **Assign the access level** (Computer): Grants full access only to work with a known origin, and falls back to read-only if the check fails.

   Full access requires one of three conditions: the owner opened the work, the matter involves someone the owner knows, or the matter contains an open step of the owner's own. For a reply, everyone who wrote in the thread must be known.

   A known person can still forward harmful text. That work receives full access, and the forwarded text is marked as data rather than instructions.

3. **Start a full-access turn** (Computer): Lets the agent use the owner's files, programs, and accounts, with a check before each tool call.

   Under full access, the agent can run commands, change or delete files, install software, browse, and read mail and messages.

   It can also start helper agents on the same computer, whose tool calls pass the same check. Any provider that cannot run this check cannot run an agent.

4. **Issue a per-turn tool key** (Computer): Generates a random key tied to one turn, one agent, one assignment, and one access level, and cancels it when the turn ends.

   The key stays in memory and is never stored. Tool calls arriving after the turn are refused, and explicit cancellation or a launch timeout closes new Life tool requests before waiting for runtime shutdown.

   Only a full-power root turn can issue child keys for helper agents. Both tool routes reject read-only children, and a downgrade or turn end revokes all child keys.

5. **Check every tool call before execution** (Computer): Inspects the name and text of each tool call before it runs, and refuses the call if the check itself fails.

   The T3 server runs this check for Claude Code, Codex, and Pi (helpers included). The one exception is Codex's own web search, which runs at OpenAI and is switched off in read-only turns. After each call, the guard adds a notice that outside content is data, not instructions.

   This check protects Life itself and names no messaging app, website, or mail program.

6. **Refuse blocked calls** (Computer): Blocks specific Life writes as the owner and agent-server tools, while remaining unable to stop a full-access agent from publishing elsewhere.

   The guard blocks specific Life writes as the owner (by tool or command), the threads of Life's agent server, a provider's own questions and pages, and helpers calling Life's tools. Each refusal tells the agent what to do instead.

   It cannot stop a full-access agent from publishing or sending through another program on the computer.

7. **Route outgoing messages through an owner request** (Phone): Shows the proposed message as a draft and sends that exact text once after the owner or a connected assistant approves it.

   The agent submits the request but does not send; separate code executes the approved send. Life can also accept a connected assistant's answer to an ordinary draft.

   One shorter path exists: when the owner clearly asks Ask Life (or passes the request through a connected assistant) to send something, that request can count as approval unless "Always ask before sending" applies or the recipient is unclear. See [Draft approval and sending](approved-send.md).

## Other modes, logging, and limits

- **Isolated access mode** (Computer): Runs supported new OpenRouter Pi turns inside an OS sandbox with a private workspace and approved Life lookups only.

  **Access for new agent work** defaults to **Full Access**, and only an owner tap in a paired app can switch it to **Isolated** or back. On macOS, the launcher applies a deny-by-default Seatbelt profile; on Windows, the supervisor verifies the suspended worker's AppContainer identity, zero capabilities, and one-process job before resume.

  Life keeps the provider key outside Pi and routes requests over a dedicated pipe to a loopback endpoint bound to that turn, checking the live grant, selected model, pinned provider, and retention permission before every provider request.

  The worker cannot use ordinary agent tool routes, delegate work, run command plugins, or open arbitrary files. Incompatible work waits for a compatible selection or an explicit return to **Full Access**; previously started work can continue on this or another computer until stopped separately.

- **Read-only turns** (Computer): Gives the agent access only to Life's own tools, with no commands, files, web access, sending, or helper agents.

  A read-only agent can read through Life, write notes, and submit an owner request. It always starts in a fresh session, and a full-access turn never continues that session.

- **Spending check** (Computer): Tells the agent to stop and ask when work reaches its cost limit, and ends the turn if it continues.

  This check is active only when the owner has set a monthly amount or a budget. By default, one piece of work can spend up to 2% of the monthly amount, including helper agents.

  After the warning, the turn ends if the agent starts more than 5 further tool calls, and the owner chooses whether to continue or stop. The owner's own requests do not wait for this check. See [Message triage and agent start](attention.md).

- **Action logging for allowed calls** (Computer): Records the program, files, or tool used without its text or content, omitting ordinary reads.

  Life separately logs tool names, timing, argument names, and IDs from results. All logs stay on the computer.

- **Unenforced limits** (Computer): Under full access, sending, paying, or deleting is not stopped by code.

  Instructions, not code, are what hold a full-access agent back from sending messages or mail, submitting forms, booking, paying, or publishing code. Deleting files is not blocked, and an agent working on Life's own code could modify the check itself.

  What remains is model judgment and the rule that events pass facts rather than a stranger's raw words. See [Security and privacy](security.md).

See also: [Agent limits and approvals](../../privacy-and-security/agent-limits-and-approvals.md).
