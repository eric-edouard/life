---
title: "Message triage and agent start"
description: "Classifies messages and recordings with a tool-free model, then decides agent starts, access and cost limits in code."
code:
  - apps/server/src/agent-service-reads/assignment-power.ts
  - apps/server/src/agent-service/assignments/agent-packet.ts
  - apps/server/src/agent-service/contracts/wake-rule.ts
  - apps/server/src/agent-service/owner-requests/gate.ts
  - apps/server/src/agent-service/owner-requests/spending-stop.ts
  - apps/server/src/agent-service/runtimes/tool-guard.ts
  - apps/server/src/agent-service/wakes/arrival-route.ts
  - apps/server/src/agent-service/wakes/wake-due.ts
  - apps/server/src/core/preferences.ts
  - apps/server/src/host/acts/change-todo-item.ts
  - apps/server/src/host/health/spending.ts
  - apps/server/src/host/matters/exact-alerts.ts
  - apps/server/src/host/matters/matter-waits.ts
  - apps/server/src/host/night/matter-night.ts
  - apps/server/src/host/watcher/watch.ts
  - apps/server/src/memory/intake/arrival-gate.ts
  - apps/server/src/memory/matters/apply-instruction.ts
  - apps/server/src/memory/matters/instructions.ts
  - apps/server/src/memory/matters/matter-attention.ts
  - apps/server/src/memory/matters/matter-direct.ts
  - apps/server/src/memory/matters/matter-subject.ts
  - apps/server/src/memory/matters/matter-writer.ts
  - apps/server/src/memory/needs-owner/submit-owner-request.ts
  - apps/server/src/memory/observer/matter-arrival.ts
  - apps/server/src/memory/observer/matter-observer-actions.ts
  - apps/server/src/memory/observer/matter-observer-readers.ts
  - apps/server/src/memory/observer/matter-observer.ts
  - apps/server/src/memory/observer/matter-sweep.ts
  - apps/server/src/memory/owner-requests/owner-request-after-answer.ts
  - apps/server/src/memory/runs/schedule.ts
  - apps/server/src/wire/settings/automation-level.ts
  - prompts/memory-matter-observer.v*.md
---

Classifies messages and recordings with a tool-free model, then decides agent starts, access and cost limits in code.

Most messages need nothing. Life reads new messages and recordings, and follows only what would cost the owner something if missed, what someone is waiting for, or what the owner asked it to follow. The rest is remembered without any further work.

The work is divided in two. A model reads the words and judges their meaning, because no fixed rule can tell a real promise from a joke. It has no tools: it can only return a proposal. Code then checks the proposal, and decides whether an agent may start, whether it gets full or read-only access, and whether the spending limit allows it. A message can therefore influence the judgment, but it cannot run a command or grant itself access.

On a fresh installation, the automation level is “Asks first”: agents may start on new messages and prepare reply drafts, and nothing is sent without the owner's word. At “Only when asked”, new messages still update matters, but they start no agent unless a standing instruction says so. Agents need the agent service, which setup turns on.

## Steps

1. **New messages and recordings** (Computer): Collects what is new, at least every 5 minutes. A chat waits for 2 minutes without a new message, 10 at most.

   Code chooses when something is read, not whether it matters. A chat or email thread waits until its last message is 2 minutes old, so that a question written in four messages is read as one. If people keep writing, it stops waiting 10 minutes after its first unread message. Life looks when a message arrives and at least every 5 minutes, so the reading itself can come a few minutes later.

   Automated messages are left out. A group where the owner wrote nothing that day and is not named waits for the night. Finished recorded conversations are read too, before the chats.

   If the AI provider cannot be reached, nothing is marked as read and the same material is tried again. When more than 75% of the subscription's allowance is used (the default limit), this reading slows to once an hour.

2. **Model judgment** (Outside service): A model without tools decides whether the news concerns an open matter, deserves a new one, or needs nothing.

   The model runs at the AI provider the owner chose. It receives the new lines, the open matters they may concern, and the standing instructions. A new matter needs one of five reasons: money, legal, health, a promise with a real consequence, or an instruction of the owner. A message that expects an answer counts as the last one. An errand, an idea or a small favour opens nothing.

   Before it answers, it can ask code to look something up, such as a payment or an earlier conversation: at most 3 rounds and 12 lookups. That is how it finds that a bill was already paid.

   The messages are given as untrusted data. The model has no tools, so an order hidden in a message has nothing to act with. It can still mislead the judgment, which is why later steps do not rely on the model.

3. **Proposal validation** (Computer): Code refuses a proposal whose quote, source or reason does not hold. The model gets one chance to correct the refused parts.

   Each proposal must cite records that were read in this run, with the exact words. A reason that rests on an instruction must name a real one. A matter proposed without any reason is not lost: it opens as “not judged yet” and is treated as protected until the nightly look judges it. A protected matter cannot be dropped without evidence.

   Accepted parts are kept. The model sees only the refused parts, with the cause, and answers once more. If the matter changed in the meantime, for example because the owner answered, the write is refused and the material is read again. If the model gives an unusable answer 3 times on the same material, Life stops trying.

