---
title: Voices get names
description: How does Life know who is speaking, and when does it leave a voice unnamed?
---

Life turns a voice into numbers and measures how alike two voices are. Near a known voice gives a name. Near other unnamed voices gives a group, and one question for the owner.

<!-- visual: voices-and-names -->

The figure is flat. The real comparison is the cosine between lists of 192 numbers, where 1 is the same direction.

## The rules for a name

| Case | Likeness | Lead over the next person |
| --- | --- | --- |
| 8 seconds of clean speech or more | 0.6 | 0.1 |
| Less than 8 seconds | 0.5 | 0.2 |
| Nearest person already named in the same conversation | 0.6 | 0.15 over others named there |
| Very close to a voice already named nearby in the conversation | 0.7 | 0.1 |
| Joining a group of unnamed voices | 0.68 on average | None |

A person has one average voice per conversation, and a new voice is compared with the two nearest. Only confirmed clips of 3 seconds or more count. An automatic match never teaches a voice.

A voice gets no name if it is more than 0.05 closer to people the owner called strangers, and more than 0.6 like them. The owner's own turns are also checked one by one.

## Where and when it runs

The speech service measures voices and saves neither the sound nor the numbers. The voice server keeps the numbers and names in its SQLite file. No voice measurement goes to a cloud service.

- **After each transcript:** measure and compare.
- **After 03:00, once a day:** compare every stored voice again, then rebuild the groups.
- **One minute after an answer:** the same, without transcribing again. The owner's answers are never overwritten.

A question needs 300 words from the voice, or 10 exchanges with the owner and a minute of speech.

## What the AI may do

A separate setting, off by default, lets a language model guess from the words, calendar, messages and calls. It makes at most 40 calls a night and 50 a day.

Code drops a guess for a person who was not offered to the model. A guess can be the first suggestion in the question. A sure guess also appears in search and reading as "named by Life". It never changes the transcript, creates a person or teaches a voice, and the owner's answer replaces it.

## In the code

- `apps/voice-server/src/speakers/recognition.ts`: every limit, with its measurements
- `apps/voice-server/src/speakers/decide.ts`: a name, a stranger or nothing
- `apps/voice-server/src/speakers/upkeep.ts`: the nightly pass and the groups
- `apps/voice-server/src/naming/naming-queue.ts`: which voices become a question
- `apps/server/src/memory/people/voice-naming.ts`: the AI guess
- `apps/server/src/memory/people/life-named-turns.ts`: "named by Life"

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Transcription and speakers](../../voice-and-recordings/transcription-and-speakers.md#privacy-and-security).

More detail: [Speaker recognition](../../reference/how-it-works/speakers.md).
