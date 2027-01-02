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
  - apps/voice-server/src/store/audio-store.ts
  - apps/voice-server/src/store/backups.ts
  - apps/voice-server/src/store/grouping.ts
  - apps/voice-server/src/store/jobs.ts
  - apps/voice-server/src/store/quiet-ranges.ts
  - apps/voice-server/src/store/tiering.ts
  - apps/voice-server/src/store/vocabulary.ts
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

Recording transcription drains compressed audio from the owner's pendant to the phone, isolates speech segments, transcribes them locally or through a cloud provider, and stores timed conversations with speaker labels and playable audio.

Three constraints shape the pipeline:

- **Safe pendant draining**: A pendant erases audio as soon as the phone confirms receipt, so the phone confirms only pages safely written to disk.
- **Speech filtering before transcription**: Most recorded hours contain no speech, so speech detectors strip silence before blocks are transcribed.
- **Explicit local-vs-cloud routing**: Local models cover six languages (English, French, German, Spanish, Italian, and Portuguese), so the owner chooses between three modes: all local (default), cloud for other languages, or cloud for everything.

Local transcription is the default and requires a Mac with Apple silicon, macOS 14, and 16 GB of memory, or a Windows PC with a local speech model installed. A local model failure never falls back to the cloud. No downstream step rewrites transcripts: misheard words stay as transcribed, and fact extraction is told to expect transcription errors.

## Transcriber modes

| Mode | Diarization | Speech-to-text | What leaves the computer |
| --- | --- | --- | --- |
| **On the computer** (default) | Local (Nemotron 3) | Local (Parakeet Ultra / Parakeet v3 on Windows) | Nothing |
| **Cloud for other languages** | Local (Nemotron 3) | Local for the 6 local languages; MAI Transcribe 2.5 via OpenRouter for other identified languages (turns >= 1s, zero margin) | Selected non-local turns + up to 100 vocabulary words |
| **Cloud for everything** | Cloud (MAI Transcribe 2.5) | Cloud (MAI Transcribe 2.5 via OpenRouter) | Full speech blocks + up to 100 vocabulary words |

## Steps

1. **Pendant recording** (Pendant): Records compressed audio (Opus, 16 kHz, mono) into monotonically numbered pages on the pendant even when the phone is out of reach.

   Both the Limitless Pendant and Omi number pages strictly upward so the phone can detect gaps. A Limitless Pendant stops recording during silence automatically; when its memory fills, it pauses until the phone drains it.

2. **Copy before erase** (Phone): Drains pages over Bluetooth, writes each to disk, and confirms only an unbroken sequence so the pendant erases nothing prematurely.

   Because the pendant deletes every page up to the confirmed number, the phone confirms only contiguous runs of pages that are stored on disk, recorded as missing, or set aside as raw unreadable bytes. If a duplicate page arrives, the first copy is kept and draining continues; confirmation stops only if a stored copy is damaged. Unreadable pages do not block subsequent pages, and if the app stops mid-drain, unconfirmed pages remain on the pendant.

   > **Warning:** Omi firmware versions 3.0.21 to 3.0.23 erase audio immediately upon Bluetooth delivery before the phone writes it to disk. On those versions, an app crash during a transfer can lose audio. See [Pendant connection](pendant-link.md).

3. **Speech selection** (Phone): Labels each second as speech or non-speech and keeps speech with 1 second of margin on both sides.

   On iPhone, two detectors run together—Silero (a small speech model) and Apple's sound classifier—marking a second as speech if either triggers, since each catches speech the other misses. Loudness is not used because tests showed it dropped real phone calls. Pauses under 3 seconds stay intact, unanalyzed seconds default to speech, and out-loud playback is excluded from speech uploads while remaining in the raw recording. On Android, the voice server performs speech selection instead.

4. **Speech upload** (Phone): Uploads chunks of up to about 90 seconds of speech to the voice server, cutting at a pause when possible.

   Chunks close at the last pause, or after 60 seconds at a non-speech second, or at 90 seconds at the next page boundary. Each upload names its source pages so the server rejects duplicates after reconnects. While offline, speech queues on the phone. Untouched raw recordings upload separately over Wi-Fi or while charging so they never delay new speech.

