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
  - apps/voice-server/src/store/audio/presses.ts
  - apps/voice-server/src/transcribe/hear-routed.ts
  - apps/voice-server/src/transcribe/jobs.ts
  - apps/voice-server/src/transcribe/speech-service.ts
  - prompts/hey-life-request-end.v*.md
  - apps/android/app/src/main/kotlin/com/ericedouard/life/heylife/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/spokenask/**
  - apps/android/app/src/main/kotlin/com/ericedouard/life/wake/**
---

Detects “Hey Life” on the pendant, transcribes via the Transcription fast track and Full recording transcription, and runs one request.

Life processes each “Hey Life” voice request from the pendant on two paths. The Transcription fast track transcribes live audio while the owner speaks, verifies the voice during the confirmation pause, and sends the request when the pause completes. Full recording transcription processes the complete recording later and covers anything the fast track missed. Life matches both by the start time of “Hey Life” so a request runs once.

Because the pendant microphone records everyone nearby, Life combines four checks: a wake-phrase detector finds “Hey Life”, a voice activity detector finds silence, a fast AI model detects when speech switches to another listener, and speaker verification compares the voice against the owner's stored voice.

If the wake phrase is not confirmed as the owner's voice, the Transcription fast track sends nothing and Full recording transcription decides.

Instant detection is off by default and requires an iPhone or Android phone with a Limitless pendant or a live-streaming Omi. It listens to the pendant, not the phone microphone. Without it, Full recording transcription still finds “Hey Life” in recordings. By default Life verifies the owner said “Hey Life” and keeps uncertain trailing words (holding outgoing messages for Send); “Only my voice, every word” enforces verification on every word.

## Steps

1. **Live pendant audio** (Pendant): Streams compressed audio pages from the pendant to the phone over Bluetooth while recording.

   The pendant hears everybody near it. It sends its compressed sound in pages of about a second and a half. The phone stores each page first and then passes a copy to the detector, so detection never delays the recording.

   The phone also keeps the last 4 seconds in memory. Without them the first words would be lost, because the phrase is detected only after it was said.

   A Limitless pendant sends these pages. An Omi must be in its live streaming mode. If detection is still busy with one page, it skips the next one; the recording still has it.

2. **Wake phrase detection** (Phone): Scores each audio page with a local model on the phone and opens a request at 0.94 or higher.

   The model knows only this phrase. On iPhone it runs on the main processor, because iOS does not let an app in the background use the graphics or neural processor. The phone downloads the model from the paired computer and checks its fingerprint before use.

   The threshold is a setting from 0.50 to 0.99. A lower value hears quieter calls and makes more mistakes. After one detection, the next 2 seconds cannot start another one. Detection is ignored while the owner dictates on the phone or the phone plays a recording.

   Detection only opens a request. It does not say whose voice it was, and it gives no permission to act. The phone shows that it listens, and the time of the phrase is kept for the recording.

3. **Transcription fast track** (Voice server): Transcribes live audio since “Hey Life” repeatedly on the computer while the owner speaks.

   The phone sends the sound from half a second before “Hey Life” up to now. New sound arrives in pages, so this happens about once a second. The Parakeet speech model on the computer writes the words, with the time of each one. This sound never goes to a cloud service.

   Text before “Hey Life” is removed. The words are shown on the phone and may still change. A Send button lets the owner send the visible words at once, without waiting for the end.

   These words prove nothing about the speaker, so they are never sent by themselves. If the computer has no local speech service, no live words appear.

4. **AI end-of-request check** (Computer): Reads numbered lines of live text with a fast AI model to identify the last line addressed to Life, within 3 seconds.

   Silence is not enough: after a request, the owner may turn to another person without a pause. The phone cuts the live words into numbered lines and asks one question: which is the last line that still belongs to the request? The model may only answer with a line number.

   The computer uses the fastest model level of the AI provider the owner chose: Haiku with Claude, GPT-6.1 Sol at low effort with Codex, DeepSeek Flash without reasoning through OpenRouter. The instructions say that corrections, background and a second task are still the request, and that the lines are data, not commands.

   One answer is not trusted. Two answers in a row, on two versions of the live words, must name the same line, and other words must follow it. Then the request closes there. A late, missing or invalid answer changes nothing: silence still decides. Follow-ups are never read this way.

   The text of the lines goes to that AI provider and can contain words of people nearby. Life stores neither the lines nor the reply.

5. **Request end detection** (Phone): Closes listening after 1.2 seconds without speech, or earlier when the AI model detects a change of listener.

   Two rules run side by side. The first is silence: a small voice detector on the phone says for each tenth of a second whether it holds a voice. At least half a second of voice followed by 1.2 seconds without one ends the request. Loudness is not used, because a noisy room would keep the request open for ever. In a test on 42 recorded requests, a limit of 1.2 seconds cut 2 of them short, the same as 2 seconds; 0.8 seconds cut 6.

   The pendant may stop sending sound during silence. A timer on the phone then ends the request. Any voice keeps it open, also a television. That is why the second rule, the AI model, exists.

   The two ends mean different things. After silence, the owner may go on and Life listens again. After the AI model's decision the request is closed: nothing said later joins it without a new “Hey Life”. Listening stops in any case 120 seconds after the first “Hey Life”. If the voice detector cannot load, loudness is used instead.

6. **Owner voice verification** (Voice server): Separates speakers and compares each segment against the owner's stored voice before sending.

   The phone sends the sound up to the end once more. Local models split it into turns, one speaker each, and write the words. Another model turns the voice of each turn into 192 numbers, which are compared with the stored examples of the owner's voice.

   A turn is the owner's when the owner is the nearest known person with a likeness of 0.6 or more. For turns under 6 seconds 0.5 is enough, if the next known person is at least 0.1 behind. A turn needs about 1.5 seconds of clean speech. A voice that is more like known strangers is refused.

   By default, Life checks that the owner said “Hey Life” and cuts out words clearly spoken by somebody else, while uncertain words can remain and mark the request partly unconfirmed (an outgoing message then waits for Send). On a phone-detected wake, a missed opening name heard as “like”, “light”, “lice” or “live” (including one stuttered greeting such as “Hey Hey live”) can still start a request when directly verified as the owner's voice, and always marks the request partly unconfirmed so outgoing messages wait for Send. Choosing “Only my voice, every word” refuses the whole request on any uncertain part. A “Hey Life” by a guest starts nothing. So do missing sound, a language the local model does not know, or no taught voice.

   The phone waits at most 12 seconds for the answer. A refusal is not an error: Full recording transcription still follows. When all transcription is set to the cloud, this check is not available and Full recording transcription always decides. See [Speaker identification](speakers.md).

7. **Automatic send** (Phone): Sends verified text with the “Hey Life” start time, marking whether any part remained unconfirmed.

   Only the words returned by the voice check are sent, not the live words on the screen. If the owner started to speak again during the check, the phone drops the result, listens on and checks the longer request at its new end.

   The message carries the start of “Hey Life”, the start and end of the sound, whether the AI model closed the request, and whether uncertain words remained (which keeps any outgoing message as a draft). These times are how the computer later recognises the same words in the recording.

   A tap on Send skips the voice check: the tap itself is the approval of the visible words. The × before that cancels the whole request, on the computer too. Once a request was sent, × only drops the words said after it.

8. **Request deduplication** (Computer): Matches start times and speech ranges so the Transcription fast track and Full recording transcription create one entry.

   Both the Transcription fast track and Full recording transcription can produce a request. Their texts may differ, because the words were written twice. So the computer compares times, not text: the start of “Hey Life” and the stretch of speech already sent.

   If the recording holds only the same words, it opens nothing. If the owner said more after the send, only that later part is asked, as a follow-up. If the recording was first, the fast track request joins the existing entry. A cancelled request leaves a mark, so its recording cannot start it again.

   A request to send a message to somebody has one more rule. If it ended by silence, the message can be sent at once. If the AI model closed it, the message waits as a draft for a tap, because a “no, don't send it” said just afterwards would not have been heard.

9. **Answer delivery** (Phone): Displays the answer in the conversation and updates the Lock Screen from listening to the first line.

   The request is an ordinary one from here: the same agent, tools and conversation as a typed question. The answer comes back as text.

   On iPhone a Live Activity on the Lock Screen follows the request: listening, writing the words, working, answered. If iOS does not let the app start one in the background, one notification takes its place and changes with the state.

   A request always ends with something visible: an answer, a refusal with its reason, or a delay such as no connection. If nothing arrives for 3 minutes after listening ended, the phone says so. See [Question answering](answer.md).

## Other paths

- **Follow-up listening** (Phone): Keeps listening for 15 seconds after speech ends so the owner can add to the request without repeating “Hey Life”.

   When a request ended by silence, the phone keeps listening, also while Life already works or has answered. Two tenths of a second of new voice open a follow-up. Each new speech moves the 15 seconds forward, up to 120 seconds after the first “Hey Life”.

   A follow-up has its own end and its own voice check, this time from its very first word, because no “Hey Life” marks its start. It refers to the first request and carries its own start time. If Life is still working, the new words go into the running work instead of a queue.

   There is no follow-up after a request closed by the AI model, after a cancelled one, or after one that ended in an error. A new “Hey Life” always starts a new request once the earlier one was sent.

- **Pendant button** (Pendant): Hands Life the preceding speech and the button instruction on a short button press, without “Hey Life”.

   The press works backwards: it comes after the request, not before it. It needs no detection on the phone. The phone first sends the last 30 seconds of live sound to the computer for transcription. If some of that sound is missing, Full recording transcription answers instead, which is slower.

   The phone shows “Pendant button pressed” at once. If the pendant is paused, nothing was recorded: Life says so and offers **Resume recording**. A button instruction that needs no speech still runs.

   It works with a short press on a Limitless pendant and with one tap on an Omi that streams live. A long press on a Limitless pendant is different: it pauses or resumes recording. The iPhone ignores presses that the pendant repeats after a reconnection.

   The computer takes the last uninterrupted speech before the press, with pauses of at most 15 seconds, and only words that began before it. Each turn is marked as the owner, someone else or unsure. Only confirmed owner turns count as the owner’s words. Unless all turns are, an outgoing message waits for Send. With no speech, Life follows the button instruction alone.

- **Full recording transcription** (Voice server): Uploads the complete recording to the voice server, which transcribes the audio and identifies speakers.

   The phone uploads the stored sound in any case. This path works when detection is off, the live sound had a gap, or the voice check refused.

   A “Hey Life” or a press speeds it up. The phone cuts the upload at the end of speech and sends without its usual pause. The voice server closes the recording there, or after a pause of 2 seconds, instead of waiting for 30 seconds of silence, and transcribes it first.

   By default the words are written on the computer. A separate setting can send only the part from “Hey Life” to the end of its recording to Microsoft through OpenRouter. If no answer comes within 5 seconds, the local words are used. See [Recording transcription](transcription.md).

- **Wake phrase match in transcript** (Computer): Searches the full transcript for “Hey Life” and collects the owner's following turns.

   No AI model is used here. The computer accepts common spellings of the greeting. “Hey live” is a likely mistake of the speech model: it counts only in the owner's voice, and only when the phone detected the phrase at that moment too.

   The request takes the owner's turns until a pause of more than 15 seconds, a new “Hey Life”, another person's “Hey Life”, or the point where the AI model closed the request. Other people's words are left out.

   Every turn must be recognised as the owner by voice. A name the owner corrected by hand elsewhere is not enough. If a voice has no name yet, the computer waits up to 40 seconds, and then refuses. A detected “Hey Life” that leads to nothing still ends with a visible reason, such as “That didn't sound like you”. Tapping **That was me** on that refusal teaches the clip as the owner's voice and runs the refused request once under the same hearing rules, keeping other speakers' words, deleted words and already-asked words out.

Privacy and security: [Hey Life and dictation](../../ask-life/hey-life-and-dictation.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
