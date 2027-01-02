---
title: "Recording transcription"
description: "Transfers pendant audio to the phone, selects speech, transcribes locally or via cloud, and stores timed conversations with speakers."
code:
  - apps/ios/Kit/Sources/AudioPipeline/ActivityAnalysis.swift
  - apps/ios/Kit/Sources/AudioPipeline/DerivedAudioWorker.swift
  - apps/ios/Kit/Sources/AudioPipeline/HeyLife/HeyLifeLiveWords.swift
  - apps/ios/Kit/Sources/AudioPipeline/SpokenAsk/SpokenAskLiveAudio.swift
  - apps/ios/Kit/Sources/AudioPipeline/SileroDetector.swift
  - apps/ios/Kit/Sources/Capture/DrainCoordinator+Drain.swift
  - apps/ios/Kit/Sources/PendantProtocol/Message.swift
  - apps/ios/Kit/Sources/PendantProtocol/Omi.swift
  - apps/ios/Kit/Sources/ServerAPI/ServerClient+Upload.swift
  - apps/ios/Kit/Sources/SourceStore/PageSink.swift
  - apps/ios/Kit/Sources/SourceStore/SourceStore.swift
  - apps/ios/Kit/Sources/Timeline/Activity.swift
  - apps/ios/Kit/Sources/Upload/SpeechFragment.swift
  - apps/ios/Kit/Sources/Upload/Uploader+Backup.swift
  - apps/ios/Kit/Sources/Upload/Uploader.swift
  - apps/server/src/core/local-speech-languages.ts
  - apps/server/src/core/quiet.ts
  - apps/server/src/host/platform/computer-facts.ts
  - apps/server/src/host/processes/voice.ts
  - apps/server/src/host/watcher/watch.ts
  - apps/server/src/memory/units/unit-words.ts
  - apps/server/src/memory/units/voice-units.ts
  - apps/server/src/voice-server/voice-server-feed.ts
  - apps/server/src/voice-server/voice-store.ts
  - apps/voice-identity/app.py
  - apps/voice-server/src/backup/tiering.ts
  - apps/voice-server/src/cut/audio.ts
  - apps/voice-server/src/cut/cutter.ts
  - apps/voice-server/src/cut/grouping.ts
  - apps/voice-server/src/naming/excerpts.ts
  - apps/voice-server/src/routes/field-dictation.ts
  - apps/voice-server/src/speakers/recognize.ts
  - apps/voice-server/src/store/audio/audio-store.ts
  - apps/voice-server/src/store/audio/quiet-ranges.ts
  - apps/voice-server/src/store/conversations/grouping.ts
  - apps/voice-server/src/store/housekeeping/backups.ts
  - apps/voice-server/src/store/housekeeping/tiering.ts
  - apps/voice-server/src/store/jobs/jobs.ts
  - apps/voice-server/src/store/people/vocabulary.ts
  - apps/voice-server/src/transcribe/config.ts
  - apps/voice-server/src/transcribe/field-dictation.ts
  - apps/voice-server/src/transcribe/hear-routed.ts
  - apps/voice-server/src/transcribe/job-results.ts
  - apps/voice-server/src/transcribe/job-sends.ts
  - apps/voice-server/src/transcribe/jobs.ts
  - apps/voice-server/src/transcribe/mai-slots.ts
  - apps/voice-server/src/transcribe/mai.ts
  - apps/voice-server/src/transcribe/route-turns.ts
  - apps/voice-server/src/transcribe/speech-service.ts
  - apps/voice-server/src/transcribe/transcript.ts
  - apps/voice-server/src/transcribe/turns.ts
---

Transfers pendant audio to the phone, selects speech, transcribes locally or via cloud, and stores timed conversations with speakers.

The owner wears a pendant and later finds each conversation as text, with who spoke and the sound to play again.

