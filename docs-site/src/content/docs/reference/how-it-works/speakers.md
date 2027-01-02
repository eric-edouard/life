---
title: "Speaker identification"
description: "Separates voices in recordings, matches them against confirmed speaker profiles locally, and asks the owner to name unknown speakers."
code:
  - apps/ios/Life/HeyLife/HeyLifePage.swift
  - apps/ios/Life/Items/VoicesFullScreenContent.swift
  - apps/server/src/memory/intake/voice-naming-on-arrival.ts
  - apps/server/src/memory/needs-owner/voice-owner-requests.ts
  - apps/server/src/memory/people/voice-guesses.ts
  - apps/server/src/memory/people/voice-naming.ts
  - apps/server/src/memory/units/unit-writer.ts
  - apps/server/src/memory/units/voice-units.ts
  - apps/server/src/voice-server/teach-owner-voice.ts
  - apps/server/src/voice-server/voice-server-corrections.ts
  - apps/server/src/voice-server/voice-server-feed.ts
  - apps/voice-identity/app.py
  - apps/voice-server/src/naming/excerpt-queue.ts
  - apps/voice-server/src/naming/excerpts.ts
  - apps/voice-server/src/naming/naming-queue.ts
  - apps/voice-server/src/naming/naming-thresholds.ts
  - apps/voice-server/src/naming/owner-voice-clip.ts
  - apps/voice-server/src/naming/owner-voice-recovery.ts
  - apps/voice-server/src/routes/speakers.ts
  - apps/voice-server/src/speakers/decide.ts
  - apps/voice-server/src/speakers/owner-actions.ts
  - apps/voice-server/src/speakers/owner-voice.ts
  - apps/voice-server/src/speakers/profiles.ts
  - apps/voice-server/src/speakers/recognition.ts
  - apps/voice-server/src/speakers/recognize.ts
  - apps/voice-server/src/speakers/recognized-rows.ts
  - apps/voice-server/src/speakers/sample-quality.ts
  - apps/voice-server/src/speakers/upkeep.ts
  - apps/voice-server/src/speakers/voice-linkage.ts
  - apps/voice-server/src/store/people/profiles.ts
  - apps/voice-server/src/store/people/recognition.ts
  - apps/voice-server/src/store/people/samples.ts
  - apps/voice-server/src/transcribe/route-turns.ts
  - apps/voice-server/src/transcribe/speech-service.ts
  - apps/voice-server/src/transcribe/turns.ts
  - prompts/memory-voice-naming.v*.md
---

Separates voices in recordings, matches them against confirmed speaker profiles locally, and asks the owner to name unknown speakers.

Transcripts show names instead of “speaker 1”, and a name given once is used in older and later recordings too.

A voice sounds different in another room, on a phone or in a short sentence, and a wrong name is worse than none. So a name needs two things: enough likeness, and a clear lead over the next person. Everything else stays unnamed or becomes a question for the owner.

Only answers from the owner or a connected assistant teach a voice. An automatic match never does, so one mistake cannot strengthen itself.

Speaker identification is on by default and runs on the computer. Voice measurements are never sent to a cloud service. On a Mac it needs Apple silicon and macOS 14. The AI guesses are a separate setting, off by default.

## Steps

1. **Voice separation** (Voice server): Divides a block of speech into turns, each with a label such as speaker 0 or speaker 1.

   On the computer, the Nemotron 3 model says who speaks when. In the full cloud mode, the transcription service does it.

   The labels only have a meaning inside one block of about two minutes: speaker 0 of the next block can be someone else. The model can also put two people under one label, or one person under two. The later steps are built for these errors. See [Recording transcription](transcription.md).

2. **Clean turn selection** (Voice server): Picks turns of at least 1.5 seconds in which nobody else speaks, up to 200 per block.

   A sample with two voices would describe neither. Turns that overlap another speaker are left out. A word that seems to last more than 3 seconds is cut around, because it often hides speech that was not transcribed.

   The longest turns come first, each at most 30 seconds. A block touched by a quiet range, such as out-loud playback, is not sampled at all.

3. **Voice measurement** (Voice server): A local model turns each clean turn into 192 numbers. Similar voices give similar numbers.

   The model is MECT-B2. The numbers describe how a voice sounds, not what it says. They are stored in the voice server's database with the conversation, turn and model version. Numbers from different model versions are never compared.

   The speech service keeps the sound in memory for one request and writes none of it.

   If the service is busy or absent, the block waits and is tried again later.