4. **Matter creation or update** (Stored on your computer): Records what is open, why Life follows it, the next step, and what it is waiting for.

   A matter is one outcome that can be recognised as finished. A new message about it updates the same matter instead of opening another one. It is private by default: the model may offer it to the owner only when something concrete needs attention now.

   A matter also names what could move it forward, such as a message from a person or a payment of a certain amount. Code compares new events with that condition, without a model, and passes a match on to the next step. See [Matter tracking](matters.md).

5. **Automation level** (Computer): Applies the owner's choice: “Only when asked”, “Asks first” (the default) or “Does small tasks”.

   The level is a name for four settings. “Only when asked” starts no agent on news. “Asks first” lets agents start on new messages and prepare replies. “Does small tasks” also adds to-do items without asking, but only from the most important to-dos and promises heard in the owner's own voice, and at most 20 a day. When the owner removes one of these items, automatic adding stops.

   Two situations hold the work at any level. If the owner marked a matter as self-handled, no news of it starts an agent. If the newest message is the owner's own promise, Life waits 3 hours, because the owner may be doing it already.

   The exception to “Only when asked” is a standing instruction such as “start work on messages from a named contact immediately”. It counts as a request made in advance. See [To-do list](to-do-list.md).

6. **Sender trust check** (Computer): Work that rests only on a stranger's words starts no agent, or an agent that can only read.

   Code looks at who the matter involves. An agent gets full access when the owner opened the work, when the matter involves someone the owner knows, or when it contains a step the owner wrote. Otherwise no agent starts on it.

   A reply is judged more strictly, by the actual senders of the messages and never by the names the model listed. If anyone in the chat is unknown to the owner, the agent that drafts the reply can only read: it cannot run commands, change files or open web pages. The check is repeated before each run. If the people or the matter cannot be read, the access is read-only. See [Agent permissions](agent-limits.md).

7. **Spending check** (Computer): Pauses work that reached its share of the monthly amount, 2% by default, and asks the owner whether to continue.

   The check exists only when the owner set a monthly amount or gave a budget in an instruction. Setup sets 20 dollars a month when OpenRouter is chosen, and nothing otherwise. The cost of one piece of work is compared with its limit before each run and during the run. At the limit, the agent is told to stop and ask. If it continues, its run is stopped once it has started more than 5 further tool calls (the default).

   Once the month's amount is spent, automatic work waits 60 minutes longer before each run, but is not blocked. The owner's own requests and answers never wait. Between two runs started by events, an agent normally waits 10 minutes, which also limits what a burst of messages can cost.

8. **Agent execution** (Computer): An agent reads the matter, finds out what is missing, and chooses what to do next.

   The agent is told what happened and where (who, when, which chat), never the words of the message as an instruction. It opens the words itself, as data.

   From here the choice is again a judgment. The agent can finish quietly, update its notes, wait for an event or a date, prepare a document, or ask the owner. It cannot send a message to anyone through Life except as a draft that the owner approves. See [Agent turns and waits](agent-work.md).

9. **Owner request** (Phone): Shows the owner one decision: a reply to approve, a choice to make, or information that is missing.

   The request is in the app at once. Whether it also makes the phone sound is a separate decision, taken by code alone.

   A draft becomes a message only after the owner approves the exact text. See [Notification timing](notification-timing.md).

10. **Owner response or rule** (You): The owner answers, changes the matter, or states a rule. Each correction affects the decisions that follow.

   There are several ways to correct a decision. The owner can edit or discard a draft, drop a matter, take it over, or say in Ask Life what was wrong. Life sometimes asks “How am I doing?” after an answer. A bad mark stops that matter from notifying, unless a rule of the owner says otherwise, and tells the model not to open similar ones without a stronger reason.

   A sentence such as “stop following offers from this shop” becomes a standing instruction. No model is trained on it: the correction works because the next judgment reads it.

## Other paths

- **Nightly matter review** (Computer): Each night, selects matters whose date has come or that were never judged, and has them looked at again.

   Some things change because nothing happened: a deadline is close, or a promised answer did not come. Each night Life selects the open matters whose date has come, those read under older instructions, and those whose reason was never judged. Each one is judged on its own, by the same model step as a new message.

   At least 25 are allowed per night, and more when needed, so that a backlog is finished within 7 nights. A matter with no step left to do and no news for 7 days is closed by code, unless it is protected (money, legal, health, a promise, or not judged yet), waits for something, or is handled by the owner. See [Matter tracking](matters.md).

- **Standing instructions** (Stored on your computer): Stores the owner's lasting rules. The model reads all of them, and code itself enforces the few that must never depend on a model.

   The owner can say “draft for anyone who writes from the school” or “stay out of this project”. The words are stored as said. When two rules disagree, the newer one wins over the older one, the narrower one over the broader one, and a refusal over a permission.

   Some rules also have an effect in code: hold notifications, always interrupt, no drafts, a budget, or start work on new messages from a person immediately. An exact alert goes further: code compares each new message with the condition, without any model.

   When a rule in plain words changes, recent messages already read are judged again under the new rules.

- **No matter opened** (Stored on your computer): The usual result: no matter, no agent, no notification. The message can still become a fact in memory.

   Doing nothing is an accepted answer, and the instructions to the model describe at length what should not be followed. The text stays in the source archive, and the separate reading that extracts facts still covers it, so the owner can ask about it later. See [Fact extraction](facts.md).

Privacy and security: [Matters](../../matters-and-plans/matters.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