Three problems shape the design. The pendant erases what the phone confirms, so the phone confirms only what it has stored. Most recorded time is not speech, so the phone selects speech before anything is transcribed. No local model here covers every language, so the owner chooses between three modes: everything on the computer, only other languages in the cloud, or everything in the cloud.

The default is on the computer. That needs a Mac with Apple silicon, macOS 14 and 16 GB of memory, or a Windows PC with a local speech model installed. A failure of the local models never sends sound to the cloud.

No later step rewrites the words. A misheard word stays in the transcript, and the AI that extracts facts is told that transcripts contain such errors.

## Steps

1. **Pendant recording** (Pendant): Records sound into the pendant's own memory, in numbered pages, even when the phone is out of reach.

   A Limitless Pendant or an Omi stores compressed sound (Opus, 16 kHz, one channel). Each page has a number that only goes up, so the phone can see that one is missing.

   A Limitless Pendant stops storing during silence by itself. When its memory is full, it stops recording until the phone has caught up.

2. **Copy before erase** (Phone): Copies pages over Bluetooth, writes each to disk, and only then lets the pendant erase them.

   The pendant deletes every page up to the number the phone confirms. The phone therefore confirms only an unbroken run of pages: stored on disk, recorded as missing, or kept aside as raw bytes because they could not be read. If a different copy of a page arrives, the first one stays in use and copying goes on. Confirmation stops only if the stored copy is damaged.

   An unreadable page does not block the rest. If the app stops in the middle, the pendant still has what was not confirmed.

   Exception: Omi firmware 3.0.21 to 3.0.23 erases sound as soon as Bluetooth delivers it, before the phone has stored it. With those versions, a crash during a copy can lose sound. See [Pendant connection](pendant-link.md).

3. **Speech selection** (Phone): Labels each second as speech or not, and keeps speech with one second of margin on both sides.

   Two detectors run on the iPhone: Silero, a small speech model, and Apple's sound classifier. A second counts as speech if either says so, because each finds speech the other misses. Loudness is not used: it removed a real phone call in tests.

   Pauses under 3 seconds stay, so sentences are not cut apart. Sound no detector has reached counts as speech.

   The iPhone leaves out-loud playback out of its speech upload. The raw recording still contains it. For the Android app, the voice server does this selection itself.

4. **Speech upload** (Phone): Sends pieces of at most about 90 seconds of speech to the voice server, each ending at a pause if possible.

   A piece ends at the last pause. Without one, after 60 seconds it ends inside a second without speech, and at 90 seconds at the next page end.

   Each piece names the pages it came from. The server refuses a page it already has, so an upload repeated after a lost connection creates nothing twice. Offline, the speech waits on the phone.

   The untouched raw recording goes separately, on Wi-Fi or while charging, so it never delays new speech.

5. **Speech block assembly** (Voice server): Joins pieces into one block, closed at 2 minutes of speech, at a pause, or 30 seconds after the last speech.

   Models work better on a longer stretch than on a few seconds, but a long wait delays the words. A block closes at 2 minutes of speech, at a 5-second pause once it holds a minute, or 30 seconds after its last speech. A Hey Life request closes sooner.

   The block becomes one transcription job, and its sound is saved first. A retry therefore never needs the phone. Quiet ranges are checked again here and before every send, because one can arrive late.

6. **Transcriber mode** (You): The owner's setting decides: on the computer (default), cloud for other languages, or cloud for everything.

   The two cloud modes each need three things to agree: the owner's choice, a permission the host gives for exactly that choice, and an OpenRouter key. If one is missing, the mode is “on the computer”. An existing key alone permits nothing.

   The choice is read again just before each send, so a change applies to blocks already waiting. Transcription can also be switched off: blocks then wait and nothing is lost.

