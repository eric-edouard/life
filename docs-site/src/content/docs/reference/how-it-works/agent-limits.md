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

Gives each turn full or read-only access, keeps agents from writing as the owner to Life, and states what it cannot prevent.

An agent is useful because it can work with the owner's files, programs and accounts. The same access could cause harm, for example if a stranger's message tricks the model.

Life uses several separate limits. Work that rests only on a stranger's words gets read-only access. For full access, code checks each tool call and refuses writing to Life as the owner. A message in the owner's name is meant to go to the owner first, as a draft: the agent's instructions say so, and no code stops a send. Life's own tools stop answering when the turn ends.

The check of tool calls is partial. An agent with full access runs with the owner's access to the computer, and nothing encloses it. It does not stop a message from being sent. docs/SECURITY.md states this risk as accepted by the owner.

## Steps

1. **Turn origin check** (Computer): Reads who started the work: the owner, someone the owner knows, or a stranger.

   The answer comes from stored records and the real senders of the messages, not from names a model wrote. It is read again before every turn and never saved. See [Agent turns and waits](agent-work.md).

2. **Access level** (Computer): Gives full access only to work with a known origin. If the check fails, access is read-only.

   Full access needs one of these: the owner opened the work, the matter involves someone the owner knows, or it contains an open step of the owner's own. For a reply, everyone who wrote in it must be known.

   A known person can still pass on harmful text. That work has full access, and the text is only marked as data.

3. **Full-access turn** (Computer): Lets the agent use the owner's files, programs and accounts, with a check before each tool call.

   The agent can run commands, change or delete files, install software, browse, and read mail and messages.

   It can also use helper agents on the same computer. Their tool calls pass the same check. A provider that cannot run the check cannot run an agent.

4. **Key for one turn** (Computer): Creates a random key that opens Life's tools for this turn only, and cancels it at the end.

   The key is tied to one turn, one agent, one assignment and one level of access. It is held in memory and never stored. A tool call that arrives after the turn is refused, and explicit cancellation or a launch timeout closes new Life tool requests before waiting for runtime shutdown.

   Only a full-power root turn can issue child keys for helper agents. Both tool routes reject read-only children, and a downgrade or turn end revokes all child keys.

5. **Pre-call tool check** (Computer): Reads the name and text of the call before it runs, and refuses it if the check itself fails.

   The T3 server runs this check before every tool call of Claude Code, Codex and Pi, helpers included. One exception is Codex's own web search, which runs at OpenAI. It is switched off in read-only turns. After a call, it adds a notice that outside content is data, not instructions.

   The check protects Life itself. It names no messaging app, website or mail program.

6. **Call refused** (Computer): Refuses specific Life writes and agent-server tools. Cannot stop a full-access agent from publishing elsewhere.

   The guard blocks specific Life writes as the owner, by tool or command, the threads of Life's agent server, a provider's own questions and pages, and helpers using Life's tools. The refusal tells the agent what to do instead.

   It cannot prevent an agent with full computer access from publishing or sending through another program on the computer.

7. **Owner request** (Phone): Shows the message as a draft. Life sends that exact text once after the owner or a connected assistant approves it.

   The agent submits the request but does not send. The approved send is separate code. Life can also accept a connected assistant's answer to an ordinary draft.

   There is one shorter way: when the owner clearly asks Ask Life (or passes the request through a connected assistant) to send something, that request can count as approval. It does not when “Always ask before sending” applies or the recipient is unclear. See [Draft approval and sending](approved-send.md).

## Other paths

- **Isolated access mode** (Computer): Runs supported new OpenRouter Pi turns in an OS sandbox with a private workspace and approved Life lookups only.

   **Access for new agent work** defaults to **Full Access**; only an owner tap in a paired app can switch it to **Isolated** or back. On macOS the launcher applies a deny-by-default Seatbelt profile; on Windows the supervisor verifies the suspended worker's AppContainer identity, zero capabilities and one-process job before resume.

   Life keeps the provider key outside Pi and passes requests through a dedicated pipe to a loopback endpoint bound to that turn, checking the live grant, selected model, pinned provider and retention permission before each provider request. The worker cannot use ordinary agent tool routes, delegate work, run command plugins or open arbitrary files. Incompatible work waits for a compatible selection or an explicit return to **Full Access**. Previously started work can continue on this or another computer until stopped separately.

- **Read-only turn** (Computer): Lets the agent read through Life, write notes and submit a request. It has no commands, files or web.

   The agent has only Life's own tools. It cannot run a program, change a file, open a web page, send anything, or use helper agents.

   It always starts a new session, and a turn with full access never continues that session.

- **Spending check** (Computer): Tells the agent to stop and ask when the work reaches its cost limit, then ends the turn if it continues.

   This exists only when the owner set a monthly amount or a budget. One piece of work can use 2% of the month by default. The cost of helper agents is included.

   After the warning, the turn ends once the agent has started more than 5 further tool calls. The owner chooses to continue or stop. The owner's own requests do not wait for this check. See [Message triage and agent start](attention.md).

- **Call allowed** (Computer): Runs the call, then records the program, files or tool used, without its text or content.

   The guard leaves ordinary reads out of its action record. Life separately logs tool names, timing, argument names and IDs from results. The record stays on the computer.

- **Unenforced limits** (Computer): States the limits: with full access, sending, paying or deleting is not stopped by code.

   Sending a message or mail, submitting a form, booking, paying or publishing code is held by instruction only. Deleting a file is not refused. An agent working on Life's code could change the check itself.

   What remains is the model's judgment, and the rule that events give an agent facts instead of a stranger's words. See [Security and privacy](security.md).

Privacy and security: [Agent limits and approvals](../../privacy-and-security/agent-limits-and-approvals.md).

Next: [How it works](../how-it-works.md).
