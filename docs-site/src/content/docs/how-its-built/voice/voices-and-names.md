---
title: Speaker identification
description: How Life extracts voice embeddings, matches speakers against known profiles and groups unnamed voices.
code:
  - apps/server/src/memory/people/life-named-turns.ts
  - apps/server/src/memory/people/voice-naming.ts
  - apps/voice-identity/app.py
  - apps/voice-server/src/naming/naming-queue.ts
  - apps/voice-server/src/naming/naming-thresholds.ts
  - apps/voice-server/src/naming/owner-voice-clip.ts
  - apps/voice-server/src/speakers/decide.ts
  - apps/voice-server/src/speakers/recognition.ts
  - apps/voice-server/src/speakers/sample-quality.ts
  - apps/voice-server/src/speakers/upkeep.ts
  - prompts/memory-voice-naming.v*.md
---

For each clean speech turn, Life extracts a 192-number voice embedding and compares it against stored speaker profiles by cosine similarity. A close match assigns a known speaker name. Unmatched voices that resemble each other are clustered and queued as a single naming question for the owner.

<!-- visual: voices-and-names -->

The diagram shows a 2D projection. The actual comparison uses cosine similarity between 192-dimensional vectors, where 1 is identical.

## Matching thresholds

| Case | Cosine similarity | Margin over next candidate |
| --- | --- | --- |
| 8 seconds of clean speech or more | 0.6 | 0.1 |
| Less than 8 seconds | 0.5 | 0.2 |
| Nearest person already named in the same conversation | 0.6 | 0.15 over others named there |
| Close to a voice already named nearby in the conversation | 0.7 | 0.1 |
| Joining a cluster of unnamed voices | 0.68 on average | None |

Each person has one centroid embedding per conversation, and a new voice is compared against the two nearest. Confirmed clips of 3 seconds or more count; once the owner already has at least one 3-second sample, owner-confirmed clips of 1.5 seconds or more count too. An automatic match never updates a voice profile.

A voice stays unnamed if it is more than 0.05 closer to voices the owner marked as strangers and has a similarity above 0.6 to them. The owner's own turns are also checked individually.

## Storage and schedule

The speech service computes embeddings and stores neither the audio nor the vectors. The voice server stores the embeddings and names in its SQLite database. No voice embedding is sent to a cloud service.

- After each transcript: extract embeddings and compare against stored profiles.
- After 03:00, once a day: re-compare every stored voice, then rebuild unnamed clusters.
- One minute after an owner answer: re-compare stored voices without re-transcribing. Owner answers are never overwritten.

A naming question requires 300 words from the voice, or 10 exchanges with the owner and one minute of speech.

## Model-assisted naming

A separate setting, off by default, lets a language model suggest a speaker from the transcript, calendar, messages and calls. It makes at most 40 calls a night and 50 a day.

Code drops any suggestion for a person who was not in the candidate list sent to the model. A suggestion can appear as the first option in the naming question. A high-confidence suggestion also appears in search and reading as "named by Life". It never alters the transcript, creates a directory entry or updates a voice profile, and the owner's answer replaces it.

## In the code

- `apps/voice-server/src/speakers/recognition.ts`: thresholds and embedding comparisons
- `apps/voice-server/src/speakers/decide.ts`: naming, stranger exclusion and unnamed fallback
- `apps/voice-server/src/speakers/upkeep.ts`: nightly pass and clustering
- `apps/voice-server/src/naming/naming-queue.ts`: naming question eligibility
- `apps/server/src/memory/people/voice-naming.ts`: model-assisted speaker suggestions
- `apps/server/src/memory/people/life-named-turns.ts`: "named by Life" attribution

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Transcription and speakers](../../voice-and-recordings/transcription-and-speakers.md#privacy-and-security).

More detail: [Speaker recognition](../../reference/how-it-works/speakers.md).
