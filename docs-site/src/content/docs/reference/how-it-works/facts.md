---
title: "Fact extraction"
description: "Reads the day's conversations with a model and stores short facts. Code keeps a fact only if its quote is found in the source."
code:
  - apps/server/src/core/fusion.ts
  - apps/server/src/host/night/nightly.ts
  - apps/server/src/host/night/processing-steps.ts
  - apps/server/src/host/outputs/past-calendar.ts
  - apps/server/src/host/outputs/report.ts
  - apps/server/src/memory/episodes/episode-people.ts
  - apps/server/src/memory/episodes/episode-reply.ts
  - apps/server/src/memory/episodes/episodes.ts
  - apps/server/src/memory/index/memory-store.ts
  - apps/server/src/memory/observations/extract.ts
  - apps/server/src/memory/observations/record-reading.ts
  - apps/server/src/memory/people/name-reading.ts
  - apps/server/src/memory/people/read-people.ts
  - apps/server/src/memory/people/who.ts
  - apps/server/src/memory/reads/past-events.ts
  - apps/server/src/memory/reads/screen-blocks.ts
  - apps/server/src/memory/runs/schedule.ts
  - apps/server/src/memory/search/index-writer.ts
  - apps/server/src/memory/search/search.ts
  - apps/server/src/memory/search/vectors.ts
  - apps/server/src/memory/store/commit-memory.ts
  - apps/server/src/memory/store/memory-lock.ts
  - apps/server/src/memory/units/build-units.ts
  - apps/server/src/memory/units/gather.ts
  - apps/server/src/memory/units/passages.ts
  - apps/server/src/memory/units/quote-check.ts
  - apps/server/src/memory/units/unit-rules.ts
  - apps/server/src/memory/units/unit-writer.ts
  - apps/server/src/memory/units/units.ts
  - apps/server/src/records/extracted.ts
  - apps/server/src/records/unit.ts
  - apps/server/src/records/verdict.ts
  - prompts/memory-episodes.v*.md
  - prompts/memory-extract.v*.md
---

Reads the day's conversations with a model and stores short facts. Code keeps a fact only if its quote is found in the source.

Life reads each day's conversations, messages, emails and notes with an AI model and stores dated facts (observations) verified against source quotes.

To prevent invented details, Life separates extraction from verification. The model selects what matters and writes each statement with a quote. Code searches the source for that quote and refuses the fact if the words are not present. Speaker, time and message reference come from the source, never from the model's output.

A verified quote confirms the words appeared in the source, not that they are true or interpreted correctly. Each observation therefore stores a confidence score and a source link, and the owner can correct it.

Extraction runs every 30 minutes during the day and in a longer nightly run from 05:00. Both cover the last 7 days to catch late recordings or offline periods. Unchanged units are not sent to the model again.

## Steps

1. **Daily units** (Computer): Lists each conversation, chat, email thread or note of one day as one unit. A unit refers to the words and does not copy them.

   A unit is one conversation, chat, email thread, note or code project on one local day. It stores the times, the people, a title, references to the original lines and a fingerprint of the content. When the content changes, the fingerprint changes, and Life knows that the unit must be read again.

   New recordings are added every minute. Today's units from the other sources are rebuilt about 5 seconds after a new message is copied, and otherwise every 5 minutes. If a source cannot be read, its earlier units stay as they were. See [Recording transcription](transcription.md).

2. **Noise filtering** (Computer): Excludes one-time codes, newsletters, automated mail, duplicates and Life's own output with fixed rules before any model call.

   These cases need no judgment, so they cost no model call. A written unit of fewer than 12 characters is also excluded. An automated email about a transaction, such as a receipt, is kept.

   Excluding Life's own output prevents feedback loops where Life extracts facts from its own sentences. An automated email produces no facts, but search still finds it.

3. **Run schedule** (Computer): Every 30 minutes, starts the nightly run if it is due, otherwise a shorter day pass. Skips runs when the AI provider is unavailable.

   The day pass creates facts and updates the short situations, so that today's news is usable today. The nightly run does the same first, then the slower work: pages, writing styles, a report, and one saved version of the whole memory. It is due from 05:00 and is tried up to 3 times, after a wait of 1 hour, then 2.

   The day pass runs only after a successful night, and stops when more than 75% of the AI subscription's allowance is used (the default limit). If one of its steps fails, the others still run. If a main step of the night fails, no version is saved and the next try continues from what was done.

   Every run also updates the **Past days calendar**, if the owner chose one; it is off by default. An episode that ended at least 2 hours ago becomes an event marked as free, with what happened, the facts noted and the sources read. Where app use is collected, it appears as blocks of time. An episode that is hidden or read differently has its event removed or rewritten. See [To-dos, reminders and calendar](../../matters-and-plans/to-dos-reminders-and-calendar.md).

   The nightly report is written by code, without a model. It lists what waits on the owner, agent work, coming birthdays, ended matters, Life's actions and problems, and what the memory gained. The host keeps it as a page that the apps can open, and emails it only if the owner turned that on. See [Notifications](../../matters-and-plans/notifications.md).

