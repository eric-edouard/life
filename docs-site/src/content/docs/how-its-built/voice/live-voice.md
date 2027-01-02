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

When a paired phone or Mac app opens `GET /live-voice/conversation` over the Mac link, the host opens a single realtime connection to the configured provider (Google Gemini or OpenAI) using the owner's API key. Life passes its voice prompt (`prompts/live-voice.v5.md`) and the last six exchanges of the Life chat, then closes the provider connection when the conversation ends. The phone never holds the API key.

Only one live voice conversation runs at a time; opening another replaces the active one.

## Tools available to the voice model

The voice model has three tools:

- **Ask Life**: Sends a question to the Ask Life session (`input: "live"`). Each call carries the transcript as the owner's words, the voice model's own `reading` as data, and the screen the app last posted to `POST /live-voice/screen`. The voice provider never receives that screen.
- **Look up a name**: Resolves an uncertain name against names already in memory. Host code returns at most five phonetically similar names and never includes anyone the owner hid. The voice model never receives a full contact list.
- **End the conversation**: Signals that the spoken exchange is finished.

## Syncing with the Life thread

Every 3 seconds, Life compares the newest 20 thread entries. Any entry answered or posted since the conversation started is forwarded to the voice model as background, excluding entries written by this conversation and entries about anything the owner hid.

The voice speaks Life's answer to a live question when the Ask Life session finishes it, either through the turn's final reply or via `answer_follow_up`. An earlier partial update sent with `deliver_part` appears in the chat and reaches the voice only as background. Life's host instructions (`prompts/host-access.v4.md`) follow this rule so an urgent answer ends the turn while a worker handles any remaining work.

When the voice answers directly without calling Ask Life, Life stores a thread entry of kind `voice_exchange` with no owner words. It starts no turn, triggers no notification, and cannot back any action, send, or deletion. The Ask Life session reads it along with the next question.

> **Note:** Live voice questions always hold outgoing message drafts for the owner's **Send** confirmation and never pass typed-only guards.

## Ending and timeouts

- **Spoken end**: When the model decides from the owner's words that the owner is finished, it says goodbye and calls its end tool. Life keeps listening briefly: if the owner keeps speaking, the conversation continues; otherwise two soft notes play and the session closes.
- **Inactivity**: The conversation closes after 5 minutes with no speech and no question in flight.
- **Connection heartbeat**: The stream sends an `alive` heartbeat every 5 seconds and closes after 10 seconds with no input from the phone. Life holds the conversation open for the same phone to reconnect for 60 seconds.

## Settings, keys, and starting from a turn

API keys are stored in a private file on the host, configured only from a paired phone or Mac app over the Mac link, and verified with the provider before saving. A setting changed mid-conversation applies to the next one; switching live voice off ends the running conversation immediately.

While a voice provider is ready, the Ask Life session is offered `start_live_voice`. Calling it stamps `startsLiveVoice: true` on the stored thread entry so the foreground app (or a tap on the notification) opens the live conversation.

## Next steps

- [Ask a question](../../ask-life/ask-a-question.md): what reaches Google or OpenAI during live voice conversations and how to configure it
