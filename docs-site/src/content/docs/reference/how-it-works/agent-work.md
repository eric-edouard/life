---
title: "How an agent works and waits"
description: "An agent works in separate runs, called turns. Between them no model runs: code waits for an event, a date or the owner."
---

An agent works in separate runs, called turns. Between them no model runs: code waits for an event, a date or the owner.

The owner can give work to an agent and forget about it. The agent reads what it needs, reports, and continues days later when an answer arrives or a date comes.

Keeping a model running for days would be slow and expensive, and a restart would lose the work. So work is cut into turns. At the end of a turn the agent finishes, or states what it waits for. Code stores this and checks for it at no model cost.

Life does not run the models itself. It includes its own copy of the T3 server, which starts Claude Code, Codex or Pi with the owner's own accounts. The agent service is off until setup turns it on. An agent has one turn at a time, and Life starts at most 3 turns in each check, every 5 seconds.

[Open this mechanism on the interactive map](https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Aagent-work).

## Steps

1. **Ask Life session** (Computer): Answers the owner in one continuing conversation, and gives longer work to a registered agent.

   This session starts a turn on the owner's words, or on a request passed to Ask Life by a connected assistant in the owner's name. After a turn that ended well, it stays loaded for 20 minutes, so that the next question starts faster. It stays loaded only if nothing in it could still act by itself. Later, the same conversation is loaded again, which takes longer.

   A new session starts when the old one is lost, full, or may contain words the owner deleted. It then receives the last 12 exchanges and the open work.

   Other agents and read-only turns are always unloaded after a turn. See [From a question to an answer](answer.md).

2. **Assignment** (Stored on your computer): Stores one piece of work, the agent that has it, and the words that started it.

   An agent is a name, an AI provider, a model and a short description of its role. It can have several assignments.

   Code chooses the agent: the one the owner named, a coding agent for a code project, the last agent that worked on the matter, or else the first available. If the owner excluded a provider for a project, that provider is not used.

3. **Turn reserved** (Stored on your computer): Records the turn and the events given to it in one write, before the agent starts.

   This record prevents two turns of the same agent at once. After a crash, it also shows which events the agent had received.

   The owner's answers go first, then new assignments, then the work due longest. Access is decided again for each turn. See [What an agent may do](agent-limits.md).

4. **Context for the turn** (Computer): Gives the agent the matter as it is now, the owner's words, its notes, and what happened since.

   The agent receives the goal, next step, people, earlier requests to the owner and its working notes. The owner's standing instructions are sent again at each turn.

   News is given as facts: who wrote, when, and in which chat. The words of a message are not passed on as an instruction. The agent opens them itself, as data.

5. **Turn on the T3 server** (Computer): Runs the agent on the owner's computer, with the owner's own AI account and Life's tools.

   Life starts its own T3 server, reachable only from the same computer. The agent program runs there, while the model answers from the chosen provider.

   The agent can search memory, read chats, write notes, submit a request to the owner, and give part of the work to helper agents. The turn stays open until every helper has answered.

   News that arrives meanwhile is added to the running turn. If the owner writes, the agent must read those words before it can finish. See [What an agent may do](agent-limits.md).

6. **End of the turn** (Computer): Checks that the agent either finished or said what it waits for, and reminds it once if not.

   Without an answer to the reminder, work that has no matter waits 24 hours. Work on a matter is released: the matter stays open and keeps its own waiting conditions.

   Waiting for the owner's answer to a request is also a valid end.

7. **Waiting conditions** (Stored on your computer): Stores up to 20 events to wait for, an end date within a year, and the reason.

   An agent can wait for a message from a person or chat, the end of a call, words in a recorded conversation, a payment, an arrival at a place, or another agent's result. The end date is required, so no work waits forever.

   Payments and places work only when the owner has connected those sources. Life can wait for an arrival, not for a departure.

8. **Event or date** (Computer): Compares new events with the conditions, without a model, and decides when the next turn is due.

   The owner's answer, words or requested change make a turn due immediately. For other events, code waits until nothing new came for 60 seconds, 10 minutes at most, and normally leaves 10 minutes after the last turn. Several messages then cause one turn.

   If the owner is handling the matter, only the owner's words (or a request passed by a connected assistant) start a turn.

## Other paths

- **News of a matter** (Computer): Offers new work to an agent when a matter opens or changes, if the owner's settings allow it.

   A model has already judged the news, and code has checked whether an agent may start. See [How Life decides what to do](attention.md).

- **Move to another agent** (You): Gives a matter to another agent, or changes the AI provider of an agent, on the owner's word.

   A running turn has 10 minutes to finish, then it is stopped. The new session is told what was moved and where the files are. The full history of the old session is not copied.

   If the first turn does not begin within 30 minutes, the change is undone. Life never moves an agent's work to another provider by itself. Only the Ask Life session can use a backup account at a usage limit, if the owner confirmed one.

- **Failure and restart** (Computer): Closes a turn that was cut, keeps its events, and tries again without starting twice.

   A turn that does not begin within 5 minutes is stopped. A failed turn is tried again after 5, 10 and 20 minutes. An event is given to at most 4 turns that began, so a bad event cannot repeat forever.

   After a restart, a cut turn does not count as a failure and its events are still waiting. An interrupted Ask Life request is not repeated by itself, because part of it may already be done. The owner is told and can tap Continue.

- **Result reported** (Phone): Shows the result once in the conversation, with one notification, or returns it to the agent that asked.

   The result belongs to the assignment. When the agent finishes, the assignment closes and starts no further turn.

Privacy and security: [Agents](../../agents-and-ai/agents.md#privacy-and-security).

Next: [How it works and maps](../how-it-works-and-maps.md).
