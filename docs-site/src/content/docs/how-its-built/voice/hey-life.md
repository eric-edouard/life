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

Life transcribes each "Hey Life" voice request on two paths. A fast-track path transcribes live audio and sends the request within seconds, while full recording transcription runs afterward to fill in anything the fast track missed. The host matches both paths by start time so each request executes once.

<!-- visual: hey-life -->

The timings after speech ends are illustrative and depend on network and host speed.

## Components

| Component | Responsibility | Output |
| --- | --- | --- |
| Phone app | Scores the wake phrase, detects end-of-speech silence, sends the request | `ask_life` with `wakeStart`, `speechStart`, `closed`, and `isPartlyUnconfirmed` |
| Voice server | Runs fast-track transcription, verifies the speaker, transcribes the full recording | Verified transcript, or a reason code |
| Life server | Calls the fast model, matches both paths by start time, starts the work | One row in `thread_entry` per request or follow-up |

## Timing and thresholds

| Rule | Value |
| --- | --- |
| Wake score | 0.94 by default, configurable from 0.50 to 0.99 |
| Silence that ends a request | 1.2 s, after 0.5 s of speech or more |
| Fast model timeout | 3 s (a late or missing answer changes nothing) |
| Speaker verification wait | 12 s |
| Follow-up window | 15 s after the last speech, and at most 120 s after the first wake |

The fast model evaluates only the initial request, never a follow-up. Once a request closes, later speech requires saying "Hey Life" again.

## End-of-request detection

The owner can turn and address another person without pausing. The fast model identifies the last line directed at Life. When two consecutive model responses name the same cutoff line and speech continues past it, Life closes the request at that line and excludes later speech — sending the question to Life while dropping the side remark.

## Unverified speakers

If speaker verification does not confirm the owner on the fast track, the phone sends nothing and waits for full recording transcription. The full recording runs its own speaker check; if the speaker is still unknown, Life waits up to 40 seconds, then refuses the request and displays the reason.

By default, only "Hey Life" must match the owner's voice. Words from other speakers are removed, while uncertain segments remain and mark the request. Both the strict setting and every follow-up reject all unconfirmed segments.

## Cancellation

- **Tap × before sending**: Cancels the request. The host records a cancellation mark so full recording transcription cannot start it later.
- **Tap × after sending**: Drops only speech captured since sending; the request already in flight continues.
- **Spoken cancel**: Two consecutive fast-model responses recognizing a cancel stop the request.

## Approval before sending messages

An outgoing message can send immediately when the owner explicitly asks for it, subject to standard approval rules (such as asking when the recipient is ambiguous). A voice request additionally requires tapping **Send** when:

- The request closed because the owner addressed someone else, meaning a spoken cancellation right afterward was not captured
- Some words may belong to another speaker
- Life cannot match the outgoing message to the triggering request

## In the code

- `apps/ios/Kit/Sources/HeyLife/HeyLifeRun.swift`: transcription fast-track flow
- `apps/server/src/host/status/hey-life-request-end.ts`: fast-model cutoff check
- `apps/voice-server/src/naming/hey-life/hey-life-verified.ts`: speaker verification
- `apps/server/src/agent-service/main-session/thread-entries.ts`: start-time deduplication

## Next steps

- [Hey Life and dictation](../../ask-life/hey-life-and-dictation.md#privacy-and-security): what voice requests read, store, and send, and how to turn them off
- [Hey Life reference](../../reference/how-it-works/hey-life.md): wake scoring, follow-up windows, and deduplication rules
- [Speaker recognition](../../reference/how-it-works/speakers.md): how Life verifies the owner's voice
