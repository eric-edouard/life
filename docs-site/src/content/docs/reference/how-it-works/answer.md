---
title: "Question answering"
description: "Processes a typed or spoken question on the phone into an answer with validated components and source links."
code:
  - apps/ios/Kit/Sources/LifeNavigation/Navigation/RichVisualWebKit.swift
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

Processes a typed or spoken question on the phone into an answer with validated components and source links.

The owner types or says a question, and the answer appears piece by piece on the phone. It can hold text, a place, photos, files to open and share, link cards, contacts to call, questions to tap, waiting items, settings, a playable recording or a small interactive picture. A link opens the message, recording or payment it came from.

The model searches the owner's memory rather than relying on prior context, and code validates structured components before the phone renders them. Plain sentences are not checked by code; source links let the owner verify them.

The question, its context and what the model reads go to the AI provider the owner chose. Memory itself, its search and the conversation stay on the computer. Without the computer no answer is possible: the phone keeps the question and sends it later.

This page describes the iPhone app.

## Steps

1. **Question submission** (Phone): The phone gives each question its own key, adds what is on the screen, and sends it to the computer.

   The question carries its files, the time it was written, and references to what is open on the screen, such as a matter. That is how “what does this mean?” can be understood. The references are ids, not a picture of the screen.

   The key makes a retry safe. If the connection breaks, the phone sends the same key again, and the computer continues the same request instead of starting a second one. When the owner opens the app or starts to type, the phone also tells the computer to prepare the connection to the AI provider. See [Encrypted phone connection](private-connection.md).

2. **Request record** (Stored on your computer): The computer stores the question as one entry of the conversation before any model works on it.

   Typed, dictated and Siri questions arrive this way, and “Hey Life” requests end in the same conversation. The same key with other words is refused, and the same key with the same words gets the same answer.

   The request continues even if the phone disconnects. If Life restarts before a model received the question, a retry runs it. If a model may already have received it, Life never runs it again by itself, because an action could happen twice. See [Hey Life](hey-life.md).

3. **Model context** (Computer): Code adds the owner's current situation, the 20 most pressing matters and what happened since the last question.

   One long session carries the conversation, and older parts are condensed by the agent program when they no longer fit. Life adds what the session cannot know: requests and results that appeared in the conversation, reactions, interrupted work, and known problems of Life itself.

   The situation and matters are sent whole to a new session, and afterwards only what changed. If they are not ready within a quarter of a second, or 1 second for a new session, the question goes without them. All of this is marked as data, not as instructions.

   A session is replaced when it holds words the owner has since deleted. The new one receives the last 12 exchanges and some earlier words of the owner, without what was deleted.

4. **Ask Life session** (Outside service): A model on the owner's own AI account reads the question, chooses what to look up, and writes the answer.

   The agent program T3 runs on the computer and calls the provider the owner chose. Without another choice, Claude uses Sonnet 5.6 and Codex uses GPT-6.3-Astra, both at medium effort. The owner can pick another model for Ask Life. If the owner set a backup model in T3, it can take over when the account reaches its usage limit.

   After an answer, the session can stay ready for 20 minutes, so that the next question starts faster. It is kept only when nothing in it can still act by itself.

   Life does not prescribe the steps. The instructions ask for the answer first, for links to the evidence, and for a clear statement of what is unknown. The session can also change things in Life on the owner's words, or on a request passed by a connected assistant in the owner's name.

5. **Memory search and reads** (Computer): Searches facts, recordings, chats, mail and notes by words and by meaning. Each result has an id that opens it.

   The search compares meaning with a small model on the computer (EmbeddingGemma), so “the flat” can find a message about an apartment. It also matches the exact words, and combines both rankings. If the small model is not running, only words are matched, and the result says so.

   Most sections show at most 12 results. The model then opens the ones that matter in full. Other tools read a person, a day, payments or a whole chat. Deleted and hidden material is left out of the search.

   The search itself sends nothing out, but the passages the model receives go to its provider. See [Fact extraction](facts.md).