4. **Episode grouping** (Outside service): Groups one day's units into episodes with a model and rates each unit from 0 to 3.

   A chat about dinner, the recorded conversation at the restaurant and the booking email are three units, but one episode. Seeing them together lets the next step resolve references across sources. The model reads one day across all sources, the oldest day first, and may continue an episode of the day before.

   A rating of 2 or 3 means that the unit is read for facts. A 1 stays searchable, and is read only if its episode contains a more important unit. A 0 is noise. The model runs at the AI provider the owner chose. On a subscription, the default is its lightest level.

   If the answer rates none of the new units, it counts as a failure and the day waits. A day with an unreadable source also waits.

5. **Observation extraction** (Outside service): Proposes facts from each episode with an exact quote using a model. Most episodes produce 0 to 5 facts.

   There are eight types: to-do, promise, waiting for someone, choice, about a person, preference, idea and news. Each proposal has a statement, a quote, dates, the people concerned, an importance, a confidence, and whether it is certain, planned, reported or conditional.

   One call reads up to 40,000 characters, always whole units. The model also sees earlier facts about the same people, as something it may correct and never as evidence. Today's chats are read during the day. A recorded conversation is read only once it has ended.

   When a chat has grown, only facts from the new lines are kept. A failed call loses nothing: its units are read again in the next run.

6. **Quote check** (Computer): Searches the source for each proposed quote and refuses any fact whose words are not found.

   The comparison ignores accents, capital letters, spacing and the style of quotation marks, dashes, ellipses and joined letters such as æ. Nothing else may differ. What Life stores is the source's own text, not the model's copy of it. A quote has at least 8 characters.

   If the model named the wrong conversation, code accepts the quote only when exactly one other conversation in the same call contains it. The speaker, the time and the message are then taken from the line that was found.

7. **Person resolution** (Computer): Matches names, numbers and voices to people. The owner's word comes first and a model's guess comes last.

   Life trusts the owner's word first and a model's guess last. A guess must quote the words it rests on.

   The identity is worked out each time a fact is read. When the owner corrects who someone is, old facts follow at once, and no conversation needs to be read again.

   What a person says about somebody else in a recording gets a confidence of 0.6 at most, and Life shows it as unsure. See [Identity matching](identity.md).

8. **Append-only fact files** (Stored on your computer): Appends each accepted fact as one line in a local file. Existing lines are never edited.

   Facts are stored in one text file per month. A newer fact can replace an older one: this adds a line that says so, and the older fact stays as history. An error in one run can therefore never erase what earlier runs learned.

   One lock lets a single program write at a time, except for a few single-line additions such as corrections. It is released while a model works, so other work can continue. The facts are written first and the mark “this unit was read” last. If the computer stops in between, the unit is read again, and the same fact gets the same identifier.

   The folder is a local version history. Life refuses to save a version if the folder is connected to a remote server. See [Encrypted backups and restore](backups.md).

9. **Search index** (Stored on your computer): Builds a local database from the files with the words and vector embeddings of every fact and message.

   The index can be deleted and rebuilt at any time, because the files remain the original. Messages are cut into passages: a new one begins after 30 minutes of silence, 12 messages or 700 characters.

   A small model on the owner's computer turns each text into a list of numbers, so that texts with a similar meaning are close to each other. No text leaves the computer for this. Life installs and runs this local embedder on both Mac and Windows.

10. **Hybrid search** (Computer): Combines keyword and semantic search rankings so exact names and paraphrases both match.

   Searching by words finds a name or a number exactly. Searching by meaning finds “rent a van” when the owner asks about moving house. The scores of the two methods cannot be compared, so Life combines the positions: a result near the top of both comes before a result found by one.

   If the search by meaning is not available, Life searches by words only and says so with the results. See [Question answering](answer.md).

## Other paths

- **Refused facts** (Stored on your computer): Records each refused proposal with its reason. Refused proposals never enter memory.

   Besides a missing quote, code refuses a repeated fact and a person who is not on the list the model received. A report from an agent may close a to-do or a promise, but it cannot create any other fact.

   The refusals are kept with the record of the run, so that a repeated mistake of the model can be seen and corrected.

Privacy and security: [Memory processing pipeline](../../how-its-built/memory/a-day-becomes-memory.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
