---
title: Live voice conversations
description: How a spoken conversation runs between the phone, Life and Gemini or ChatGPT, and how it ends.
code:
  - apps/server/src/host/http/live-voice/**
  - apps/server/src/core/live-voice-providers.ts
  - apps/server/src/host/http/live-voice/live-voice-context.ts
  - apps/server/src/host/http/live-voice/live-voice-conversation.ts
  - apps/server/src/host/http/live-voice-routes.ts
---

When a paired phone or Mac app opens `GET /live-voice/conversation` over the Mac link, Life opens one connection to the provider the owner chose, Google Gemini or OpenAI, with his own key. It passes Life's voice prompt (`prompts/live-voice.v5.md`) and the last six exchanges of the Life chat, and closes the connection when the conversation ends. The phone never holds the key.

One conversation runs at a time. Opening another replaces the current one.

## What the voice can do

The voice has three tools:

- **Ask Life.** Questions go to Life's main session (`input: "live"`). Each carries the transcript as the owner's words, the voice's own `reading` as data, and the screen the app last posted to `POST /live-voice/screen`. The provider never receives that screen.
- **Look up a name** it is unsure of. Code answers from the names already in memory: at most five that sound like it, never someone the owner hid. The voice never gets a contact list.
- **End the conversation.**

Every 3 seconds Life compares the newest 20 thread entries. An entry answered or posted since the start goes to the voice as background, except those this conversation wrote and those about something the owner hid.

The voice speaks Life's answer to a live question when that question is answered, by the turn's final reply or by `answer_follow_up`. A part sent earlier with `deliver_part` lands in the chat and reaches the voice only as background. Life's host instructions (`prompts/host-access.v4.md`) say so, so an urgent answer ends the turn and a worker takes what remains.

What the voice answers without asking Life is stored as a thread entry of kind `voice_exchange` with no owner words. It starts no turn, sends no notification, and no act, send or deletion can rest on it. Life's main session reads it with the next question.

Live questions hold outgoing message drafts for the owner's Send and never pass typed-only guards.

## How it ends

The model decides from the owner's words that he is finished, says goodbye and calls its end tool. Life keeps listening for a moment. If he goes on speaking, the conversation continues. Otherwise two soft notes play and it closes.

It also closes after 5 minutes with no words and no question in flight. The stream sends an `alive` heartbeat every 5 seconds and closes after 10 seconds with no input from the phone. Life keeps the voice for the same phone to come back to for 60 seconds.

## Settings and keys

Keys are kept in a private file on the computer, set only from a paired phone or Mac app over the Mac link, and checked with the provider first. A setting changed during a conversation applies to the next one. Switching the voice off ends the one that runs.

While a voice is ready, the main session is offered `start_live_voice`. It stamps `startsLiveVoice: true` on the stored thread entry, so the app in front, or a tap on the notification, starts the conversation.

Privacy: what reaches Google or OpenAI is in [Ask a question](../../ask-life/ask-a-question.md).
