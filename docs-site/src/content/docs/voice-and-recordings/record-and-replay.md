---
title: Record and replay
description: Pausing and resuming a Limitless Pendant, handling recording consent and replaying recorded audio.
code:
  - apps/android/app/src/main/kotlin/com/ericedouard/life/voice/ReadAlong.kt
  - apps/android/wear/src/main/**
  - apps/ios/Kit/Sources/Capture/RecordingControl.swift
  - apps/ios/Life/Playback/**
  - apps/ios/Life/Settings/Areas/Privacy/RecordingPrivacyPage.swift
  - apps/ios/Life/Settings/Areas/Voice/NewVoicesPage.swift
  - apps/ios/Life/Onboarding/Day/DayRecordingPrivacy.swift
  - apps/ios/Watch/**
---

Pause and resume a Limitless Pendant from Life, iPhone Control Center, Shortcuts, a watch, or the pendant button. Choose how much audio Life keeps, and replay recorded clips with highlighted transcripts.

## Pause and resume

- **In Life**: Open your pendant's status screen and turn **Recording** off to pause, or on to resume. Works on a connected Limitless Pendant. Life waits for the pendant to confirm, and already-recorded audio continues syncing while paused.
- **On the pendant**: Hold the Limitless Pendant button to toggle recording.
- **From iPhone Control Center or Shortcuts**: Use **Pendant Recording** in Control Center, or run the **Pause Pendant Recording** and **Resume Pendant Recording** Shortcuts without opening Life.
- **From a watch**: The Apple Watch and Wear OS apps show the recording state and pause or resume a Limitless Pendant through your phone.

If the pendant does not confirm, Life warns that the change may not have happened. Check the pendant light or try again.

## Recording consent

A pendant records all speech within earshot, including people who do not know it is running. Life has no built-in consent prompt or automatic pause when others speak. Pause recording whenever someone does not consent or where local law requires permission.

## Choose what Life keeps

On your phone, open **Settings → Pendant → Recording privacy**. By default, Life keeps everyone’s voices, audio, and words. Changes apply to new recordings: choosing to keep less requires tapping **Use this setting**, while choosing to keep more takes effect as soon as you tap.

- **My conversations**: Keeps conversations you take part in. Your computer needs local speech recognition and a sample of your voice. During setup, Life offers this choice after learning your voice; skipping leaves your settings alone.
- **Words only**: Deletes the audio once the words are clear. Earlier recordings stay, and **Save a copy** still includes the last day’s audio held on your phone.

With **My conversations**, open **Settings → Pendant → New voices** to review conversations Life thinks you missed. Tap a row to listen, **Keep** to save the whole conversation, or **Delete now** (which asks for confirmation). Otherwise Life deletes the conversation at the time shown, and does not use those words while they wait.

## Replay a recording

Play clips in Life on your phone from voice cards, search results, or **Voice recognition**. Each clip shows its words, highlights them as they play, and jumps to any word you tap.

A recording saved as words only displays “Audio not kept”. Choosing to keep less clears the recordings your phone kept for playback.

While your phone plays a clip out loud, Life marks that time so the pendant's copy is left out of transcripts.

> **Warning:** Dictation is different: a recording pendant can still capture and transcribe what you dictate, including in the cloud if you turned on cloud transcription. Pause the pendant before you dictate something private.

## Privacy and security

- Reads: Speech captured by your pendant while recording is on.
- Stored: Recordings and transcripts stay on your computer. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Playback streams to your paired phone over the encrypted link. Transcription stays on your computer unless you turn on cloud transcription.
- Who approves: You control pause and resume on your phone or pendant.
- Turn it off: Pause recording on the pendant or on its status screen in Life, or unpair the pendant.
- Limits: Dictation, and some playback, can still end up in a transcript. Deleting a recording from memory hides it; the audio stays on your computer.

## Next steps

- [Transcription and speakers](transcription-and-speakers.md): choose local or cloud transcription and enroll speaker voices
- [Memory processing pipeline](../how-its-built/memory/a-day-becomes-memory.md): see how recordings become stored facts
