---
title: Hey Life voice requests
description: How voice requests are detected, transcribed, matched and sent.
code:
  - apps/ios/Kit/Sources/HeyLife/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/heylife/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/spokenask/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/wake/**
  - apps/server/src/host/status/hey-life-request-end.ts
  - apps/server/src/agent-service/main-session/thread-entries.ts
  - apps/server/src/agent-service/main-session/spoken-and-told-ask-intake.ts
  - apps/voice-server/src/naming/hey-life/*.ts
  - apps/voice-server/src/naming/spoken-ask/*.ts
  - apps/voice-server/src/wake/**
  - prompts/hey-life-request-end.v*.md
---

Life transcribes each voice request twice. The transcription fast track transcribes live audio and sends the request within seconds. The full recording transcription runs later and fills in anything the fast track missed. Life matches the two by start time, so a request runs once.

<!-- visual: hey-life -->

The timings after speech ends are illustrative and depend on network and host speed.

## Components

| Component | Work | Output |
| --- | --- | --- |
| Phone app | Scores the wake phrase, detects end-of-speech silence, sends the request | `ask_life` with `wakeStart`, `speechStart`, `closed` and `isPartlyUnconfirmed` |
| Voice server | Runs fast-track transcription, verifies the speaker, transcribes the full recording | Verified transcript, or a reason code |
| Life server | Calls the fast model, matches the two paths by start time, starts the work | One row in `thread_entry` per request or follow-up |

## Request limits

| Rule | Value |
| --- | --- |
| Wake score | 0.94 by default, configurable from 0.50 to 0.99 |
| Silence that ends a request | 1.2 s, after 0.5 s of speech or more |
| Fast model timeout | 3 s. A late or missing answer changes nothing |
| Speaker verification wait | 12 s |
| Follow-up window | 15 s after the last speech, and 120 s after the first wake at most |

The fast model evaluates only the first request, never a follow-up. Once a request closes, later speech requires a new "Hey Life".

## End-of-request detection

The owner can address another person without pausing. The fast model identifies the last line directed at Life. When two consecutive model responses name the same cutoff line and speech continues after it, the request closes at that line and later speech is excluded. For example, a question to Life is sent, and a side remark to someone else is dropped.

## Unverified speaker handling

If the speaker is not confirmed on the fast track, the phone sends nothing and waits for the full recording transcription. The full recording runs its own speaker check. If the speaker is still unknown, Life waits up to 40 seconds, then refuses the request and displays the reason.

By default, only "Hey Life" must match the owner's voice. Other speakers' words are removed. Uncertain segments remain and mark the request. The strict setting, and every follow-up, rejects all unconfirmed segments.

## Cancellation

- **×** before the request is sent: cancels it. The host records a cancellation mark so the full recording transcription cannot start it.
- **×** after sending: drops only speech captured since sending. The request continues.
- Spoken cancel: two consecutive fast-model responses cancel the request.

## Approval before sending

An outgoing message can send immediately when the owner explicitly asks for it. Standard approval rules still apply, such as asking when the recipient is ambiguous. A voice request also requires tapping **Send** when:

- the request closed because the owner addressed someone else, so a spoken cancellation immediately after was not captured
- some words may belong to another speaker
- Life cannot match the outgoing message to the triggering request

## In the code

- `apps/ios/Kit/Sources/HeyLife/HeyLifeRun.swift`: transcription fast track flow
- `apps/server/src/host/status/hey-life-request-end.ts`: fast-model cutoff check
- `apps/voice-server/src/naming/hey-life/hey-life-verified.ts`: speaker verification
- `apps/server/src/agent-service/main-session/thread-entries.ts`: start-time deduplication

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Hey Life and dictation](../../ask-life/hey-life-and-dictation.md#privacy-and-security).

More detail: [Hey Life](../../reference/how-it-works/hey-life.md) and [Speaker recognition](../../reference/how-it-works/speakers.md).