6. **Component validation** (Computer): One catalogue defines the 9 kinds of parts. Code checks the shape and the links before showing one.

   The model writes a component as data, for example a place with its name and address. The catalogue holds the shape, the limits and an example for each: contacts, files, waiting items, link cards, photos, place, question, settings and interactive picture. The same catalogue is used to write the model's instructions and to check its output.

   A link to something in Life that does not open is removed from the component. A list of items or photos with no working link is not drawn. A question that fails the check is shown as plain text.

7. **Answer streaming** (Phone): The phone shows each step, then the words as they are written, and each part once it passed its check.

   While the model works, the phone shows short descriptions such as “Searching your messages”. Code writes them from the name of the tool, and never includes the search words. When the model looks something up after it began to write, the final answer starts again after that lookup.

   After a break in the connection, the computer repeats the pieces from the start and the phone skips those it already drew.

8. **Source links** (Phone): A tap on a link opens the original: a message, a fact, a payment, or a recording that plays.

   The model is asked to link its evidence, but code does not force every sentence to have a link. The phone asks the computer for the linked item at the moment of the tap, so it shows its current state. A recording plays above its words.

   If the computer is out of reach, the phone says so and loads the source when the connection returns.

## Other paths

- **Offline queue and retry** (Phone): An offline phone keeps the question and sends it later. A silent computer is tried again, up to every 30 seconds.

   Offline, the question is marked as waiting, and the owner can remove it before it is sent. When the phone is online but the computer does not answer, the phone tries again after 1 second, then after twice as long each time, up to 30 seconds.

   The computer receives the time at which the words were written. If they arrive more than a minute late, the model is told both times, so that “tomorrow” can be read correctly.

- **Mid-turn update or stop** (You): The owner can correct, add a second question or stop while Life works. New words go into the running work.

   New words do not wait behind the current answer. The model receives them during its work and decides: they either change the work or are a separate question, which can get its own answer at once. If the agent program cannot take them at that moment, Life offers them again after the next step.

   Stop ends the exact request it was tapped on, never a later one. If the computer cannot be reached, the phone keeps the stop, shows “Stopping…” and sends it before any other question. If the stop arrives before the question it ends, that question never runs. If the agent program does not stop within 10 seconds, Life stops its whole session. Actions already completed are not undone.

- **Agent delegation** (Computer): Work that would keep the owner waiting more than 15 to 20 seconds is given to another agent.

   The number is an instruction to the model, not a timer. The agent receives the owner's exact words, not a summary, and the related matter if there is one. The conversation is free again at once.

   The same words sent twice to the same agent count once. The result appears later in the same conversation, after the same checks as a direct answer. The owner can also ask how the work is going: the session asks the agent, waits 60 seconds by default, and otherwise answers from the stored progress. See [Agent turns and waits](agent-work.md).

- **Sandboxed interactive visual** (Phone): A small page written by the model runs inside the answer, without network access or stored data.

   For a chart or a comparison, the model writes the page itself, up to 64 KB with its own scripts. A separate web view shows it. Three barriers keep it offline: a rule list that blocks web addresses, a content policy in the page, and the removal of the browser functions for direct connections.

   Only two things leave the picture: its height, and a real tap on a link to something in Life. It cannot send or save anything. Each picture also comes with a plain text version, which the phone shows if the drawing fails.

- **Result notification** (Phone): If the phone stopped listening, the computer sends a notification when the answer is ready or has failed.

   The notification service carries an id and the kind of event. The phone then reads the words from the computer. A failed delivery is tried again for up to a day.

   The Live Activity on the Lock Screen shows the question, current step and the first line of the answer, compressed and encrypted with a per-phone AES-256-GCM key before leaving the computer so the push relay and Apple see only ciphertext and delivery metadata. See [Notification privacy](notification-privacy.md).

- **Error handling and resume** (Computer): A failed request ends with a reason and a next step. Continue takes up the work without repeating it blindly.

   Examples are a signed-out account, a reached usage limit, a lost connection to the provider, or a restart. The phone shows fixed sentences, while the technical reason stays in the computer's log.

   After an interruption, Continue starts a new request that tells the model what was already done and passed on, and asks it to check before it acts again. There is no time limit on work that is running.

Privacy and security: [Ask a question](../../ask-life/ask-a-question.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
