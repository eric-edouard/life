---
title: Record and replay
description: Pausing and resuming a Limitless Pendant, handling recording consent and replaying recorded audio.
code:
  - apps/android/app/src/main/kotlin/com/ericedouard/life/voice/ReadAlong.kt
  - apps/android/wear/src/main/**
  - apps/ios/Kit/Sources/Capture/RecordingControl.swift
  - apps/ios/Life/Playback/**
  - apps/ios/Life/Settings/Areas/RecordingPrivacyPage.swift
  - apps/ios/Life/Settings/Areas/NewVoicesPage.swift
  - apps/ios/Life/Onboarding/Day/DayRecordingPrivacy.swift
  - apps/ios/Watch/**
---

Pause a Limitless Pendant from Life, from iPhone Control Center or Shortcuts, or by holding the pendant button. Life does not ask others for recording consent; following local laws is up to you.

## Pause and resume

- In Life: open your pendant's status screen and turn **Recording** off to pause, on to resume. This works on a connected Limitless Pendant. Life waits for the pendant to confirm. Already-recorded audio still syncs while paused.
- On the pendant: hold the Limitless Pendant button to toggle recording.
- On iPhone without opening Life: use **Pendant Recording** in Control Center, or the **Pause Pendant Recording** and **Resume Pendant Recording** Shortcuts.
- On a watch: the Apple Watch and Wear OS apps show the recording state and pause or resume a Limitless Pendant through your phone.

If the pendant does not confirm, Life warns that the change may not have happened. Check the pendant light or try again.

## Recording consent

A pendant records all speech within earshot, including people who do not know it is running. Life has no built-in consent prompt or automatic pause when others speak. Pause recording whenever someone does not consent or where local law requires permission.

## Choose what Life keeps

On your phone, open **Settings** → **Pendant** → **Recording privacy**. By default Life keeps everyone’s voices, audio and words. Changes apply to new recordings. To keep less, choose **Use this setting**. Keeping more takes effect as soon as you tap.

- **My conversations** keeps conversations you take part in. Your computer needs local speech recognition and a sample of your voice. During setup, Life offers this choice after learning your voice. Skipping leaves your settings alone.
- **Words only** deletes the audio once the words are clear. Earlier recordings stay. **Save a copy** still includes the last day’s audio held on your phone.

With **My conversations**, open **New voices** under **Pendant** to review conversations Life thinks you missed. Tap a row to listen. **Keep** saves the whole conversation. **Delete now** asks for confirmation. Otherwise Life deletes it at the time shown. Life does not use those words while they wait.

## Replay a recording

A recording saved as words only says “Audio not kept”. Choosing to keep less clears the recordings your phone kept for playback.

Play clips in Life on your phone from voice cards, search results or **Voice recognition**. A clip shows its words, highlights them as they play and plays from a word you tap.

While your phone plays a clip out loud, Life marks that time, so the pendant's copy is left out of transcripts. Dictation is different: the pendant can still record and transcribe what you dictate, in the cloud if you turned on cloud transcription. Pause the pendant before you dictate something private.

## Privacy and security

- Reads: Speech captured by your pendant while recording is on.
- Stored: Recordings and transcripts stay on your computer, not encrypted by Life. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Playback streams to your paired phone over the encrypted link. Transcription stays on your computer unless you turn on cloud transcription.
- Who approves: You control pause and resume on your phone or pendant.
- Turn it off: Pause recording on the pendant or on its status screen in Life, or unpair the pendant.
- Limits: Dictation, and some playback, can still end up in a transcript. Deleting a recording from memory hides it; the audio stays on your computer.

How it works: [Memory processing pipeline](../how-its-built/memory/a-day-becomes-memory.md).

Next: [Transcription and speakers](transcription-and-speakers.md).