5. **Speech block assembly** (Voice server): Joins uploaded chunks into a transcription block, closing at 2 minutes of speech, at a 5-second pause once the block holds at least 1 minute, or 30 seconds after the last speech (Hey Life requests close sooner).

   The voice server saves the assembled block audio before starting transcription so retries never need the phone. Quiet ranges are re-checked here and before every send in case one arrived late.

6. **Transcriber mode** (Owner): Routes each block according to the owner's chosen mode—on the computer (default), cloud for other languages, or cloud for everything.

   Both cloud modes require three things to agree: the owner's setting, a host permission for that exact mode, and an OpenRouter API key. If any one is missing, the voice server falls back to local transcription; an existing key alone grants no cloud permission. The mode is re-read before each send so changes apply to queued blocks. Turning transcription off pauses processing without losing queued blocks.

7. **Local speech models** (Voice server): Runs three local models to separate speakers, identify turn languages, and transcribe timed words.

   Nemotron 3 splits the block into speaker turns; VoxLingua107 identifies the language of every turn lasting at least 1 second; Parakeet Ultra transcribes the block with timestamps (running on the GPU on macOS and CPU on Windows, where Parakeet v3 can be used instead). In the default local mode, Parakeet also transcribes languages outside the six local languages, though accuracy can be lower.

   Blocks process one at a time and yield to dictation and Hey Life. Models idle for 5 minutes unload from memory. A failed block retries 3 times before being marked failed, keeping its audio intact.

8. **Timed transcript merge** (Voice server): Merges local and cloud words back into order, preserves local speaker labels, and maps block offsets to wall-clock time.

   Cloud words arrive with timestamps relative to their cut-out segments and replace only the local words for those turns. Because silence was stripped, each block maintains a map from block-relative seconds to wall-clock time. The transcript and its turns are saved together in a single database transaction.

9. **Conversation grouping** (Voice server): Groups turns across blocks into conversations, ending a conversation after 5 minutes without speech or a recording pause.

   A conversation is marked closed once pendant audio is known to be complete for 5 minutes after it; until then it can still grow. Late-arriving audio or an owner correction can reopen it while preserving its identifier so existing citations stay valid.

10. **Memory unit sync** (Computer): The host long-polls the voice server for changes (waiting up to 1 minute), records who spoke when, and fetches transcript words only when needed.

    After an outage, the host resumes from its last cursor. Its local copy stores conversations, speakers, and timestamps without duplicating transcript text, creating one memory unit per conversation and day. When a turn or speaker name changes, the unit is marked changed for reprocessing. See [Fact extraction](facts.md).

## Other paths

- **Transcription fast track** (Voice server): During a Hey Life request, the phone streams live audio chunks to the local word model alone (skipping speaker and language detection) so provisional words appear while the owner speaks. These words are a preview only; the stored transcript comes later from the full pipeline, which prioritizes that recording segment. Phone wake-word detection is off by default. See [Hey Life](hey-life.md).
- **Cloud transcription** (Outside service): Uses Microsoft's MAI Transcribe 2.5 via OpenRouter, requesting zero data retention and forbidding data collection. Up to 100 spelling-hint words (the owner's vocabulary followed by known people's names) accompany the audio; local models do not use this list. Because calls are billed by use, a send that may have been billed is never retried (in mixed mode, unanswered turns stay blank).
- **Speaker identification** (Voice server): Replaces anonymous labels such as "speaker 0" and "speaker 1" with confirmed people. Runs locally on the computer by default and never uses the cloud, even when the transcript came from cloud transcription. See [Speaker identification](speakers.md).
- **Storage and recompression** (Stored locally): Stores new blocks at roughly 24 kbit/s and recompresses up to 200 blocks nightly after 04:00—to 16 kbit/s at 30 days and 12 kbit/s at 90 days—replacing a file only if duration matches and size shrinks (requires `ffmpeg`; otherwise files stay as recorded). Raw recordings older than 30 days are removed from the computer only after a separate backup copy succeeds; without a backup folder, all raw recordings stay. See [Encrypted backups and restore](backups.md).

## Next steps

- [Transcription and speakers (Privacy and security)](../../voice-and-recordings/transcription-and-speakers.md#privacy-and-security): what audio and text are stored locally or sent to cloud providers
- [How it works](../how-it-works.md): full index of Life's architecture and data flows
