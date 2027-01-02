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

When the owner assigns work to a registered agent, the agent reads what it needs, reports progress, and can resume days later when a message arrives or a date passes. Rather than keeping a model running continuously, which would be slow, expensive, and fragile across restarts, Life splits agent work into discrete turns. At the end of each turn, the agent either finishes or states what it is waiting for, and host code watches for those conditions at no model cost.

Life does not run AI models directly. It bundles its own copy of the T3 server, which launches Claude Code, Codex, or Pi using the owner's own accounts. The agent service stays off until setup turns it on. Each agent runs one turn at a time, and the host starts at most 3 turns per poll every 5 seconds.

## Lifecycle of an assignment

1. **Receive work in the Ask Life session** (Computer): Answers the owner in one continuing conversation and delegates longer work to a registered agent.

   The session starts a turn on the owner's words or on a request passed to Ask Life by a connected assistant in the owner's name. After a clean turn, it stays loaded for 20 minutes so the next question starts faster, provided nothing in it can still act on its own; reloading it later takes longer.

   A fresh session starts if the previous one is lost, full, or may contain words the owner deleted, receiving the last 12 exchanges and open work.

   Full-power worker turns that end cleanly also stay loaded for about 2 minutes under the same checks, while read-only turns, turns that delegated a task, and any failed, stopped, or non-quiet turn are always unloaded. See [Question answering](answer.md).

2. **Create and route the assignment** (Stored on your computer): Stores one piece of work, the assigned agent, and the words that started it.

   Each registered agent has a name, AI provider, model, and short role description, and can hold several assignments.

   Code picks the agent in order: the one the owner named, a coding agent for a code project, the last agent that worked on the matter, or the first available agent. Any provider excluded for a project is skipped.

3. **Reserve the turn** (Stored on your computer): Records the turn and its incoming events in a single write before the agent starts.

   This record prevents two turns of the same agent from overlapping and tracks which events were delivered if the host crashes.

   Priority goes to the owner's answers first, then new assignments, then work due longest. Access is evaluated fresh for each turn. See [Agent permissions](agent-limits.md).

4. **Build turn context** (Computer): Gives the agent the current matter, the owner's words, its notes, and what happened since the last turn.

   The agent receives the goal, next step, people, earlier owner requests, and working notes. The owner's standing instructions are sent again on every turn.

   Incoming news is passed as facts (who wrote, when, and in which chat), never as an instruction; the agent opens message text itself as data.

5. **Run the turn on the T3 server** (Computer): Runs the agent on the owner's computer with the owner's own AI account and Life's tools.

   Life's local T3 server (reachable only from the same computer) runs the agent program while the model answers from the chosen provider. The agent can search memory, read chats, write notes, submit an owner request, and delegate subtasks to helper agents; the turn stays open until every helper answers.

   News arriving mid-turn is injected into the running turn, and if the owner writes, the agent must read those words before finishing.

   When **Access for new agent work** is set to **Isolated**, supported OpenRouter Pi turns run in a fresh OS-sandboxed worker with approved Life lookups only and no delegation. See [Agent permissions](agent-limits.md).

6. **Check turn completion** (Computer): Verifies that the agent either finished or stated what it is waiting for, reminding it once if not.

   If the agent still does not answer, work without a matter waits 24 hours, and work on a matter is released while the matter stays open with its own waiting conditions. Waiting for the owner's answer to a request is also a valid end.

7. **Store waiting conditions** (Stored on your computer): Stores up to 20 events to wait for, a required end date within one year, and the reason.

   An agent can wait for a message from a person or chat, the end of a call, words in a recorded conversation, a payment, an arrival at a place, or another agent's result. The end date is required so no work waits forever.

   Payments and places work only when those sources are connected, and Life can wait for an arrival but not a departure.

8. **Match events and dates without a model** (Computer): Compares incoming events against stored conditions to decide when the next turn is due.

   - **Immediate wake**: The owner's answer, words, or requested change, and a reply from another Life, make a turn due immediately.
   - **Batched wake**: Other events wait until nothing new arrives for 60 seconds (10 minutes at most) and normally leave 10 minutes after the last turn, so a burst of messages triggers one turn.
   - **Owner-handled matters**: If the owner is handling the matter, only the owner's words (or a request passed by a connected assistant) start a turn.

## Bundled host tools

During a full-access turn on Mac or Windows, Life provides its own copies of common local tools alongside Life's memory and chat tools:

| Category | Tools provided | Notes |
| --- | --- | --- |
| Projects | Node, Bun, npm, pnpm | Bundled with Life |
| Desktop apps | `agent-desktop` | Controls desktop apps |
| Files and media | `uv`, `ffmpeg`, Poppler (`pdftotext`, `pdftoppm`, `pdfinfo`), ImageMagick (`magick`) | `magick` is restricted to JPEG, PNG, WebP, GIF, BMP, and ICO with network addresses blocked |
| Public web | `life browser` | Launches Stagehand with Life's self-signed Chrome for Testing over a private CDP pipe when installed; isolated with no sign-in; closes after 5 minutes idle |

- **CAPTCHA handoff**: If a page in `life browser` shows a CAPTCHA, the agent can ask the owner to solve it. The owner's app displays the image, and the agent resumes reading once solved.
- **Checkout handoff (Mac)**: On a Mac, an agent can fill a shopping cart in `life browser` and hand the browser to the owner to pay from the phone. Once handed over, the agent can no longer read or use that browser.

## Other paths and recovery

- **Matter updates** (Computer): Offers work to an agent when a matter opens or changes, if the owner's settings allow it.

  A tool-free model has already judged the news, and code has checked whether an agent may start. See [Message triage and agent start](attention.md).

- **Moving work to another agent** (You): Reassigns a matter to another agent or changes an agent's AI provider on the owner's word.

  A running turn gets 10 minutes to finish before being stopped. The new session receives a summary of what moved and where the files are, not the old session's full history.

  If the first turn does not begin within 30 minutes, the move is undone. Life never moves an agent's work to another provider on its own; only the Ask Life session can switch to a backup account at a usage limit if the owner confirmed one.

- **Failures and restarts** (Computer): Closes an interrupted turn, keeps its events, and retries without starting twice.

  A turn that fails to begin within 5 minutes is stopped. Failed turns retry after 5, 10, and 20 minutes, and any single event is delivered to at most 4 turns that began so a bad event cannot loop forever.

  After a host restart, an interrupted turn does not count as a failure and its events remain waiting. An interrupted Ask Life request is never repeated automatically because part of it may already be done; Life notifies the owner, who can tap **Continue**.

- **Reporting results** (Phone): Displays finished results once in the conversation with a single notification, or returns them to the agent that requested the work.

  Finishing closes the assignment and starts no further turns.

See also: [Agents](../../agents-and-ai/agents.md#privacy-and-security).
