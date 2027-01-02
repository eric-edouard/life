---
title: "Agent turns and waits"
description: "Runs agent work in separate turns. Between turns no model runs; code waits for an event, a date or the owner."
code:
  - apps/server/src/agent-service-reads/wake-policy.ts
  - apps/server/src/agent-service/agent-turns/recover-agent-turns.ts
  - apps/server/src/agent-service/agent-turns/run-agent-turn.ts
  - apps/server/src/agent-service/agent-turns/settle-agent-turn.ts
  - apps/server/src/agent-service/assignments/agent-packet.ts
  - apps/server/src/agent-service/assignments/assignment-writes.ts
  - apps/server/src/agent-service/assignments/first-turns.ts
  - apps/server/src/agent-service/assignments/packet-records.ts
  - apps/server/src/agent-service/contracts/wake-rule.ts
  - apps/server/src/agent-service/main-session/handed-work-results.ts
  - apps/server/src/agent-service/main-session/main-session-fresh.ts
  - apps/server/src/agent-service/main-session/main-session.ts
  - apps/server/src/agent-service/moves/agent-moves.ts
  - apps/server/src/agent-service/moves/moved-lines.ts
  - apps/server/src/agent-service/registered-agent-tools/agent-tool-mcp.ts
  - apps/server/src/agent-service/registered-agent-tools/work-tools.ts
  - apps/server/src/agent-service/runtimes/isolated-access.ts
  - apps/server/src/agent-service/runtimes/t3/t3-server.ts
  - apps/server/src/agent-service/runtimes/t3/t3-turn.ts
  - apps/server/src/agent-service/runtimes/t3/t3-warm-session.ts
  - apps/server/src/agent-service/store/handed-results.ts
  - apps/server/src/agent-service/store/turn-writes.ts
  - apps/server/src/agent-service/wakes/agent-service-polls.ts
  - apps/server/src/agent-service/wakes/arrival-route.ts
  - apps/server/src/agent-service/wakes/steer-running-turns.ts
  - apps/server/src/agent-service/wakes/wake-due.ts
  - apps/server/src/events/event-channels.ts
  - apps/server/src/events/wait-filters.ts
  - apps/server/src/records/registered-agent.ts
  - apps/server/src/host/commands/browser-command.ts
  - apps/server/src/host/platform/browser-sessions.ts
  - apps/server/src/host/platform/project-tools.ts
  - scripts/packaging/project-tools/package.json
  - apps/server/src/agent-service/peer-inbox.ts
  - apps/server/src/agent-service/computer-now.ts
  - prompts/host-access.v*.md
---

Runs agent work in separate turns. Between turns no model runs; code waits for an event, a date or the owner.

The owner can assign work to a registered agent. The agent reads what it needs, reports progress, and resumes days later when an event arrives or a date is reached.

Keeping a model running for days would be slow and expensive, and a restart would lose the work. So work is cut into turns. At the end of a turn the agent finishes, or states what it waits for. Code stores this and checks for it at no model cost.

Life does not run the models itself. It includes its own copy of the T3 server, which starts Claude Code, Codex or Pi with the owner's own accounts. The agent service is off until setup turns it on. An agent has one turn at a time, and Life starts at most 3 turns in each check, every 5 seconds.

## Steps

1. **Ask Life session** (Computer): Answers the owner in one continuing conversation, and gives longer work to a registered agent.

   This session starts a turn on the owner's words, or on a request passed to Ask Life by a connected assistant in the owner's name. After a turn that ended well, it stays loaded for 20 minutes, so that the next question starts faster. It stays loaded only if nothing in it could still act by itself. Later, the same conversation is loaded again, which takes longer.

   A new session starts when the old one is lost, full, or may contain words the owner deleted. It then receives the last 12 exchanges and the open work.

   Full-power worker turns that end cleanly also stay loaded for about 2 minutes under the same checks, so a quick follow-up or card answer resumes faster. Read-only turns, turns that delegated a task, and any failed, stopped or non-quiet turn are always unloaded. See [Question answering](answer.md).

2. **Assignment** (Stored on your computer): Stores one piece of work, the agent that has it, and the words that started it.

   An agent is a name, an AI provider, a model and a short description of its role. It can have several assignments.

   Code chooses the agent: the one the owner named, a coding agent for a code project, the last agent that worked on the matter, or else the first available. If the owner excluded a provider for a project, that provider is not used.

3. **Turn reserved** (Stored on your computer): Records the turn and the events given to it in one write, before the agent starts.

   This record prevents two turns of the same agent at once. After a crash, it also shows which events the agent had received.

   The owner's answers go first, then new assignments, then the work due longest. Access is decided again for each turn. See [Agent permissions](agent-limits.md).

