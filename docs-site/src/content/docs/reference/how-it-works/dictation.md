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

Transcribes speech into iPhone app text fields on device, falling back to the paired host when confidence is low.

The owner taps the microphone in a field of the iPhone app, speaks, and finds the words at the cursor. A tap starts and stops. Holding the button records while it is held.

There is nothing to choose. The iPhone is fast, private and works without the computer, but it knows only the languages in its own settings. It evaluates its own confidence and sends only low-confidence recordings to the paired host, which supports more languages. Words show while the owner speaks once the computer is hearing him; the phone's own hearing shows none.

The words are inserted as the speech model wrote them. No AI model rewrites, shortens or formats them. Life only adds the needed spaces.

These steps describe the iPhone app. The Android app has dictation too, with its own rules: if every part has a confidence of 0.8 or more, its own words are used. Otherwise the paired host transcribes the recording. If no computer is paired or it does not answer, any words the phone recognized go in the field, marked as possibly wrong, and are never sent automatically. Life has no keyboard for other apps and no dictation into apps on the Mac or PC. “Ask Life” through Siri is separate: Apple turns that speech into text and Life receives the question.

## Steps

1. **Microphone input** (You): The owner taps or holds the microphone in the Ask Life field, a chat, or another text field of the iPhone app.

   Both message fields (Ask Life, chats and drafts) and ordinary text fields (such as goals, instructions and card notes) keep a saved copy of the sound after a failure so you can tap Try again.

   If your computer has no speech service yet, **Set up** takes the place of Try again and opens the step that is left: the speech download on the phone, or the speech step on the computer. With full speech downloaded, these fields work while Recordings is off. The recording waits, and goes to the computer only when you tap Try again.

   A press shorter than 0.3 seconds starts a recording that goes on until the next tap. A longer press records while the button is held. Password fields have no microphone; take care with secrets spoken into other fields.

2. **Audio capture** (Phone): The iPhone records up to 10 minutes.

   “Hey Life” is ignored while the microphone is open. The pendant still records as usual, and its speech can be transcribed like any other recording.

   While the owner speaks, the sound is also written to a file on the phone. It is deleted when the words are in the field, when the owner discards it, or after 7 days (both on disk and in memory). A crash or a lost connection therefore does not lose the speech. The file is not part of the iCloud backup.

   A recording under half a second is dropped. A phone call or the time limit ends the recording, and the words so far are still used.

3. **On-device Apple speech** (Phone): Apple's local model transcribes the whole recording after the owner stops, in several languages at once.

   Life uses Apple's newer on-device speech recognition, and Apple's dictation model where the first does not support the iPhone or the language. No sound goes to Apple. Apple may once download the model for a language to the iPhone.

   The first three languages of the iPhone's language settings are tried, and the result with the highest confidence is used. A language only the older model knows, such as Thai, is tried when the others have low confidence, so it never slows them. So Life needs no language detector. The owner's list of names is not used.

4. **Confidence check** (Phone): Routes low-confidence results or untranscribed speech to the paired host.

   When the owner speaks a language not in the iPhone's language list, Apple does not report an error. It writes similar-sounding words with low confidence, or leaves that part out and stays sure of the rest. So Life looks at two things: the average confidence, and how many seconds of voice have no sure word.

   Sure words are used at once, and nothing leaves the iPhone. Doubtful ones wait for the computer: 4 seconds if the doubt is mild and the computer has not answered yet, 15 seconds otherwise. If Apple gave nothing, 90 seconds, or 30 if the computer answered nothing while the owner spoke. When Apple takes longer than 4 seconds or a tenth of the recording, or 1 second if the computer was already hearing him, the computer is asked too and the first good words are used. Without an answer Apple's words are used, under a line that says some may be wrong, and nothing is sent by itself.