4. **Profile matching** (Voice server): Gives a name if likeness is at least 0.6 and 0.1 ahead of the next person, with 8 seconds of clean speech.

   Likeness goes up to 1. With less than 8 seconds of speech the lead must be larger: likeness 0.5, but 0.2 ahead.

   The owner's turns are also checked one by one, because the separation often puts the owner and someone else under one label. A turn nearest the owner's voice at 0.6 is the owner's; under 6 seconds, 0.5 with a clear lead is enough.

   A voice clearly more similar to known strangers gets no name. If one label holds groups of turns that sound very different, it is split. The limits were chosen by replaying the owner's own past answers. An owner's answer is never overwritten.

5. **Same-conversation matching** (Voice server): Tries an unclear voice again, against people already named with certainty in the same conversation.

   Two people with similar voices are rarely in the same room. If the most similar person was named in this conversation and leads the others there by 0.15, the voice takes that name. A voice 0.7 like a named one there can take its name too.

   Only names from the owner, or direct matches of at least 0.65, may help. A name found this way never helps to name another voice, so an error does not propagate.

6. **Unnamed voice clustering** (Voice server): Every night, and after an answer, puts similar unnamed voices of all conversations into one group.

   The owner should be asked once about a person, not once per recording. Voices join a group when they are on average 0.68 alike.

   Groups are made again from the start each time, so a wrong group can come apart. No person is created by this step.

7. **Speaker naming request** (You): Shows clips with their words and asks who it is. Brief voices and voices heard as media are not asked about.

   A question needs 300 words from that voice, or 10 exchanges with the owner and a minute of speech. Without this limit every waiter and passer-by would become a question.

   It shows up to three clips, and the likely people if there are any. Clips play only on a tap. Clips from anything the owner deleted are left out.

   Unanswered, the voice stays unnamed.

8. **Owner confirmation** (You): Names the voice, or says it is a stranger, TV or video, or not worth asking about again.

   The answers are different on purpose. “A stranger” teaches Life to leave similar voices unnamed. “TV or video” removes that speech from the conversation. “Don't ask again” only ends the question.

   A wrong name can also be corrected later, for a whole voice or for a single turn. A correction moves the samples from the wrong person to the right one, so the mistake stops teaching.

9. **Full recording rematch** (Voice server): One minute after an answer, compares every recording with stored samples again. Also runs each night.

   The voice measurements are already stored, so nothing is transcribed or measured again. Names appear in old conversations, and names that no longer fit disappear. Everything the owner answered stays.

   The one-minute wait lets several answers in a row share one pass. The work is done one recording at a time, so other requests are still answered.

10. **Memory unit updates** (Computer): Receives the changed names, and marks the conversations concerned to be read again.

   Life stores who spoke each turn as a reference to a person. When this changes, the conversation's unit for that day gets a new fingerprint. The next processing reads it again, so facts are not left with the wrong speaker. See [Fact extraction](facts.md).

## Other paths

- **Owner voice enrollment** (You): The owner reads a sentence aloud, or confirms a clip already heard, so that Life knows this voice.

   There are two ways. The iPhone can record 8 to 20 seconds, which are checked for a single speaker. Or the owner speaks near the pendant, listens to the clip Life found and says yes; computer setup on Mac and Windows uses this way.

   A first confirmed clip needs at least 3 seconds with nobody else speaking; once the owner already has at least one 3-second sample, owner-confirmed clips of 1.5 seconds or more count too. Playing or finding a clip saves nothing: only the yes does. An AI agent cannot give it.

   A computer that only recognizes voices takes no direct recording, but a clip can still be confirmed.

- **Voice profiles** (Stored on your computer): Stores, for each person, one average voice per conversation, made only from what the owner confirmed.

   One average over everything would mix a phone voice with a voice in a room. Life therefore keeps one average per conversation and compares with the two most similar ones.

   Confirmed clips of at least 3 seconds count (and 1.5 seconds or more for the owner once at least one 3-second sample exists). Voices answered as “A stranger” are stored too, as examples of people who should get no name.

- **Context-based suggestion** (Computer): Off by default. An AI model suggests who a voice may be, from the words, calendar, messages and calls.

   When the owner turns on voice naming, the model reads the conversation and what surrounds it, and says how sure it is. It runs at night, and by day once an unnamed voice has said 150 words or the conversation has closed. There are at most 40 calls a night and 50 a day.

   A guess stays a guess. It creates no person, changes no transcript and teaches no voice. It can appear as the first suggestion in the question. A sure guess also appears in search and reading as “named by Life”.

Privacy and security: [Transcription and speakers](../../voice-and-recordings/transcription-and-speakers.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
