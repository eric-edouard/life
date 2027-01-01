---
title: Dictation and transcription fallback
description: How dictation is transcribed on the phone and when audio falls back to the host or cloud.
code:
  - apps/ios/Kit/Sources/FieldDictation/Doubt.swift
  - apps/ios/Kit/Sources/FieldDictation/AppleThenHost.swift
  - apps/voice-server/src/transcribe/field-dictation.ts
  - apps/voice-server/src/routes/field-dictation.ts
  - apps/voice-identity/app.py
  - apps/android/app/src/main/kotlin/com/ericedouard/life/dictation/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/App.kt
---

The phone transcribes dictation audio on-device first. If the local result has low confidence or missing speech, the phone sends the audio to the paired host. If the owner allows it, the host sends segments in non-local languages to the cloud. Each step has a time limit. The phone then inserts the text into the field.

<!-- visual: dictation-escalation -->

The diagram shows an iPhone set to English with the "on this computer and cloud" setting. By default nothing goes to the cloud, so speech in a non-local language can produce words marked as uncertain or no text.

## Confidence thresholds

Apple's recognizer does not return an error for a language it was not configured for. It outputs similar-sounding words or omits that segment while reporting high confidence on the rest. Life checks two metrics.

| Uncertainty | Average confidence | Voice without a sure word | Host wait limit |
| --- | --- | --- | --- |
| None | 0.75 or more | 2 seconds or less | Not requested |
| Mild | Under 0.75 | Over 2 seconds | 4 seconds, or 15 if it answered a preview |
| Strong | Under 0.5 | Over 3 seconds | 15 seconds |
| Apple failed, or detected voice for 1 second or more with no words | | | 90 seconds, or 30 if it answered no preview |

Either condition triggers fallback. A word counts as sure at 0.6 confidence or above. If the wait expires, Apple's text is inserted into the field, marked as uncertain, and is never sent automatically.

## Preview and final requests

While the owner speaks, the iPhone checks the last 4 seconds every 4 seconds. Starting from the first uncertain stretch, or when Apple's recognizer takes over 3 seconds for one, it sends the recording so far to `POST /dictation/composer`, up to about twice a second. The host's words show in the field as he speaks: words that two previews agree on no longer change, and the newest may be corrected. Previews never use the cloud, and only the final text goes into the draft.

After recording stops, the host transcribes the full recording if uncertainty remains. It is also asked when the iPhone takes longer than 4 seconds or a tenth of the recording, or 1 second if it was already hearing the recording. The first good text is used. The host holds the audio in memory only and caches the finished transcript in memory for 10 minutes so retries are not billed twice. If a cloud segment returns no text, the full response fails.

Segments sent to the cloud include up to 100 spelling hints, such as names from the directory.

## Android fallback

Android uses the same order with different thresholds:

- Android's on-device recognizer runs first. Its text is used if every segment has confidence 0.8 or higher.
- Otherwise the paired host transcribes the recording. It is also asked when the phone takes longer than 4 seconds or a tenth of the recording, or 1 second if it answered a preview, and the first good text is used. Android allows 120 seconds for its own recognizer and the host combined, and waits 30 seconds for a host that answered no preview. If no host is paired or it does not respond, any text Android recognized is inserted and marked as uncertain.
- While the owner speaks, a paired phone sends the recording to the host about every second regardless of confidence, and shows its words in the field as on the iPhone.

On both platforms a recording stops after 10 minutes. Unfinished audio stays on the phone for up to 7 days (on disk and in memory) for retry in both message fields and ordinary text fields, surviving app restarts and re-pairing.

## In the code

- `apps/ios/Kit/Sources/FieldDictation/Doubt.swift`: confidence and uncovered-voice thresholds
- `apps/ios/Kit/Sources/FieldDictation/AppleThenHost.swift`: fallback order and timeouts
- `apps/voice-server/src/transcribe/field-dictation.ts`: host dictation endpoint
- `apps/voice-identity/app.py`: Parakeet and per-phrase language detection
- `apps/android/app/src/main/kotlin/com/ericedouard/life/App.kt`: Android dictation flow

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Hey Life and dictation](../../ask-life/hey-life-and-dictation.md#privacy-and-security).

More detail: [Dictation](../../reference/how-it-works/dictation.md).
