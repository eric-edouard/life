---
title: Dictation asks for help when unsure
description: How does Life decide whether the phone, the computer or the cloud writes a dictation?
---

The iPhone writes every dictation itself first. The sound goes further only when Apple's result is doubtful, and each step has a time limit.

<!-- visual: dictation-escalation -->

The figure uses an iPhone set to English and the setting "on this computer and cloud". By default nothing goes to the cloud. Speech in another language can then give words marked as possibly wrong, or no words.

## What counts as doubt

Apple's model reports no error for a language it was not asked to hear. It writes similar-sounding words, or leaves the part out and stays sure of the rest. Life therefore checks two values.

| Doubt | Average confidence | Voice without a sure word | Wait for the computer |
| --- | --- | --- | --- |
| None | 0.75 or more | 2 seconds or less | Not asked |
| Mild | Under 0.75 | Over 2 seconds | 4 seconds, or 15 if it has answered a preview |
| Strong | Under 0.5 | Over 3 seconds | 15 seconds |
| Apple failed, or heard a voice for 1 second or more but wrote no words | | | 90 seconds |

One of the two values is enough. A word is sure from 0.6. After the wait, Apple's words go into the field, marked as possibly wrong, and are never sent automatically.

## What is exchanged

While the owner speaks, the iPhone checks the last 4 seconds every 4 seconds. From the first doubtful stretch, it sends the recording so far to `POST /dictation/composer`. These previews never use the cloud and are not shown.

After the stop, the computer hears the whole recording if there is still a doubt. It keeps the sound in memory only. It also keeps a finished text in memory for 10 minutes, so a retry is not paid for twice. If a cloud part returns no words, the whole answer counts as failed.

A part sent to the cloud goes with up to 100 spelling hints, such as names of people the owner knows.

## On Android

The order is the same, with different rules:

- Android's on-device recognizer writes first. Its words are used if every segment has a confidence of 0.8 or more.
- Otherwise the paired computer hears the recording. The 4 and 15 second limits do not exist: Android allows 120 seconds for its own recognizer and the computer together. If no computer is paired or it does not answer, any words that Android recognized are used, marked as possibly wrong.
- While the owner speaks, a paired phone sends the recording to the computer every 4 seconds, whether or not there is doubt.

On both phones a recording ends after 10 minutes. Unfinished sound stays on the phone for a retry. On iPhone, this applies to message fields only.

## In the code

- `apps/ios/Kit/Sources/FieldDictation/Doubt.swift`: the two values
- `apps/ios/Kit/Sources/FieldDictation/AppleThenHost.swift`: the order and the waits
- `apps/voice-server/src/transcribe/field-dictation.ts`: the computer's answer
- `apps/voice-identity/app.py`: Parakeet and the language of each phrase
- `apps/android/app/src/main/kotlin/com/ericedouard/life/App.kt`: Android's order

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Hey Life and dictation](../../ask-life/hey-life-and-dictation.md#privacy-and-security).

More detail: [Dictation](../../reference/how-it-works/dictation.md).
