---
title: "Dictation"
description: "Transcribes speech into iPhone app text fields on device, falling back to the paired host when confidence is low."
code:
  - apps/ios/Kit/Sources/AudioPipeline/DictationRecording.swift
  - apps/ios/Kit/Sources/FieldDictation/AppleSpeechDictation.swift
  - apps/ios/Kit/Sources/FieldDictation/AppleSpeechLiveBackend.swift
  - apps/ios/Kit/Sources/FieldDictation/AppleThenHost.swift
  - apps/ios/Kit/Sources/FieldDictation/DictatedText.swift
  - apps/ios/Kit/Sources/FieldDictation/Dictation+Problem.swift
  - apps/ios/Kit/Sources/FieldDictation/Dictation+Streaming.swift
  - apps/ios/Kit/Sources/FieldDictation/Dictation.swift
  - apps/ios/Kit/Sources/FieldDictation/DictationPress.swift
  - apps/ios/Kit/Sources/FieldDictation/DictationRecoveryStore.swift
  - apps/ios/Kit/Sources/FieldDictation/Doubt.swift
  - apps/ios/Life/Dictation/Dictating.swift
  - apps/ios/Life/Dictation/DictationCapture.swift
  - apps/ios/Life/Dictation/DictationField.swift
  - apps/ios/Life/Dictation/ProblemLine.swift
  - apps/ios/Life/Field/AskComposer.swift
  - apps/ios/Life/Items/SignInField.swift
  - apps/server/src/core/local-speech-languages.ts
  - apps/server/src/host/processes/voice.ts
  - apps/voice-identity/app.py
  - apps/voice-server/src/routes/field-dictation.ts
  - apps/voice-server/src/store/people/vocabulary.ts
  - apps/voice-server/src/transcribe/config.ts
  - apps/voice-server/src/transcribe/field-dictation.ts
  - apps/voice-server/src/transcribe/hear-routed.ts
  - apps/voice-server/src/transcribe/mai-pricing.ts
  - apps/voice-server/src/transcribe/mai.ts
  - apps/voice-server/src/transcribe/route-turns.ts
  - apps/voice-server/src/transcribe/speech-service.ts
  - apps/android/app/src/main/kotlin/com/ericedouard/life/dictation/**
---

In any text field of the iPhone app, the owner can tap the microphone to start and stop recording or hold it to record while pressed, and Life inserts the transcribed words at the cursor. On-device recognition runs first (fast, private, and offline) and falls back to the paired host only when confidence is low, since the host supports more languages than the iPhone's settings. Live words appear as the owner speaks once the host is listening; the iPhone's own recognition shows none while speaking.

Words are inserted verbatim as the speech model produced them: no AI model rewrites, shortens, or formats them, and Life adds only the needed spaces.

> **Note:** This page describes the iPhone app. Android uses its own rule: if every part has a confidence of 0.8 or higher, on-device words are used; otherwise the paired host transcribes the recording. If no host is paired or it does not answer, any recognized words are inserted marked as possibly wrong and are never sent automatically. Life provides no system keyboard for other apps and no dictation on Mac or PC. "Ask Life" via Siri is separate: Apple transcribes the speech and hands the text to Life.

## How dictation runs

1. **Start microphone input** (You): Taps or holds the microphone in a message field (Ask Life, chats, and drafts) or an ordinary text field (goals, instructions, and card notes).

   A press shorter than 0.3 seconds records until the next tap; a longer press records while held. Both field types keep a saved copy of the audio on failure so the owner can tap **Try again**.

   If the computer has no speech service yet, **Set up** replaces **Try again** and opens the remaining step (the phone speech download or host speech setup). With full speech downloaded, these fields work even while Recordings is off; the recording waits and goes to the computer only when the owner taps **Try again**. Password fields have no microphone, and the owner should take care with secrets spoken into other fields.

2. **Capture audio on the phone** (Phone): Records up to 10 minutes while ignoring "Hey Life" (the pendant still records as usual and can be transcribed like any other recording).

   Audio writes simultaneously to a local file excluded from iCloud backup so crashes or lost connections do not lose speech, and is deleted once words insert, when discarded, or after 7 days (both on disk and in memory). Recordings shorter than 0.5 seconds are dropped; a phone call or the 10-minute limit ends recording while keeping words captured so far.

3. **Transcribe on device with Apple speech** (Phone): Runs Apple's local speech recognition across multiple languages at once after the owner stops speaking.

   Apple's newer on-device recognition runs first, falling back to Apple's dictation model where the newer one does not support the iPhone or language. No audio goes to Apple, though Apple may download a language model once.

   Life tries the first 3 languages in iPhone language settings and keeps the highest-confidence result. A language known only to the older model (such as Thai) is tried only when the others have low confidence so it never slows them down, avoiding a separate language detector. The owner's custom name list is not used here.

4. **Check confidence and wait for the host if needed** (Phone): Routes low-confidence results or untranscribed speech to the paired host.

   When the owner speaks a language not in iPhone settings, Apple does not error: it writes similar-sounding words with low confidence or omits that section. Life therefore checks both average confidence and seconds of voice with no high-confidence word:

   - **High confidence**: Words insert immediately and nothing leaves the iPhone.
   - **Low confidence**: Waits for the host: 4 seconds if doubt is mild and the host has not answered yet, or 15 seconds otherwise.
   - **Empty Apple result**: Waits 90 seconds for the host, or 30 seconds if the host returned nothing while the owner spoke.
   - **Slow Apple recognition**: If Apple takes more than 4 seconds or one-tenth of the recording length (or more than 1 second if the host was already listening), the host is asked in parallel and the first good result wins.
   - **No host answer**: Apple's words insert under a warning line stating some may be wrong, and nothing is sent automatically.

5. **Transcribe locally on the host** (Voice server): Runs Parakeet after recording stops and checks the language of each phrase with VoxLingua107.

   Parakeet supports 25 European languages (including English, French, Greek, Polish, and Russian), which can be mixed. VoxLingua107 catches languages Parakeet does not know (such as Hindi, Thai, or Turkish); unsupported-language words are omitted when the entire recording is in that language and marked as possibly wrong when only part is.

   If every phrase is unsupported and only local speech is allowed, the host returns nothing and Apple's words are used; if only part is unsupported, local words insert marked as possibly wrong. Unsupported languages go to the cloud only under the mixed setting (**on this computer and cloud**). The host keeps no audio and caches finished text in memory for 10 minutes so a duplicate submission is never transcribed or billed twice.

6. **Insert the text** (Phone): Places the words at the original cursor position with only the needed spaces and changes nothing else.

   The iPhone replaces the selection or inserts at the cursor position from when recording started (or appends at the end if the field changed meanwhile so newer text is never overwritten). Saved audio is deleted only after insertion.

   No AI cleanup runs: filler words, repetitions, and punctuation come straight from the speech model. If the owner chose to send, the message sends now; an empty result in a message field never sends an older draft.

## Host transcription routing

When a recording reaches the paired host, the voice server applies the same **Speech to text** setting used for pendant recordings (see [Recording transcription](transcription.md)):

| Setting | What runs locally | What goes to the cloud |
| --- | --- | --- |
| **Local** | Everything stays on the computer via Parakeet | Nothing |
| **Mixed** | Parakeet handles English, French, German, Spanish, Italian, and Portuguese | Turns of at least 1 second in another recognized language |
| **Cloud** | Parakeet writes nothing | Entire recording after the owner stops speaking |

If any cloud part returns without words, the entire answer fails; Life never inserts text with a missing piece.

## Streaming, cloud details, and retries

- **Streaming host pre-transcription** (Voice server): Starts sending the recording to the computer as soon as early speech looks doubtful while the owner is still speaking.

  Every 4 seconds while the owner speaks, the iPhone checks the last 4 seconds. Clear chunks stay local; from the first doubtful chunk (or whenever Apple takes over 3 seconds for a check), audio recorded so far streams to the host until the owner stops, even if the owner cancels afterwards.

  Parakeet on the host transcribes live, settling older words at pauses after about 20 seconds and transcribing only newer audio so little remains at the end. Live words appear in the field, are replaced by the final transcript, never use the cloud, and stay in host memory only.

- **Custom vocabulary** (Stored on your computer): Sends the owner's word list and known people's names to help the cloud model spell them.

  The voice server keeps the owner's word list plus known people's names and aliases. Up to 100 entries (the owner's list first) accompany each recording sent to the cloud model, meaning those names leave the computer with the audio.

  Neither Apple speech nor Parakeet receives this list, so unusual names are more likely to be misspelled locally with no later correction.

- **Cloud transcription** (Outside service): Passes doubtful audio from the paired host through OpenRouter to Microsoft's MAI Transcribe 2.5 with zero data retention requested.

  The paired host (never the iPhone directly) sends the recording, restricted to Microsoft Azure, requesting zero data retention and forbidding data collection (billed by use). Only doubtful dictations reach the cloud when the host's **Speech to text** setting allows it (and in mixed mode, only unsupported-language segments).

- **Failure and retry** (Phone): Keeps the saved recording and offers **Try again** or **Discard** if neither phone nor host returns words within 120 seconds.

  Saved audio survives app restarts and re-pairing, is offered only in the same field or chat, and is never sent automatically.

See also: [Hey Life and dictation](../../ask-life/hey-life-and-dictation.md#privacy-and-security) for privacy and security details, or [How it works](../how-it-works.md).