5. **Host local transcription** (Voice server): After the stop, Parakeet writes the complete text and a second model checks the language of each phrase.

   Parakeet writes 25 European languages, English, French, Greek, Polish and Russian among them, and the owner can mix them. Words of any other language, such as Hindi, Thai or Turkish, are left out when the whole recording is in it, and marked as possibly wrong when only part is. VoxLingua107, a language detector, checks phrase by phrase, because Parakeet writes wrong words or none for a language it does not know.

   If every phrase is in another language and only local speech is allowed, the computer gives nothing and Apple's words are used. If only a part is, the local words are inserted, marked as possibly wrong. Speech in another language goes further only when the owner allowed the mixed setting, “on this computer and cloud”.

   The computer keeps no sound. It remembers a finished text for 10 minutes in memory, so the same recording sent twice is not transcribed or paid for twice.

6. **Text insertion** (Phone): The iPhone puts the text where the cursor was, with the needed spaces, and changes nothing else.

   The words replace the selection or go to the cursor as it was when the recording started. If the field changed meanwhile, they go to the end, so no newer text is overwritten. Only after this is the saved sound deleted.

   There is no clean-up of the text by an AI model: filler words and repetitions stay, if the speech model wrote them. Punctuation comes from the speech model too.

   If the owner chose to send, the text is sent now. An empty result in a message field never sends the older draft.

## Other paths

- **Streaming host pre-transcription** (Voice server): While the owner still speaks, the first doubtful seconds start sending the recording to the computer.

   Every 4 seconds the iPhone checks the last 4 seconds. While they are clear, nothing is sent. From the first doubtful ones on, or when Apple takes over 3 seconds for a check, the recording so far goes to the computer until the owner stops, also if the owner then cancels.

   Parakeet on the computer transcribes it as it comes. After about 20 seconds the speech service settles the older words at a pause and transcribes only the newer part, so little is left to do at the end. These words show in the field as the owner speaks, are replaced by the final ones, and never use the cloud. The computer keeps the sound in memory only.

- **Host transcription routing** (Voice server): What the computer may send on follows its own setting: local, mixed or cloud.

   This is the same rule as for pendant recordings. Local: everything stays on the computer. Mixed: Parakeet writes English, French, German, Spanish, Italian and Portuguese, and only turns of at least one second in another recognised language go to the cloud. Cloud: the whole recording goes.

   With the cloud setting, the whole recording goes there after the stop, and Parakeet writes nothing. With the mixed setting, only a dictation with another language in it reaches the cloud.

   If a cloud part comes back without words, the whole answer counts as failed. Life does not insert a text with a missing piece. See [Recording transcription](transcription.md).

- **Custom vocabulary** (Stored on your computer): The owner's word list and the names of known people help the cloud model spell them.

   The voice server holds a list of terms from the owner and the names and other names of people. Up to 100 of them, the owner's list first, go with each recording sent to the cloud model. This means those names leave the computer together with the sound.

   Neither Apple's recognition nor Parakeet receives this list. An unusual name is therefore more likely to be misspelled there, and no later step corrects it.

- **Cloud transcription** (Outside service): OpenRouter passes the sound to Microsoft's MAI Transcribe 2.5, with a demand to store nothing.

   The iPhone never contacts the cloud itself: the paired computer sends the recording. Each request allows only Microsoft Azure, asks for zero data retention and forbids data collection. It is paid by use.

   Only a doubtful dictation arrives here, and only if the computer's Speech to text setting allows the cloud. In the mixed setting, only the parts in another language arrive.

- **Failure and retry** (Phone): If neither the phone nor the computer gives words, the field keeps the recording and offers Try again or Discard.

   The phone waits at most 120 seconds. Then it shows the problem, keeps the sound, and tries the same recording again when the owner taps Try again.

   The saved sound also survives a restart of the app or re-pairing. It is offered again only in the same field or chat, and is never sent by itself.

Privacy and security: [Hey Life and dictation](../../ask-life/hey-life-and-dictation.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
