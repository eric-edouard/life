---
title: Hey Life and dictation
description: Asking Life hands-free with Hey Life, dictating in text fields and setting voice verification.
code:
  - apps/ios/Life/HeyLife/**
  - apps/ios/Kit/Sources/HeyLife/**
  - apps/ios/Kit/Sources/AudioPipeline/Press/**
  - apps/ios/Life/Root/AppDelegate+Press.swift
  - apps/ios/Life/Settings/Areas/Pendant/PendantSettingsRows.swift
  - apps/ios/Life/Dictation/**
  - apps/ios/Kit/Sources/FieldDictation/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/heylife/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/spokenask/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/dictation/**
  - apps/server/src/host/watcher/spoken-ask/**
  - apps/voice-server/src/naming/hey-life/*.ts
  - apps/voice-server/src/naming/spoken-ask/*.ts
  - apps/voice-server/src/naming/press/*.ts
  - apps/voice-server/src/transcribe/field-dictation.ts
  - apps/server/src/wire/settings/setting-rows.json
---

Say "Hey Life" near a pendant to ask hands-free, or tap the microphone in a text field to dictate. Life verifies your voice before acting, and you choose whether it checks the wake phrase or every word.

## Turn on Hey Life

Detection on the phone is off by default. Your computer finds "Hey Life" in uploaded recordings either way.

1. Enroll your voice. See [Transcription and speakers](../voice-and-recordings/transcription-and-speakers.md).
2. Turn on **Hey Life** in **Settings**, **Pendant**, **Hey Life**.

Your iPhone or Android phone detects "Hey Life" on device and cuts the request after 1.2 seconds of quiet. Your computer then checks whether you finished, cancelled or triggered it by accident. If the phone misses the live wake, or the switch is off, your computer finds "Hey Life" in the uploaded recording and answers later.

You can also press the pendant button just after speaking: a short press on a Limitless pendant, or one tap on an Omi that streams live. Life then acts on what was just heard, by you or the people near you, following your button instruction. On iPhone and Android, change it in **Settings** › **Pendant** › **When I press the button**, or ask Life. A press works in silence too. If the pendant is paused, Life tells you and offers **Resume recording**. If anyone else spoke, or a voice is unsure, outgoing messages wait for **Send**.

## Voice verification

Open **Settings**, **Security** and choose under **Whose voice counts**:

| Choice | What Life checks |
| --- | --- |
| **Me saying “Hey Life”** (default) | Confirms your voice said "Hey Life" and removes speech confirmed as someone else. If any remaining word is unsure, outgoing messages wait for **Send** |
| **Only my voice, every word** | Every word must be in at least 1.5 seconds of clear speech confirmed as yours. Unsure or shorter speech is refused |

Follow-ups without a new "Hey Life" use the stricter every-word check. If Life refuses a "Hey Life" request because it could not confirm your voice, tapping **That was me** on that notice teaches that clip as your voice and runs the refused request once. Other speakers' words, deleted words and words already asked stay out.

## Dictate in a field

Tap the microphone in Ask Life or a chat composer. Your phone transcribes on the device, and can send short pieces of audio to your computer while you speak. When unsure, it sends the whole clip to your computer and marks unsure words to check before sending.

Start dictating in Life's chat and you can use the rest of the app while you talk. A bar at the bottom shows that Life still hears you, with **Stop** and **Send**. Tap its words to go back to the chat.

You can leave the app too: Life keeps recording. iPhone shows the time in the Dynamic Island and on the Lock Screen. Android shows a notification with **Stop**. Tap either to go back.

A pendant that is recording can also record and transcribe what you dictate. Pause it before you dictate something private. Unfinished dictation audio stays on your phone for up to 7 days.

On iPhone, **“Hey Life” questions** in **Settings**, **Pendant**, **Speech to text** chooses whether your computer or the cloud transcribes these questions. The default is your computer. Android lists the setting, but does not use it yet.

## Privacy and security

- Reads: Microphone audio for dictation and pendant audio for Hey Life.
- Stored: Unfinished dictation audio stays on your phone up to 7 days, excluded from cloud backup. Pendant recordings stay on your computer.
- Leaves your computer: No audio leaves for transcription when both **Speech to text** and **“Hey Life” questions** are set to **On your computer**. Cloud transcription sends audio and up to 100 spelling hints, including names of people Life knows, to Microsoft through OpenRouter. Your AI provider receives the question.
- Who approves: Code checks your voiceprint before acting on a question. Outgoing messages wait for **Send** if any word is unconfirmed.
- Turn it off: The **Hey Life** switch in **Settings**, **Pendant**, **Hey Life** stops detection on the phone only. Your computer still answers "Hey Life" requests it finds in uploaded recordings. To stop new requests from the pendant, pause recording.
- Limits: Under **Me saying “Hey Life”**, a few words from someone next to you can become part of your question. They cannot send a message without your **Send**. Your dictation can end up in a pendant recording.

How it works: [Hey Life voice requests](../how-its-built/voice/hey-life.md) and [Dictation and transcription fallback](../how-its-built/voice/dictation.md).

Next: [Siri, widgets and Live Activities](siri-widgets-and-live-activities.md).
