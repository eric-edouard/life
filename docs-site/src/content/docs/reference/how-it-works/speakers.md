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
  - apps/voice-server/src/store/profiles.ts
  - apps/voice-server/src/store/recognition.ts
  - apps/voice-server/src/store/samples.ts
  - apps/voice-server/src/transcribe/route-turns.ts
  - apps/voice-server/src/transcribe/speech-service.ts
  - apps/voice-server/src/transcribe/turns.ts
  - prompts/memory-voice-naming.v*.md
---

Speaker identification replaces anonymous labels such as "speaker 1" in transcripts with real names, applying each confirmed name to both past and future recordings.

Because a voice sounds different across rooms, phone calls, and short utterances—and a wrong name is worse than none—assigning a name requires both sufficient likeness and a clear margin over the next candidate. Only answers from the owner or a connected assistant teach a voice profile; automatic matches never train profiles, preventing a single mistake from reinforcing itself.

Speaker identification is on by default and runs entirely on the owner's computer; voice measurements never leave for a cloud service. On macOS, it requires Apple silicon and macOS 14. Optional AI context suggestions are controlled by a separate setting that is off by default.

## Matching thresholds

| Case | Minimum likeness (0–1) | Minimum lead over next candidate |
| --- | --- | --- |
| General speaker, 8+ seconds clean speech | 0.6 | 0.1 |
| General speaker, under 8 seconds | 0.5 | 0.2 |
| Owner turn-by-turn check, 6+ seconds | 0.6 | Nearest to owner |
| Owner turn-by-turn check, under 6 seconds | 0.5 | Clear lead |
| Same-conversation anchor | 0.7 (or top match in conversation) | 0.15 over others in conversation |
| Unnamed voice clustering | 0.68 average | — |

## Steps

1. **Voice separation** (Voice server): Splits each ~2-minute speech block into turns labeled `speaker 0`, `speaker 1`, and so on.

   Locally, Nemotron 3 assigns who speaks when; in full cloud transcription mode, the cloud service does it. Labels apply only within a single block (`speaker 0` in the next block may be someone else), and separation can merge two people or split one—errors that later steps are built to handle. See [Recording transcription](transcription.md).

2. **Clean turn selection** (Voice server): Selects up to 200 non-overlapping turns per block, each at least 1.5 seconds long.

   Overlapping turns are excluded because mixed speech describes neither speaker. Words lasting more than 3 seconds are trimmed around because they often hide untranscribed speech. Longest turns are prioritized, capped at 30 seconds each. Any block touched by a quiet range (such as out-loud playback) is skipped entirely.

3. **Voice measurement** (Voice server): The local MECT-B2 model converts each clean turn into a 192-number voice vector.

   These numbers capture how a voice sounds, not what it says, and are stored in the voice server's database alongside the conversation, turn, and model version. Vectors from different model versions are never compared. The speech service holds audio in memory only for the request and writes none of it; if the service is busy or unavailable, the block waits and retries later.

4. **Profile matching** (Voice server): Matches voice vectors against confirmed profiles using the thresholds above.

   Because voice separation often merges the owner and another speaker under one label, the owner's turns are also checked individually. A voice closer to known strangers receives no name, and a label whose turns split into acoustically distinct groups is divided. Thresholds were calibrated by replaying the owner's past answers, and an owner's answer is never overwritten.

5. **Same-conversation matching** (Voice server): Re-evaluates unclear voices against speakers already confirmed in the same conversation.

   Two people with nearly identical voices are rarely in the same room. If the closest match was already named in the conversation and leads other speakers there by at least 0.15—or reaches 0.7 likeness to a named speaker there—the voice takes that name. Only owner answers or direct matches of at least 0.65 can anchor this step, and names inferred here never chain to name another voice.

6. **Unnamed voice clustering** (Voice server): Nightly and after each owner answer, groups similar unnamed voices across all conversations so the owner is asked once per person.

   Voices join a cluster at an average likeness of 0.68. Clusters are rebuilt from scratch each run so incorrect groupings can split apart. This step creates no person records.

7. **Speaker naming request** (Owner): Presents short audio clips and transcript lines to ask who an unnamed voice belongs to.

   A voice qualifies once it reaches 300 words, or 10 exchanges with the owner and 1 minute of speech—filtering out brief passers-by and media voices. Each request shows up to 3 clips (playing only on tap) and likely candidates if any, excluding clips from deleted recordings. Unanswered requests leave the voice unnamed.

8. **Owner confirmation** (Owner): The owner names the speaker or marks the voice as **A stranger**, **TV or video**, or **Don't ask again**.

   Each choice has a distinct effect: **A stranger** teaches Life to leave similar voices unnamed; **TV or video** removes that speech from the conversation; **Don't ask again** closes the request. A wrong name can be corrected later for a whole voice or a single turn, moving the samples to the right person so the mistake stops training the wrong profile.

9. **Full recording rematch** (Voice server): Re-runs matching across every recording with stored measurements 1 minute after an answer and every night.

   Because voice vectors are already stored, nothing is re-transcribed or re-measured. Names propagate into older conversations, outdated matches clear out, and owner answers remain locked. The 1-minute delay batches consecutive answers into one pass, and processing runs one recording at a time so other requests stay responsive.

10. **Memory unit updates** (Computer): Propagates updated speaker references to Life's host and marks affected conversations for reprocessing.

    Life stores each turn's speaker as a reference to a person. When that reference changes, the conversation's unit for that day gets a new fingerprint so the next processing run re-reads it and updates speaker attribution on extracted facts. See [Fact extraction](facts.md).

## Other paths

- **Owner voice enrollment** (Owner): The owner either records 8 to 20 seconds on iPhone (checked for a single speaker) or speaks near the pendant and confirms a clip Life found (the flow used by Mac and Windows setup). The first confirmed clip requires at least 3 seconds of solo speech; once the owner has at least one 3-second sample, owner-confirmed clips of 1.5 seconds or more also count. Playing or locating a clip saves nothing—only an explicit yes does, and an AI agent cannot grant it. Computers that only recognize voices skip direct recording but still support clip confirmation.
- **Voice profiles** (Stored locally): Stores one average voice vector per conversation per person, built strictly from owner-confirmed samples, and compares incoming turns against the two most similar conversation averages so phone audio and room audio do not blur together. Confirmed clips of at least 3 seconds count (1.5 seconds or more for the owner after the first 3-second sample). Voices marked **A stranger** are stored as negative examples.
- **Context-based suggestion** (Computer): Off by default. When enabled, an AI model suggests who an unnamed voice might be using the conversation text, calendar, messages, and calls, along with a confidence score. It runs nightly and during the day once an unnamed voice reaches 150 words or the conversation closes, capped at 40 calls per night and 50 per day. A guess never creates a person, alters a transcript, or trains a voice profile; it appears as the top candidate in the naming request, and high-confidence guesses appear in search and reading labeled "named by Life".

## Next steps

- [Transcription and speakers (Privacy and security)](../../voice-and-recordings/transcription-and-speakers.md#privacy-and-security): what data is read, stored, and shared for speaker identification
- [How it works](../how-it-works.md): full index of Life's architecture and data flows