7. **Local speech models** (Voice server): Three models on the computer find who speaks when, the language of each turn, and the words with their times.

   Nemotron 3 divides the block into turns by speaker. VoxLingua107 names the language of each turn of at least one second. Parakeet Ultra writes the words of the whole block with their times. The speech model uses the graphics processor on a Mac and the main processor on a PC. A Windows PC can use Parakeet v3 instead.

   Six languages count as local: English, French, German, Spanish, Italian and Portuguese. In the default mode Parakeet also writes the turns in other languages, and those words can be wrong.

   Blocks are heard one at a time and give way to dictation and Hey Life. Models unused for 5 minutes leave memory. A failed block is tried three times, then marked failed; its sound stays.

8. **Timed transcript merge** (Voice server): Puts local and cloud words back in order, gives each a speaker, and converts them to clock time.

   Cloud words return with times inside the cut-out sound. They are moved back to their place in the block and replace the local words of those turns only. The speaker labels stay those of the local model.

   Because silence was removed, second 40 of a block is not 40 seconds after its start. Each block therefore keeps a map from its own seconds to the time of day.

   The transcript is saved once, in the same database transaction as its turns.

9. **Conversation grouping** (Voice server): Groups turns into conversations: 5 minutes without speech, or a pause of the recording, ends one.

   Blocks are a technical unit and can cut a talk in two. Conversations are made from the times of speech instead, across blocks.

   A conversation counts as closed once the pendant's sound is known to be complete for 5 minutes after it. Until then it can still grow. Late sound or a correction by the owner can reopen it, and it normally keeps its identity, so what cites it remains valid.

10. **Memory unit sync** (Computer): The host follows the voice server's changes, stores who spoke when, and fetches the words only to read them.

   The host asks for changes and waits up to a minute for an answer, so new turns arrive soon after transcription. After an outage it continues from its last position.

   Its local copy holds conversations, speakers and times, but no words. For each conversation and day it makes one unit, the item from which facts are extracted. The words are fetched from the voice server when a step needs them.

   If a turn or a name changes, the unit counts as changed and is read again. See [Fact extraction](facts.md).

## Other paths

- **Transcription fast track** (Voice server): During a Hey Life request, produces provisional words from live audio. They are not the stored transcript.

   When the phone detects “Hey Life”, it sends the live sound to the computer in small parts. The local word model alone answers, without speaker or language detection, so the words can appear while the owner still speaks.

   These words are only a preview. The stored transcript comes later from the same audio through full recording transcription, where that part of the recording goes first. Detection on the phone is off by default. See [Hey Life](hey-life.md).

- **Cloud transcription** (Outside service): Microsoft's MAI Transcribe 2.5, reached through OpenRouter, hears selected turns or the whole block.

   In the mixed mode, only turns of at least one second in an identified language outside the six leave the computer. They are cut out without margin, so neighbouring speech stays. In the full cloud mode the whole block goes, and MAI also separates the speakers.

   The request asks for zero data retention and forbids data collection. Up to 100 words go with the sound to help spelling: the owner's vocabulary, then names of known people. The local models do not use that list.

   It is billed by use. A send that may have been billed is never repeated: in the mixed mode, turns without an answer then stay without words.

- **Speaker identification** (Voice server): Compares each speaker's voice with people the owner has named. This always runs on the computer.

   The transcript only says “speaker 0” and “speaker 1”. Speaker identification replaces these with a person when the voice is close enough and clearly closer than anyone else.

   It is on by default and never uses the cloud, even when the words came from there. See [Speaker identification](speakers.md).

- **Storage and recompression** (Stored on your computer): Keeps every block's sound, and makes the files smaller after 30 and 90 days.

   New blocks are stored at about 24 kbit/s. Each night after 04:00, up to 200 blocks are encoded again: at 16 kbit/s once 30 days old, and at 12 kbit/s from 90 days. A new file replaces the old one only if its length matches and it is smaller. This needs ffmpeg on the computer; without it, files stay as they are.

   Raw recordings more than 30 days old are removed from the computer only after a separate backup copy of them succeeded. Without a backup folder they all stay. See [Encrypted backups and restore](backups.md).

Privacy and security: [Transcription and speakers](../../voice-and-recordings/transcription-and-speakers.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
