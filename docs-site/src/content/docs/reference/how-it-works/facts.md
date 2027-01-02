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

Life reads each day's conversations, messages, emails, and notes with an AI model and stores dated facts (observations) verified against source quotes. To prevent invented details, extraction and verification are split: the model selects what matters and supplies a quote, while deterministic code checks the source for that quote and rejects any fact whose words are missing. Speaker, timestamp, and message reference come from the source record, never from the model's output.

Extraction runs every 30 minutes during the day and in a longer nightly pass starting at 05:00. Both passes cover the last 7 days to catch late recordings or offline periods, and unchanged units are never sent to the model again.

> **Note:** A verified quote confirms that the words appeared in the source, not that they are true or interpreted accurately. Each observation stores a confidence score and a source link so the owner can review or correct it.

## Steps

1. **Daily units** (Computer): Lists each conversation, chat, email thread, note, or code project on one local day as a single unit.

   A unit points to the original lines rather than copying their text. It stores the timestamps, participants, title, line references, and a content fingerprint. When the underlying content changes, the fingerprint changes and marks the unit to be read again.

   New recordings are added every minute. Today's units from other sources rebuild about 5 seconds after a new message is copied, and otherwise every 5 minutes. If a source cannot be read, its earlier units remain intact. See [Recording transcription](transcription.md).

2. **Noise filtering** (Computer): Excludes one-time codes, newsletters, automated mail, duplicates, and Life's own output using fixed rules before any model call.

   Written units shorter than 12 characters are also skipped. Transactional automated emails, such as receipts, are kept.

   Filtering out Life's own output prevents feedback loops where Life extracts facts from its own replies. Excluded automated emails produce no facts, but search still indexes and finds them.

3. **Run schedule** (Computer): Triggers every 30 minutes, starting the nightly run when due and a shorter day pass otherwise, and skips runs when the AI provider is unreachable.

   The day pass extracts facts and updates short situations so today's news is usable immediately. The nightly run performs the same steps first, then runs slower work: pages, writing styles, the nightly report, and one versioned commit of the whole memory. The nightly run is due from 05:00 and retries up to 3 times, waiting 1 hour after the first failure and 2 hours after the second.

   The day pass runs only after a successful nightly run and stops once more than 75% of the AI subscription allowance is used (the default limit). If one day-pass step fails, the remaining steps still run. If a core nightly step fails, no memory version is saved and the next retry resumes from what already finished.

   Every run also updates the **Past days calendar** when the owner has enabled one (off by default). Any episode that ended at least 2 hours ago becomes a free calendar event showing what happened, the facts noted, and the sources read; where app usage is collected, it appears as time blocks. Hidden or re-read episodes have their events removed or rewritten. See [To-dos, reminders and calendar](../../matters-and-plans/to-dos-reminders-and-calendar.md).

   Code generates the nightly report without a model. It summarizes open owner requests, agent work, upcoming birthdays, closed matters, Life's actions and problems, and what memory gained. The host stores it as an in-app page and emails it only when the owner turns that option on. See [Notifications](../../matters-and-plans/notifications.md).

4. **Episode grouping** (Outside service): Groups one day's units into episodes with a model and scores each unit from 0 to 3.

   A chat about dinner, the recorded conversation at the restaurant, and the booking email are three separate units that form one episode. Grouping them lets the next step resolve references across sources. The model reads one day across all sources, oldest day first, and may continue an episode from the previous day.

   | Rating | Meaning |
   | --- | --- |
   | `3` or `2` | Read for facts |
   | `1` | Kept searchable; read for facts only if its episode includes a unit rated `2` or `3` |
   | `0` | Noise; skipped |

   The call runs on the AI provider the owner chose, using its lightest tier by default on a subscription. If the response rates none of the new units, it counts as a failure and the day waits. A day with an unreadable source also waits.

5. **Observation extraction** (Outside service): Proposes facts from each episode with an exact source quote. Most episodes produce 0 to 5 facts.

   Each proposed fact has one of eight types—to-do, promise, waiting for someone, choice, about a person, preference, idea, or news—along with a statement, quote, dates, people involved, importance, confidence, and status (certain, planned, reported, or conditional).

   Each model call reads up to 40,000 characters, always keeping units whole. The model also sees earlier facts about the same people so it can correct them, never as primary evidence. Today's chats are read during the day, while recorded conversations are read only after they end.

   When a chat grows, Life keeps only facts drawn from the new lines. A failed call loses nothing: its units are retried on the next run.

6. **Quote check** (Computer): Searches the source for every proposed quote and rejects any fact whose words are not found.

   Matching ignores accents, letter case, whitespace, and punctuation variants (quotation marks, dashes, ellipses, and ligatures such as `æ`); nothing else may differ. Quotes must be at least 8 characters long, and Life stores the source's exact text rather than the model's copy.

   If the model attributes a quote to the wrong conversation, code accepts it only when exactly one other conversation in the same call contains that quote, pulling speaker, timestamp, and message reference from the matched line.

7. **Person resolution** (Computer): Maps names, numbers, and voices to people, placing the owner's word first and a model's guess last.

   Every model guess must quote the words it relies on. Because identity is resolved whenever a fact is read, correcting who someone is updates all earlier facts immediately without rereading any conversation.

   Statements someone makes about a third party in a recording are capped at 0.6 confidence and displayed as unsure. See [Identity matching](identity.md).

8. **Append-only fact files** (Local storage): Appends each accepted fact as one line in a monthly local text file without editing existing lines.

   When a newer fact replaces an older one, Life appends a replacement line while preserving the earlier fact as history. A faulty run can never erase what previous runs recorded.

   A single-writer lock guards memory writes, except for single-line appends such as corrections, and releases while models run so other work can proceed. Life writes the facts first and the "unit read" marker last; if the computer stops mid-write, the unit is read again and produces the same fact identifier.

   The memory folder is a local version-controlled history. Life refuses to save a version if the folder is connected to a remote server. See [Encrypted backups and restore](backups.md).

9. **Search index** (Local storage): Builds a local database of keywords and vector embeddings for every fact and message.

   Because the append-only files remain the source of truth, the search index can be deleted and rebuilt at any time. Messages are split into passages, starting a new passage after 30 minutes of silence, 12 messages, or 700 characters.

   A small local embedder converts each text into a vector so passages with similar meaning cluster together. Life installs and runs this embedder on both Mac and Windows; no text leaves the computer.

10. **Hybrid search** (Computer): Merges keyword and semantic search rankings so exact names and paraphrases both surface.

    Keyword search matches exact names and numbers, while semantic search finds "rent a van" when the owner asks about moving house. Because raw scores from the two methods are not directly comparable, Life combines their rank positions so a result near the top of both outranks a result found by only one.

    If semantic search is unavailable, Life falls back to keyword search and notes that in the results. See [Question answering](answer.md).

## Other paths

- **Refused facts** (Local storage): Logs every rejected proposal with its reason without adding it to memory.

  In addition to missing quotes, code rejects duplicate facts and people absent from the list given to the model. An agent report can close a to-do or promise, but cannot create any other type of fact.

  Refusals stay in the run record so repeated model mistakes can be identified and fixed.

## Next steps

- [Memory processing pipeline](../../how-its-built/memory/a-day-becomes-memory.md#privacy-and-security): privacy and security details for fact extraction
- [How it works](../how-it-works.md): overview of every subsystem in Life
