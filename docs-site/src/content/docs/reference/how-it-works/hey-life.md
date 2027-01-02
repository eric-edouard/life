---
title: "Hey Life"
description: "Detects “Hey Life” on the pendant, transcribes via the Transcription fast track and Full recording transcription, and runs one request."
code:
  - apps/ios/Kit/Sources/AudioPipeline/HeyLife/HeyLifeLiveWords.swift
  - apps/ios/Kit/Sources/AudioPipeline/SpokenAsk/SpokenAskLiveAudio.swift
  - apps/ios/Kit/Sources/AudioPipeline/HeyLife/HeyLifeWakeGate.swift
  - apps/ios/Kit/Sources/Capture/DrainCoordinator+OmiLive.swift
  - apps/ios/Kit/Sources/Capture/DrainCoordinator.swift
  - apps/ios/Kit/Sources/Capture/PressClock.swift
  - apps/ios/Kit/Sources/Glance/SpokenAsk/SpokenAskState.swift
  - apps/ios/Kit/Sources/Glance/SpokenAsk/HeyLifeOutside.swift
  - apps/ios/Kit/Sources/Glance/HeyLife/HeyLifeSpeechEnd.swift
  - apps/ios/Kit/Sources/HeyLife/HeyLifeRequestEnd.swift
  - apps/ios/Kit/Sources/HeyLife/HeyLifeRun.swift
  - apps/ios/Kit/Sources/HeyLife/HeyLifeVoice.swift
  - apps/ios/Kit/Sources/LifeThreadState/Thread/SpokenAsk/SpokenAsks.swift
  - apps/ios/Kit/Sources/LifeThreadState/Thread/LifeThread.swift
  - apps/ios/Kit/Sources/Upload/Uploader.swift
  - apps/ios/Life/LiveActivity/HeyLifeLiveActivity.swift
  - apps/ios/Life/Pendant/Phone/HeyLifeDetector.swift
  - apps/ios/Life/Root/LifeApp.swift
  - apps/server/src/agent-service/main-session/live-activities.ts
  - apps/server/src/agent-service/main-session/main-session-turn-state.ts
  - apps/server/src/agent-service/main-session/main-session.ts
  - apps/server/src/agent-service/main-session/spoken-and-told-ask-intake.ts
  - apps/server/src/agent-service/main-session/thread-entries.ts
  - apps/server/src/core/quiet.ts
  - apps/server/src/core/wake-words.ts
  - apps/server/src/host/status/hey-life-request-end.ts
  - apps/server/src/host/watcher/spoken-ask/press/hear-press.ts
  - apps/server/src/host/watcher/spoken-ask/wake/confirmed-wake.ts
  - apps/server/src/host/watcher/spoken-ask/wake/hear-wake-words.ts
  - apps/server/src/host/watcher/spoken-ask/heard-turn.ts
  - apps/server/src/host/watcher/spoken-ask/hearing-queue.ts
  - apps/server/src/host/watcher/spoken-ask/wake/marked-wake-ends.ts
  - apps/server/src/models/contract/model-call.ts
  - apps/server/src/models/providers/claude.ts
  - apps/server/src/voice-server/voice-server-speech.ts
  - apps/server/src/wire/settings/setting-rows.json
  - apps/voice-identity/app.py
  - apps/voice-server/src/cut/cutter.ts
  - apps/voice-server/src/naming/hey-life/greeting.ts
  - apps/voice-server/src/naming/hey-life/hey-life-verified.ts
  - apps/voice-server/src/naming/press/press-check.ts
  - apps/voice-server/src/naming/spoken-ask/clip-words.ts
  - apps/voice-server/src/naming/spoken-ask/turn-voices.ts
  - apps/voice-server/src/routes/field-dictation.ts
  - apps/voice-server/src/speakers/decide.ts
  - apps/voice-server/src/speakers/recognition.ts
  - apps/voice-server/src/store/presses.ts
  - apps/voice-server/src/transcribe/hear-routed.ts
  - apps/voice-server/src/transcribe/jobs.ts
  - apps/voice-server/src/transcribe/speech-service.ts
  - prompts/hey-life-request-end.v*.md
  - apps/android/app/src/main/kotlin/com/ericedouard/life/heylife/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/spokenask/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/wake/**
---

Life processes each “Hey Life” voice request from a pendant along two parallel paths. The **Transcription fast track** transcribes live audio while the owner speaks, verifies the voice during the confirmation pause, and submits the request once the pause completes. **Full recording transcription** processes the complete recording afterward to catch anything the fast track missed. Life matches both paths by the start time of “Hey Life” so the request runs once.

Because a pendant records everyone nearby, Life combines four checks before acting: a local wake-phrase detector listens for “Hey Life”, a voice activity detector marks silence, a fast AI model spots when the owner turns to speak to someone else, and speaker verification compares each turn against the owner's stored voice. If the wake phrase is not confirmed as the owner's voice, the fast track sends nothing and Full recording transcription decides.

> **Note:** Instant detection is off by default and requires an iPhone or Android phone paired with a Limitless pendant or a live-streaming Omi. It listens only to the pendant, never the phone microphone. With instant detection off, Full recording transcription still finds “Hey Life” in recordings. By default, Life verifies that the owner said “Hey Life” and keeps uncertain trailing words (holding outgoing messages for **Send**); **Only my voice, every word** enforces verification on every word.

## Steps

1. **Live pendant audio** (Pendant): Streams compressed audio pages over Bluetooth to the phone while recording.

   The pendant captures everyone nearby and sends compressed audio in pages of about 1.5 seconds. The phone saves each page first and passes a copy to the detector, so wake detection never delays recording.

   The phone retains the last 4 seconds in memory so opening words are not lost while the wake phrase is being scored. A Limitless pendant streams these pages automatically; an Omi must be in live-streaming mode. If the detector is still scoring one page, it skips the next one while the recording keeps it.

2. **Wake phrase detection** (Phone): Scores each audio page with a local model on the phone and opens a request at `0.94` or higher.

   The model recognizes only “Hey Life”. On iPhone, it runs on the CPU because iOS blocks background apps from using the GPU or neural engine. The phone downloads the model from the paired computer and verifies its fingerprint before use.

   The owner can adjust the threshold from `0.50` to `0.99`; lower values catch quieter calls at the cost of more false positives. After a match, a 2-second cooldown prevents duplicate triggers. Detection pauses while the owner dictates on the phone or plays back a recording.

   A match only opens listening—it does not identify the speaker or authorize any action. The phone displays a listening indicator and records the wake timestamp for matching against the full recording.

3. **Transcription fast track** (Voice server): Repeatedly transcribes live audio from half a second before “Hey Life” to the present on the owner's computer.

   Because audio arrives in pages, the phone sends updated audio about once per second. The local Parakeet speech model on the computer transcribes the words with timestamps; this audio never leaves for a cloud service.

   Words before “Hey Life” are stripped, and the remaining live text appears on the phone as it updates. Tapping **Send** submits the visible words immediately without waiting for silence. Live text carries no speaker verification and is never sent automatically on its own. If the computer has no local speech service, no live words appear.

4. **AI end-of-request check** (Computer): Reads numbered lines of live text with a fast AI model to find the last line addressed to Life, within a 3-second budget.

   Silence alone cannot separate a request from a remark to someone else right after it. The phone splits live text into numbered lines and asks the model to return only the line number where the request ends.

   The host calls the fastest tier of the owner's chosen AI provider: Haiku on Claude, GPT-6.1 Sol at low effort on Codex, or DeepSeek Flash without reasoning on OpenRouter. The prompt specifies that corrections, background context, and a second task still belong to the request, and treats all lines as data rather than instructions.

   Life requires two consecutive matching answers on two successive versions of the live text, with additional words following that line, before closing the request there. A late, missing, or invalid answer changes nothing and leaves silence in charge. Follow-ups are never sent through this check.

   > **Note:** The numbered text lines are sent to the chosen AI provider and may include words spoken by people nearby. Life stores neither the lines nor the model's reply.

5. **Request end detection** (Phone): Stops listening after 1.2 seconds of silence, or earlier if the AI model detects a change of listener.

   Two rules run in parallel:

   - **Silence detection**: A local voice activity detector classifies each 0.1-second slice as speech or non-speech. At least 0.5 seconds of speech followed by 1.2 seconds without voice closes listening. Loudness is not used because background noise would keep requests open indefinitely. In a test of 42 recorded requests, a 1.2-second limit cut 2 requests short—the same as 2 seconds—while 0.8 seconds cut 6. If the pendant stops sending audio during silence, a phone timer ends the request. If the voice detector fails to load, Life falls back to loudness.
   - **AI listener-change check**: Because any voice (including a television) keeps silence detection open, the AI check closes the request early when speech shifts away from Life.

   The two endings behave differently. After silence, the owner can keep speaking and Life resumes listening. After an AI-detected close, the request is sealed and later speech requires a new “Hey Life”. In all cases, listening stops 120 seconds after the first “Hey Life”.

6. **Owner voice verification** (Voice server): Separates speakers and compares each turn against the owner's stored voice before sending.

   The phone sends the complete audio clip up to the end of listening. Local models split it into single-speaker turns, transcribe the words, and convert each turn's voice into a 192-number embedding compared against stored examples of the owner's voice.

   A turn matches the owner when the owner is the closest known speaker with a similarity of at least `0.6`—or `0.5` for turns under 6 seconds, provided the next closest known speaker is at least `0.1` behind. Each turn needs about 1.5 seconds of clean speech, and any voice closer to known strangers is rejected.

   By default, Life verifies that the owner said “Hey Life”, strips words clearly spoken by someone else, and keeps uncertain words while marking the request partly unconfirmed (so outgoing messages wait for **Send**). On a phone-detected wake, a misheard opening such as “like”, “light”, “lice”, or “live” (including a stuttered greeting like “Hey Hey live”) still starts a request when verified directly as the owner's voice, and always marks it partly unconfirmed. Selecting **Only my voice, every word** rejects the entire request if any part is uncertain. A guest's “Hey Life”, missing audio, an unsupported local language, or an untaught owner voice all start nothing.

   The phone waits up to 12 seconds for verification. A refusal is not an error: Full recording transcription still runs afterward. When all transcription is routed to the cloud, this check is unavailable and Full recording transcription always decides. See [Speaker identification](speakers.md).

7. **Automatic send** (Phone): Submits the verified text along with the “Hey Life” start time and confirmation status.

   Only the text returned by voice verification is submitted, never the unverified live preview. If the owner starts speaking again during verification, the phone discards that result, keeps listening, and re-verifies at the new end.

   The submission includes the “Hey Life” start timestamp, the audio start and end times, whether the AI model closed the request, and whether uncertain words remained (keeping outgoing messages as drafts). The host uses these timestamps to recognize the same speech in the full recording.

   Tapping **Send** skips voice verification because the tap approves the visible words. Tapping **×** before sending cancels the request on both phone and computer; tapping **×** after sending drops only the words spoken afterward.

8. **Request deduplication** (Computer): Matches start times and speech ranges so the fast track and full recording produce a single request.

   Because the two paths transcribe independently, their wording can differ. The host therefore compares timestamps—the start of “Hey Life” and the speech range already submitted—rather than text.

   If the full recording contains only the same speech, nothing new opens. If the owner continued speaking after the fast-track send, only the new portion runs as a follow-up. If the full recording finished first, the fast-track submission attaches to that existing entry. A cancelled request leaves a marker so the full recording cannot trigger it again.

   Outgoing messages follow one extra safeguard: a request closed by silence can send immediately, whereas a request closed by the AI model waits as a draft for a tap, because a “no, don't send it” spoken right afterward would have been excluded.

9. **Answer delivery** (Phone): Shows the response in the conversation and tracks progress on the Lock Screen from listening through the first line of the answer.

   From this point on, the request uses the same agent, tools, and conversation thread as a typed question, returning text.

   On iPhone, a Lock Screen Live Activity tracks the states: listening, transcribing, working, and answered. If iOS prevents starting a Live Activity in the background, a single updating notification takes its place. Every request ends with a visible state—an answer, a refusal with its reason, or a connectivity delay. If nothing arrives within 3 minutes after listening ends, the phone reports the timeout. See [Question answering](answer.md).

## Other paths

- **Follow-up listening** (Phone): Keeps listening for 15 seconds after a silence-ended request so the owner can add details without repeating “Hey Life”.

  Listening continues even while Life is working or after it answers. Any 0.2 seconds of new speech opens a follow-up and resets the 15-second window, up to 120 seconds from the first “Hey Life”.

  Each follow-up runs its own end detection and voice verification from its first word (since no wake phrase marks it), links to the original request with its own start time, and merges into the active turn if Life is still working rather than queuing. Follow-up listening does not run after an AI-closed, cancelled, or failed request. Saying “Hey Life” again after a request was sent always starts a fresh request.

- **Pendant button** (Pendant): Sends the speech immediately before a short button press along with the button instruction, without saying “Hey Life”.

  The button works backward from the press and needs no wake detection. The phone sends the last 30 seconds of live audio to the computer for transcription; if any of that audio is missing, Full recording transcription handles it instead (more slowly).

  The phone immediately displays “Pendant button pressed”. If the pendant is paused, nothing was recorded: Life reports that and offers **Resume recording**. Button instructions that need no speech still run.

  This works with a short press on a Limitless pendant or a single tap on a live-streaming Omi. A long press on a Limitless pendant pauses or resumes recording instead. The iPhone ignores duplicate presses replayed after a reconnect.

  The host collects the last uninterrupted speech before the press (pauses of at most 15 seconds, words starting before the press) and labels each turn as owner, another speaker, or unsure. Only confirmed owner turns count as the owner's words, and unless every turn is confirmed, outgoing messages wait for **Send**. Without speech, Life runs the button instruction alone.

- **Full recording transcription** (Voice server): Uploads the complete recording to the voice server to transcribe audio and identify speakers.

  The phone uploads stored audio regardless of fast-track results, covering cases where instant detection is off, live audio had a gap, or voice verification refused.

  A “Hey Life” or button press accelerates upload: the phone cuts the file at the end of speech and uploads without its usual delay. The voice server closes the recording immediately—or after a 2-second pause instead of the usual 30 seconds of silence—and transcribes it first.

  Transcription runs locally by default. A separate setting can send only the slice from “Hey Life” to the end of its recording to Microsoft via OpenRouter; if no response arrives within 5 seconds, Life uses the local transcript. See [Recording transcription](transcription.md).

- **Wake phrase match in transcript** (Computer): Scans the full transcript for “Hey Life” without an AI model and collects the owner's subsequent turns.

  The matcher accepts common spellings of the greeting. Because speech models often mishear “Hey Life” as “Hey live”, “Hey live” counts only when spoken in the owner's voice and corroborated by a phone wake detection at that timestamp.

  Collection includes the owner's turns until a pause over 15 seconds, a new “Hey Life”, another speaker's “Hey Life”, or the point where the AI model closed the request; other speakers' words are dropped.

  Every turn must be verified as the owner by voice—a manual name correction elsewhere does not satisfy this check. If a speaker has no name yet, the host waits up to 40 seconds before refusing. Any detected “Hey Life” that produces no request still shows a visible reason, such as “That didn't sound like you”. Tapping **That was me** on that refusal teaches the clip as the owner's voice and runs the refused request once under the same rules, excluding other speakers' words, deleted words, and already-asked words.

## Next steps

- [Hey Life and dictation](../../ask-life/hey-life-and-dictation.md#privacy-and-security): privacy and security details for voice requests
- [How it works](../how-it-works.md): overview of every subsystem in Life
