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

Most incoming messages need no action. Life reads new messages and recordings and tracks only what would cost the owner something if missed, what someone is waiting on, or what the owner explicitly asked it to follow; everything else is remembered without further work.

The pipeline splits judgment from enforcement. A tool-free model reads the words and returns only a proposal, because no fixed rule can distinguish a real promise from a joke. Host code then validates that proposal and decides whether an agent may start, whether it gets full or read-only access, and whether spending limits allow it. A message can therefore influence judgment, but it can never run a command or grant itself access.

On a fresh installation, the automation level defaults to **Asks first**: agents may start on new messages and prepare reply drafts, and nothing is sent without the owner's word. At **Only when asked**, new messages still update matters but start no agent unless a standing instruction says so. Agents require the agent service, which setup turns on.

## Automation levels

| Level | New messages and drafts | Automatic to-do items |
| --- | --- | --- |
| **Only when asked** | Updates matters; starts no agent unless a standing instruction overrides it (for example, "start work on messages from a named contact immediately") | Off |
| **Asks first** (default) | Starts agents on new messages and prepares reply drafts | Off |
| **Does small tasks** | Starts agents on new messages and prepares reply drafts | Adds up to 20 items/day from the most important to-dos and promises heard in the owner's own voice; removing one stops automatic adding |

At any level, two holds apply: if the owner marked a matter as self-handled, news on it starts no agent; if the newest message is the owner's own promise, Life waits 3 hours in case the owner is already taking care of it. See [To-do list](to-do-list.md).

## How incoming messages are triaged

1. **Collect new messages and recordings** (Computer): Checks on message arrival and at least every 5 minutes, waiting for quiet chats before reading.

   A chat or email thread waits until its last message is 2 minutes old (stopping after 10 minutes from the first unread message if people keep writing) so multi-message questions are read together.

   Automated messages are skipped, groups where the owner wrote nothing that day and is not named wait for night, and finished recorded conversations are read before chats. If the AI provider is unreachable, nothing is marked read and the same material retries. Above 75% of a subscription allowance (the default limit), triage slows to once an hour.

2. **Judge meaning with a tool-free model** (Outside service): Decides whether new lines concern an open matter, deserve a new one, or need nothing.

   Running at the owner's chosen AI provider, the model receives the new lines, relevant open matters, and standing instructions. Opening a new matter requires one of five reasons: money, legal, health, a promise with a real consequence, or an owner instruction (a message expecting an answer counts as the last one); errands, ideas, and small favors open nothing.

   Before answering, the model can ask code for up to 3 rounds and 12 lookups (such as checking whether a bill was already paid). Messages are passed as untrusted data and the model has no tools, though it can still be misled, which is why later steps enforce all limits in code.

3. **Validate proposals in code** (Computer): Rejects any proposal whose quote, source, or reason fails verification, giving the model one retry on refused parts.

   Each proposal must cite exact words from records read in this run, and instruction-based reasons must name a real instruction. A matter proposed without a reason opens as "not judged yet" and stays protected (cannot be dropped without evidence) until the nightly review judges it.

   Accepted parts are kept, and the model gets one retry on refused parts with their causes. If the matter changed meanwhile (for example, because the owner answered), the write is refused and the material is re-read. After 3 unusable model answers on the same material, Life stops trying.

4. **Create or update the matter** (Stored on your computer): Records what is open, why Life follows it, the next step, and what it is waiting for.

   A matter represents one outcome that can be recognized as finished, so follow-up messages update it instead of opening duplicates. Matters are private by default and surfaced to the owner only when something concrete needs attention now.

   Waiting conditions (such as a message from a person or a payment of a certain amount) are matched by code without a model. See [Matter tracking](matters.md).

5. **Apply the automation level** (Computer): Checks the owner's chosen level and any active holds before starting an agent.

   Host code evaluates the current level (see [Automation levels](#automation-levels)) along with any self-handled or 3-hour promise holds before allowing an agent to run.

6. **Check sender trust** (Computer): Inspects who the matter involves and blocks or restricts stranger-driven work.

   An agent receives full access only when the owner opened the work, the matter involves someone the owner knows, or it contains an owner-written step; otherwise no agent starts.

   Reply drafting is stricter: code checks actual message senders (never model-listed names), and if anyone in the chat is unknown to the owner, the drafting agent is restricted to read-only (no commands, files, or web). Trust is re-checked before every run, defaulting to read-only if the people or matter cannot be read. See [Agent permissions](agent-limits.md).

7. **Check spending limits** (Computer): Enforces per-matter and monthly cost caps when configured.

   Spending checks are active only when the owner set a monthly amount or an instruction budget (setup sets $20/month for OpenRouter and nothing otherwise). One piece of work can spend 2% of the monthly amount by default, checked before and during each run.

   At the limit, the agent is told to stop and ask; if it continues, its run stops after more than 5 further tool calls (the default). Once the monthly amount is spent, automatic work waits 60 minutes longer before each run rather than stopping completely; the owner's own requests and answers never wait. Between event-triggered runs, an agent normally waits 10 minutes, capping what a burst of messages can cost.

8. **Run the agent** (Computer): Starts an agent with structured event facts so it can investigate and choose what to do next.

   The agent receives facts about what happened (who, when, which chat), never message text as an instruction, and opens the words itself as data. It can finish quietly, update notes, wait for an event or date, prepare a document, or ask the owner, and can send messages through Life only via an approved draft. See [Agent turns and waits](agent-work.md).

9. **Surface an owner request** (Phone): Shows one concrete decision in the app whenever the owner's input is needed.

   Decisions (a reply to approve, a choice to make, or missing information) appear in the app immediately. Whether the phone also sounds a notification is decided separately in code. A draft sends only after the owner approves the exact text. See [Notification timing](notification-timing.md).

10. **Fold in owner responses and rules** (You): Applies the owner's answers, feedback, and lasting rules to future decisions.

    The owner can edit or discard a draft, drop or take over a matter, or tell Ask Life what was wrong. Life occasionally asks "How am I doing?" after an answer: a bad mark stops that matter from notifying (unless an owner rule overrides it) and tells the model not to open similar ones without a stronger reason.

    A rule like "stop following offers from this shop" becomes a standing instruction read by future judgments; no model is trained on it.

## Nightly review, standing instructions, and quiet outcomes

- **Nightly matter review** (Computer): Selects open matters whose date arrived, matters read under older instructions, and matters whose reason was never judged, running each individually through the same model step as new messages.

  At least 25 matters are reviewed per night (more when needed to clear a backlog within 7 nights). Code closes any matter with no remaining step and no news for 7 days unless it is protected (money, legal, health, a promise, or not judged yet), waiting on something, or handled by the owner. See [Matter tracking](matters.md).

- **Standing instructions** (Stored on your computer): Stores the owner's lasting rules verbatim (such as "draft for anyone who writes from the school" or "stay out of this project").

  The model reads all of them, and host code enforces rules that must never depend on a model: hold notifications, always interrupt, no drafts, a budget, or start work immediately on messages from a person.

  When two rules conflict, newer beats older, narrower beats broader, and a refusal beats a permission. Exact alerts match each new message in code without a model. Changing a plain-language rule re-judges recent already-read messages under the new rules.

- **No matter opened** (Stored on your computer): Produces no matter, no agent, and no notification, which is the usual outcome.

  Instructions to the model describe at length what not to follow. The text remains in the source archive and separate fact extraction still covers it so the owner can ask about it later. See [Fact extraction](facts.md).

See also: [Matters](../../matters-and-plans/matters.md#privacy-and-security) for privacy and security details, or [How it works](../how-it-works.md).
