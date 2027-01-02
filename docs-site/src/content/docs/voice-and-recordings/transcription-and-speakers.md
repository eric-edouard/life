---
title: Transcription and speakers
description: Local and cloud speech-to-text modes, custom words and local speaker voiceprint recognition.
code:
  - apps/android/app/src/main/kotlin/com/ericedouard/life/settings/phone/PendantPages.kt
  - apps/ios/Life/Settings/Areas/Pendant/PendantMorePage.swift
  - apps/voice-server/src/naming/naming-queue.ts
  - apps/voice-server/src/routes/owner-voice.ts
  - apps/voice-server/src/speakers/recognition.ts
  - apps/voice-server/src/store/people/vocabulary.ts
  - apps/voice-server/src/transcribe/config.ts
  - apps/voice-server/src/transcribe/mai.ts
  - apps/voice-server/src/transcribe/route-turns.ts
---

By default, Life transcribes recordings and recognizes speakers locally on your computer. You can opt in to cloud transcription for additional languages or all recordings, add custom words, and enroll voiceprints so Life matches speakers across recordings.

## Choose a transcription mode

Open **Settings → Pendant → Voices and words** and pick a mode:

| Mode | What runs where |
| --- | --- |
| **On your computer** (default) | All transcription runs locally. Supports English, French, German, Spanish, Italian, and Portuguese |
| **Cloud for some languages** | Local for those 6 languages; speech of at least 1 second in other languages goes to Microsoft through OpenRouter |
| **Cloud** | Whole recordings go to Microsoft through OpenRouter |

Life does not silently switch to cloud transcription if local setup or an API key is missing. Cloud transcription is billed per use on your OpenRouter account.

Add hard-to-spell names under **Settings → Pendant → Voices and words → Custom words**.

> **Note:** [OpenRouter’s privacy settings](https://openrouter.ai/docs/guides/features/zdr#allowing-or-excluding-safety-retention) can allow a provider to store audio for abuse checks even when Life requests zero retention. Choose **ZDR only** for both model groups to exclude those providers.

## Enroll and name speakers

Your computer builds local voiceprints to match speakers across recordings. It attempts a match once a speaker has at least 8 seconds of clean speech and leaves ambiguous voices unnamed.

1. Open **Settings → Pendant → Voices and words → Voice recognition** to enroll your voice with your phone's microphone or existing clips. On iPhone, you can also choose **Record with your pendant**.
2. Open **Settings → Pendant → Voices and words → Speaker names** to name unknown voices.
3. Optional: Tap **Practice “Hey Life”** to save three short clips for wake training.

## Privacy and security

- Reads: Recorded audio from your pendant and voice notes from chats.
- Stored: Recordings, transcripts and voiceprints stay on your computer. **Practice “Hey Life”** clips save only when you record them. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: No audio leaves for transcription when both **Speech to text** and **“Hey Life” questions** are set to **On your computer**. They are separate settings. Cloud modes send audio and up to 100 spelling hints (your **Custom words**, then names and nicknames of people Life knows) to Microsoft on Azure through OpenRouter with a zero retention request. Voiceprints stay on your computer.
- Who approves: You choose the transcription mode, enroll your voice and confirm suggested speaker names.
- Turn it off: Set **Speech to text** and **“Hey Life” questions** to **On your computer**.
- Limits: Speaker recognition can misattribute a turn in noisy rooms or short clips. Voiceprints are encrypted only when folder encryption is on.

## Next steps

- [Choose sources](../sources/choose-sources.md): select which messaging apps, email accounts, and notes Life reads
- [Recording transcription](../how-its-built/voice/recording-to-transcript.md): see how recordings become transcripts
- [Speaker identification](../how-its-built/voice/voices-and-names.md): learn how local voiceprints match speakers across recordings