4. **Turn context** (Computer): Gives the agent the matter as it is now, the owner's words, its notes, and what happened since.

   The agent receives the goal, next step, people, earlier requests to the owner and its working notes. The owner's standing instructions are sent again at each turn.

   News is given as facts: who wrote, when, and in which chat. The words of a message are not passed on as an instruction. The agent opens them itself, as data.

5. **Turn on the T3 server** (Computer): Runs the agent on the owner's computer, with the owner's own AI account and Life's tools.

   Life starts its own T3 server, reachable only from the same computer. The agent program runs there, while the model answers from the chosen provider.

   The agent can search memory, read chats, write notes, submit a request to the owner, and give part of the work to helper agents. Life includes its own copies of tools for projects (Node, Bun, npm, pnpm), desktop apps (agent-desktop), and files (`uv`, `ffmpeg`, Poppler's `pdftotext`, `pdftoppm` and `pdfinfo`, and ImageMagick's `magick` restricted to JPEG, PNG, WebP, GIF, BMP and ICO with network addresses blocked, on both Mac and Windows). It also provides `life browser` (launching Stagehand with Life's self-signed Chrome for Testing over a private CDP pipe when installed) to read and use public websites in an isolated browser with no sign-in, closing after 5 minutes idle. If a page shows a CAPTCHA, the agent can ask the owner to solve it. The owner's app shows the picture, and the agent goes on reading once it is solved. On a Mac, an agent can fill a cart there and hand the browser to the owner, who pays in it from the phone; the agent can no longer read or use that browser. The turn stays open until every helper has answered. When **Access for new agent work** is set to **Isolated**, supported OpenRouter Pi turns run in a fresh OS-sandboxed worker with approved Life lookups only and no delegation.

   News that arrives meanwhile is added to the running turn. If the owner writes, the agent must read those words before it can finish. See [Agent permissions](agent-limits.md).

6. **Turn completion** (Computer): Checks that the agent either finished or said what it waits for, and reminds it once if not.

   Without an answer to the reminder, work that has no matter waits 24 hours. Work on a matter is released: the matter stays open and keeps its own waiting conditions.

   Waiting for the owner's answer to a request is also a valid end.

7. **Waiting conditions** (Stored on your computer): Stores up to 20 events to wait for, an end date within a year, and the reason.

   An agent can wait for a message from a person or chat, the end of a call, words in a recorded conversation, a payment, an arrival at a place, or another agent's result. The end date is required, so no work waits forever.

   Payments and places work only when the owner has connected those sources. Life can wait for an arrival, not for a departure.

8. **Event or date** (Computer): Compares new events with the conditions, without a model, and decides when the next turn is due.

   The owner's answer, words or requested change make a turn due immediately, and a reply from another Life wakes the agent that asked for it. For other events, code waits until nothing new came for 60 seconds, 10 minutes at most, and normally leaves 10 minutes after the last turn. Several messages then cause one turn.

   If the owner is handling the matter, only the owner's words (or a request passed by a connected assistant) start a turn.

## Other paths

- **Matter update** (Computer): Offers new work to an agent when a matter opens or changes, if the owner's settings allow it.

   A model has already judged the news, and code has checked whether an agent may start. See [Message triage and agent start](attention.md).

- **Move to another agent** (You): Gives a matter to another agent, or changes the AI provider of an agent, on the owner's word.

   A running turn has 10 minutes to finish, then it is stopped. The new session is told what was moved and where the files are. The full history of the old session is not copied.

   If the first turn does not begin within 30 minutes, the change is undone. Life never moves an agent's work to another provider by itself. Only the Ask Life session can use a backup account at a usage limit, if the owner confirmed one.

- **Failure and restart** (Computer): Closes a turn that was cut, keeps its events, and tries again without starting twice.

   A turn that does not begin within 5 minutes is stopped. A failed turn is tried again after 5, 10 and 20 minutes. An event is given to at most 4 turns that began, so a bad event cannot repeat forever.

   After a restart, a cut turn does not count as a failure and its events are still waiting. An interrupted Ask Life request is not repeated by itself, because part of it may already be done. The owner is told and can tap Continue.

- **Result reported** (Phone): Shows the result once in the conversation, with one notification, or returns it to the agent that asked.

   The result belongs to the assignment. When the agent finishes, the assignment closes and starts no further turn.

Privacy and security: [Agents](../../agents-and-ai/agents.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
