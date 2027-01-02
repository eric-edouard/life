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

Life transcribes field dictation on the phone first. If the local recognizer returns low confidence or misses speech, the phone escalates the audio to the paired host; if the owner has enabled cloud fallback, the host forwards segments in non-local languages to the cloud. Each stage is bounded by a timeout before the phone inserts the resulting text into the field.

<!-- visual: dictation-escalation -->

The diagram shows an iPhone set to English with the "on this computer and cloud" setting. By default nothing leaves the host for the cloud, so speech in a non-local language can produce words marked as uncertain or no text.

## Confidence thresholds on iPhone

Apple's on-device recognizer does not return an error when the speaker uses an unconfigured language; instead, it outputs similar-sounding words or omits the segment while reporting high confidence on the rest. Life evaluates two metrics and triggers host fallback when either condition is met:

| Uncertainty | Average confidence | Voice without a sure word | Host wait limit |
| --- | --- | --- | --- |
| None | 0.75 or more | 2 seconds or less | Not requested |
| Mild | Under 0.75 | Over 2 seconds | 4 seconds, or 15 if it answered a preview |
| Strong | Under 0.5 | Over 3 seconds | 15 seconds |
| Apple failed, or detected voice for 1 second or more with no words | | | 90 seconds, or 30 if it answered no preview |

A word counts as sure at confidence 0.6 or above. If the host wait limit expires, Life inserts Apple's text marked as uncertain and never sends it automatically.

## Live previews and final requests

- **Live previews**: While the owner speaks, the iPhone inspects the last 4 seconds every 4 seconds. Starting from the first uncertain stretch, or whenever Apple's recognizer takes more than 3 seconds for a stretch, the iPhone sends the recording so far to `POST /dictation/composer` up to about twice a second. The host's words appear in the field as the owner speaks: words that two consecutive previews agree on lock in, while the newest words can still adjust. Previews never use the cloud, and only the final transcript enters the draft.
- **Final transcription**: After recording stops, the host transcribes the full recording if uncertainty remains, or if the iPhone takes longer than 4 seconds or one-tenth of the recording (1 second if the host was already hearing the recording). Life uses whichever good transcript finishes first.
- **Host memory and cloud hints**: The host holds dictation audio in memory only and caches the finished transcript in memory for 10 minutes so retries are not billed twice. Segments sent to the cloud include up to 100 spelling hints, such as names from the directory. If a cloud segment returns no text, the full response fails.

## Android fallback

Android follows the same escalation order with its own thresholds:

- **On-device first**: Android's on-device recognizer runs first; Life uses its text directly if every segment has confidence 0.8 or higher.
- **Host escalation**: Otherwise, the paired host transcribes the recording. The host is also asked when the phone takes longer than 4 seconds or one-tenth of the recording (1 second if it answered a preview), and the first good text wins. Android allows 120 seconds for its own recognizer and the host combined, and waits 30 seconds for a host that answered no preview. If no host is paired or it does not respond, Life inserts Android's text marked as uncertain.
- **Live previews**: While the owner speaks, a paired Android phone sends the recording to the host about every second regardless of confidence and displays its words in the field as on iPhone.

> **Note:** On both iPhone and Android, a dictation recording stops after 10 minutes. Unfinished audio stays on the phone for up to 7 days (on disk and in memory) for retry in both message fields and ordinary text fields, surviving app restarts and re-pairing.

## In the code

- `apps/ios/Kit/Sources/FieldDictation/Doubt.swift`: confidence and uncovered-voice thresholds
- `apps/ios/Kit/Sources/FieldDictation/AppleThenHost.swift`: fallback order and timeouts
- `apps/voice-server/src/transcribe/field-dictation.ts`: host dictation endpoint
- `apps/voice-identity/app.py`: Parakeet and per-phrase language detection
- `apps/android/app/src/main/kotlin/com/ericedouard/life/App.kt`: Android dictation flow

## Next steps

- [Hey Life and dictation](../../ask-life/hey-life-and-dictation.md#privacy-and-security): what dictation reads, stores, and sends, and how to configure fallback
- [Dictation reference](../../reference/how-it-works/dictation.md): detailed timeout, retry, and preview rules
