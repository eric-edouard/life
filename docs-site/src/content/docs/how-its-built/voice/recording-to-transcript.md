---
title: Recording transcription
description: How pendant audio is segmented, transcribed, diarized and aligned to clock time.
code:
  - apps/ios/Kit/Sources/SourceStore/SourceStore.swift
  - apps/ios/Kit/Sources/Timeline/Activity.swift
  - apps/ios/Kit/Sources/Upload/SpeechFragment.swift
  - apps/voice-identity/app.py
  - apps/voice-server/src/cut/cutter.ts
  - apps/voice-server/src/cut/grouping.ts
  - apps/voice-server/src/thin-phone/**
  - apps/voice-server/src/transcribe/config.ts
  - apps/voice-server/src/transcribe/jobs.ts
  - apps/voice-server/src/transcribe/route-turns.ts
  - apps/voice-server/src/transcribe/transcript.ts
---

The pendant records Opus audio in numbered pages. The phone copies those pages, drops long silences, and uploads speech segments to the voice server. The voice server joins segments into blocks, runs diarization and transcription, and maps block offsets back to wall-clock time to store a timestamped transcript.

<!-- visual: recording-to-transcript -->

The diagram shows the "on this computer and cloud" setting, where all three local models and the cloud model run.

## Components

| Component | Work | Stored data |
| --- | --- | --- |
| Pendant | Records Opus audio in numbered pages | Pages, until the phone confirms them |
| iPhone app | Copies pages, selects speech, uploads segments | Pages on disk, then speech segments |
| Voice server | Joins blocks, routes turns, stores the transcript | One SQLite file and an audio folder |
| Speech service | Runs local diarization, language, and transcription models | No audio and no voice embeddings |

With an Android phone, the voice server performs speech selection instead of the phone.

The phone confirms only an unbroken run of pages that are saved on disk, recorded as missing, or kept as raw bytes. The pendant erases pages only up to that confirmed index.

## Transcription modes

| Setting | On the host | In the cloud |
| --- | --- | --- |
| This computer (default) | Diarization and transcription | Nothing |
| This computer and cloud | Diarization, language detection, and transcription | Turns of 1 second or more in a non-local language, with up to 100 spelling hints such as names |
| Cloud | Nothing | The whole block, with the same hints |

English, French, German, Spanish, Italian, and Portuguese are transcribed locally. By default the language detection model does not run, so other languages keep Parakeet's output, which can be inaccurate. Both cloud settings also require the host's permission and an OpenRouter key.

## Segmentation and block limits

- **Speech detection**: Silero or Apple's sound classifier must detect speech; audio that neither classifier could score is also kept. Life retains 1 second of padding on each side and keeps gaps shorter than 3 seconds.
- **Upload segment**: Ends at a pause, at "Hey Life" or a button press, at a quiet second after 60 seconds, or at 90 seconds of speech.
- **Block**: At 2 minutes of speech, a block splits at the widest gap after 90 seconds. It also closes at a 5-second pause once it holds at least 1 minute, 30 seconds after the last speech, or when a request ends. Separate audio segments are placed 0.4 seconds apart inside a block.
- **Conversation**: Ends after 5 minutes without speech.

## Failure handling

- **Retries**: A failed block is retried three times, then marked failed while the audio stays on disk. Unreadable audio fails immediately, and a busy speech service is waited for.
- **No silent cloud escalation**: A local transcription failure never sends audio to the cloud.
- **No duplicate billing**: A cloud request that may already have been billed is never retried, so its turns can remain without transcript text.

## In the code

- `apps/ios/Kit/Sources/SourceStore/SourceStore.swift`: `ackableIndex`, which pages the pendant may erase
- `apps/ios/Kit/Sources/Timeline/Activity.swift`: speech selection
- `apps/voice-server/src/cut/cutter.ts`: block closing rules
- `apps/voice-identity/app.py`: local models
- `apps/voice-server/src/transcribe/route-turns.ts`: cloud turn routing and transcript merge
- `apps/voice-server/src/transcribe/transcript.ts`: `captureMillis`, mapping block seconds to clock time

## Next steps

- [Transcription and speakers](../../voice-and-recordings/transcription-and-speakers.md#privacy-and-security): what recording transcription reads, stores, and sends, and how to change modes
- [Transcription reference](../../reference/how-it-works/transcription.md): full pipeline and model details
- [Connection to the pendant](../../reference/how-it-works/pendant-link.md): how pages transfer from the pendant to the phone
