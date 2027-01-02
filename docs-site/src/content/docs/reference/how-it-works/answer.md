---
title: "Question answering"
description: "Processes a typed or spoken question on the phone into an answer with validated components and source links."
code:
  - apps/ios/Kit/Sources/LifeWebPreview/RichVisualWebKit.swift
  - apps/ios/Kit/Sources/LifeThreadState/Thread/LifeThread.swift
  - apps/ios/Life/Blocks/RichVisualView.swift
  - apps/ios/Life/Playback/RecordingPlayer.swift
  - apps/ios/Life/Thread/AnswerView.swift
  - apps/ios/Life/Thread/BlockView.swift
  - apps/ios/Life/Thread/FetchedLinkBody.swift
  - apps/ios/Life/Thread/LinkUnfold.swift
  - apps/server/src/agent-service-reads/agent-choices.ts
  - apps/server/src/agent-service/main-session/follow-up-answers.ts
  - apps/server/src/agent-service/main-session/handed-work-results.ts
  - apps/server/src/agent-service/main-session/live-activities.ts
  - apps/server/src/agent-service/main-session/main-session-digest.ts
  - apps/server/src/agent-service/main-session/main-session-fresh.ts
  - apps/server/src/agent-service/main-session/main-session-handed-work.ts
  - apps/server/src/agent-service/main-session/main-session-lines.ts
  - apps/server/src/agent-service/main-session/main-session-prompt.ts
  - apps/server/src/agent-service/main-session/main-session.ts
  - apps/server/src/agent-service/main-session/main-turn-end.ts
  - apps/server/src/agent-service/main-session/stored-ask-answers.ts
  - apps/server/src/agent-service/main-session/thread-entries.ts
  - apps/server/src/agent-service/main-session/thread-pushes.ts
  - apps/server/src/agent-service/registered-agent-tools/main-session-tools.ts
  - apps/server/src/agent-service/runtimes/t3/t3-turn.ts
  - apps/server/src/agent-service/runtimes/t3/t3-warm-session.ts
  - apps/server/src/agent-service/store/thread-push-queue.ts
  - apps/server/src/core/embedder.ts
  - apps/server/src/host/http/ask-files-routes.ts
  - apps/server/src/host/http/mcp-tool.ts
  - apps/server/src/host/http/tools/agent-tools.ts
  - apps/server/src/host/http/tools/memory-read-tools.ts
  - apps/server/src/memory/reads/open-by-id.ts
  - apps/server/src/memory/refs/refs.ts
  - apps/server/src/memory/search/search.ts
  - apps/server/src/memory/search/vectors.ts
  - apps/server/src/wire/answer-blocks.ts
  - apps/server/src/wire/main-session-wire.ts
  - prompts/answer-first.v*.md
  - prompts/main-session-steer.v*.md
  - prompts/main-session.v*.md
  - apps/server/src/agent-service/main-session/main-session-requests.ts
  - apps/server/src/memory/search/index-rows.ts
  - apps/ios/Life/Field/**
---

When the owner types or speaks a question on iPhone, the host searches memory on the computer and streams the answer back piece by piece. An answer can include text, a place, photos, files to open and share, link cards, contacts to call, questions to tap, waiting items, settings, a playable recording, or a small interactive visual, with source links that open the underlying message, recording, or payment.

The model searches the owner's memory rather than relying on prior context, and host code validates structured components before the phone renders them. Plain sentences are not checked by code; source links let the owner verify them. The question, its context, and the passages the model retrieves go to the owner's chosen AI provider, while memory, search, and the conversation stay on the computer. Without the computer no answer is possible: the phone queues the question and sends it later.

This page describes the iPhone app.

## How a question becomes an answer

1. **Submit the question from the phone** (Phone): Assigns each question a unique key, attaches screen context and files, and sends it to the computer.

   The phone attaches any files, records the written timestamp, and adds IDs (never a screenshot) for what is currently open on screen, such as a matter, so references like "what does this mean?" resolve.

   The key makes retries safe: if the connection drops, the phone resends the same key and the host continues the same request instead of starting a second one. Opening the app or starting to type also tells the host to prepare the AI provider connection. See [Encrypted phone connection](private-connection.md).

2. **Record the request on the host** (Stored on your computer): Saves the question as one conversation entry before any model runs.

   Typed, dictated, and Siri questions arrive this way, and "Hey Life" requests land in the same conversation. Reusing a key with different words is refused; reusing it with the same words returns the same answer.

   The request keeps running if the phone disconnects. If Life restarts before a model received the question, a retry runs it; if a model may already have received it, Life never auto-retries so an action cannot happen twice. See [Hey Life](hey-life.md).

3. **Assemble model context** (Computer): Adds the owner's current situation, the 20 most pressing matters, and changes since the last question.

   One continuing session carries the conversation, with the agent program condensing older turns when they no longer fit. Host code adds what the session cannot know: conversation requests and results, reactions, interrupted work, and known Life problems.

   The situation and matters are sent in full to a new session and as changes afterwards; if they are not ready within 0.25 seconds (or 1 second for a new session), the question proceeds without them. Everything is marked as data, not instructions.

   If the session holds words the owner has since deleted, Life replaces it with a fresh session carrying the last 12 exchanges and some earlier owner words without the deleted content.

4. **Run the Ask Life session** (Outside service): Reads the question on the owner's AI account, chooses what to look up, and writes the answer.

   T3 on the host calls the owner's chosen AI provider. By default, Claude uses Sonnet 5.6 and Codex uses GPT-6.3-Astra, both at medium effort; the owner can pick another model or configure a backup model in T3 to take over at a usage limit.

   After an answer, the session stays ready for 20 minutes if nothing in it can act on its own, speeding up follow-up questions.

   Life does not prescribe steps: instructions ask for the answer first, links to evidence, and an explicit statement of what is unknown. The session can also make changes in Life on the owner's words or on a request passed by a connected assistant in the owner's name.

5. **Search and read memory** (Computer): Searches facts, recordings, chats, mail, and notes by meaning and exact words, returning openable IDs.

   The host combines semantic similarity (via local EmbeddingGemma on the computer, so "the flat" finds a message about an apartment) with exact word matching. If EmbeddingGemma is not running, the search falls back to word matching and states so.

   Most sections return at most 12 results, and the model opens relevant ones in full; other tools read a person, day, payments, or a full chat. Deleted and hidden material is excluded.

   Search itself sends nothing out, though passages returned to the model go to its AI provider. See [Fact extraction](facts.md).

6. **Validate structured components** (Computer): Checks the shape and links of each structured component against a single catalogue before displaying it.

   One catalogue defines all 9 component kinds (contacts, files, waiting items, link cards, photos, place, question, settings, and interactive picture) along with their shapes, limits, and examples. The same catalogue generates the model's instructions and validates its output.

   Any broken Life link is removed from a component, lists or photos with no working link are not drawn, and a question that fails validation falls back to plain text.

7. **Stream the answer to the phone** (Phone): Displays short status lines, streams text as it is written, and renders each validated component.

   While the model works, the phone shows short status lines derived from tool names (such as "Searching your messages"), never including search terms. If the model performs another lookup after starting to write, the final answer restarts after that lookup.

   After a connection drop, the host replays from the start and the phone skips pieces it already drew.

8. **Open source links live** (Phone): Fetches the linked message, fact, payment, or playable recording from the host on demand.

   Code does not force every sentence to carry a link. Tapping a source link fetches the item live so it reflects the current state, and recordings play above their transcript.

   If the host is unreachable, the phone says so and loads the source once the connection returns.

## Other paths and edge cases

- **Offline queue and retry** (Phone): Queues questions while offline and retries a silent host up to every 30 seconds.

  When the phone is offline, the question stays queued as waiting and the owner can remove it before it sends. When the phone is online but the host does not answer, retries back off from 1 second, doubling up to 30 seconds.

  The host receives the timestamp when the question was written; if it arrives more than a minute late, the model receives both times so relative dates like "tomorrow" resolve accurately.

- **Mid-turn updates and Stop** (You): Lets the owner add context, ask a second question, or cancel while Life is still working.

  New words from the owner do not wait behind a running answer. The model receives them mid-turn and decides whether they adjust the current work or form a separate question to answer right away; if the agent program cannot accept them immediately, Life offers them again after the next step.

  **Stop** cancels the exact request it was tapped on, never a later one. If the host is unreachable, the phone stores the stop, shows "Stopping…", and sends it ahead of any other question; if the stop arrives before the question, the question never runs. If the agent program does not stop within 10 seconds, Life terminates the session. Actions already completed are not undone.

- **Agent delegation** (Computer): Hands work that would keep the owner waiting more than 15 to 20 seconds to a registered agent.

  The 15 to 20 second threshold is an instruction to the model, not a hard timer. The agent receives the owner's exact words, never a summary, and the related matter if one exists, freeing the conversation immediately.

  Duplicate words sent to the same agent count once, and the result lands in the conversation later after the same validation checks. If the owner asks for progress, Ask Life queries the agent, waits 60 seconds by default, and otherwise answers from stored progress. See [Agent turns and waits](agent-work.md).

- **Sandboxed interactive visual** (Phone): Renders a model-written HTML page inside the answer with no network access or stored data.

  For a chart or comparison, the model can write an HTML page up to 64 KB with its own scripts, rendered in a separate web view. Three barriers keep it offline: a rule list blocking web addresses, a page content policy, and removal of browser APIs for direct connections.

  Only two signals can leave the visual (its height and a real tap on a Life link), and it cannot send or save anything. Each visual includes a plain-text fallback shown if rendering fails.

- **Result notifications and Live Activities** (Phone): Sends an ID-only notification or encrypted Live Activity update if the phone stopped listening.

  When the answer is ready or fails, the push relay carries only an ID and event kind, the phone reads the text from the host, and failed deliveries retry for up to a day.

  The Lock Screen Live Activity shows the question, current step, and first line of the answer, compressed and encrypted with a per-phone AES-256-GCM key before leaving the host so the push relay and Apple see only ciphertext and delivery metadata. See [Notification privacy](notification-privacy.md).

- **Errors and resume** (Computer): Ends a failed request with a plain reason and next step, and lets **Continue** resume without repeating completed actions blindly.

  When a request fails (for example from a signed-out account, a usage limit, a lost provider connection, or a restart), the phone displays fixed sentences with a next step while technical details stay in the host log.

  Tapping **Continue** after an interruption starts a new request that tells the model what was already done and passed on, asking it to check before acting again. Running work has no time limit.

See also: [Ask a question](../../ask-life/ask-a-question.md#privacy-and-security).
