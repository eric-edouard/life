---
title: "From a day to cited facts"
description: "Reads the day's conversations with a model and stores short facts. Code keeps a fact only if its quote is found in the source."
---

Reads the day's conversations with a model and stores short facts. Code keeps a fact only if its quote is found in the source.

The owner can ask what was promised in March and get an answer with the exact words, who said them and when. For this, Life turns each day's conversations, messages, emails and notes into short dated facts. Life calls one such fact an observation.

The main problem is that a model can misread a conversation or invent a detail. Life therefore separates two jobs. The model decides what matters and writes the statement. Code then looks for the quote in the source, and refuses the fact if the words are not there. Speaker, time and message come from the source, never from the model's answer.

The quote proves that the words were said. It does not prove that they are true, or that the model understood them. This is why each fact keeps a level of confidence and a link to its source, and why the owner can correct it.

The work is done every half hour during the day, and in a longer run once a day from 05:00. Both read the last 7 days, because a recording can arrive late or the computer can be off. What has not changed is not sent to the model again.

[Open this mechanism on the interactive map](https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Afacts).

## Steps

1. **The day's material** (Computer): Lists each conversation, chat, email thread or note of one day as one unit. A unit refers to the words and does not copy them.

   A unit is one conversation, chat, email thread, note or code project on one local day. It stores the times, the people, a title, references to the original lines and a fingerprint of the content. When the content changes, the fingerprint changes, and Life knows that the unit must be read again.

   New recordings are added every minute. Today's units from the other sources are rebuilt about 5 seconds after a new message is copied, and otherwise every 5 minutes. If a source cannot be read, its earlier units stay as they were. See [Transcription](transcription.md).

2. **Removal of noise** (Computer): Fixed rules exclude one-time codes, newsletters, automated mail, duplicates and Life's own output before any model is used.

   These cases need no judgment, so they cost no model call. A written unit of fewer than 12 characters is also excluded. An automated email about a transaction, such as a receipt, is kept.

   Excluding Life's own output matters most: otherwise Life would learn from its own sentences and confirm its own mistakes. An automated email produces no facts, but search still finds it.

3. **Day pass or nightly run** (Computer): Every 30 minutes, starts the nightly run if it is due, or else a shorter day pass. Never starts without the AI provider.

   The day pass creates facts and updates the short situations, so that today's news is usable today. The nightly run does the same first, then the slower work: pages, writing styles, a report, and one saved version of the whole memory. It is due from 05:00 and is tried up to 3 times, after a wait of 1 hour, then 2.

   The day pass runs only after a successful night, and stops when more than 75% of the AI subscription's allowance is used (the default limit). If one of its steps fails, the others still run. If a main step of the night fails, no version is saved and the next try continues from what was done.

4. **Episodes of the day** (Outside service): A model reads one whole day, groups what belongs together, and rates each unit from 0 to 3.

   A chat about dinner, the recorded conversation at the restaurant and the booking email are three units, but one episode. Seeing them together lets the next step understand a sentence such as “he agreed”. The model reads one day across all sources, the oldest day first, and may continue an episode of the day before.

   A rating of 2 or 3 means that the unit is read for facts. A 1 stays searchable, and is read only if its episode contains a more important unit. A 0 is noise. The model runs at the AI provider the owner chose. On a subscription, the default is its lightest level.

   If the answer rates none of the new units, it counts as a failure and the day waits. A day with an unreadable source also waits.

5. **Extraction of facts** (Outside service): A model proposes facts from each episode, each with an exact quote. Most episodes give between 0 and 5.

   There are eight types: to-do, promise, waiting for someone, choice, about a person, preference, idea and news. Each proposal has a statement, a quote, dates, the people concerned, an importance, a confidence, and whether it is certain, planned, reported or conditional.

   One call reads up to 40,000 characters, always whole units. The model also sees earlier facts about the same people, as something it may correct and never as evidence. Today's chats are read during the day. A recorded conversation is read only once it has ended.

   When a chat has grown, only facts from the new lines are kept. A failed call loses nothing: its units are read again in the next run.

6. **Quote check** (Computer): Code searches for the quote in the source. A fact whose words cannot be found is refused.

   The comparison ignores accents, capital letters, spacing and the style of quotation marks, dashes, ellipses and joined letters such as æ. Nothing else may differ. What Life stores is the source's own text, not the model's copy of it. A quote has at least 8 characters.

   If the model named the wrong conversation, code accepts the quote only when exactly one other conversation in the same call contains it. The speaker, the time and the message are then taken from the line that was found.

7. **People in the fact** (Computer): Connects names, numbers and voices to a person. The owner's word comes first and a model's guess comes last.

   Life trusts the owner's word first and a model's guess last. A guess must quote the words it rests on.

   The identity is worked out each time a fact is read. When the owner corrects who someone is, old facts follow at once, and no conversation needs to be read again.

   What a person says about somebody else in a recording gets a confidence of 0.6 at most, and Life shows it as unsure. See [Who is who](identity.md).

8. **Files that only grow** (Stored on your computer): Adds each accepted fact as one line in a file on the owner's computer. Lines are added and never edited.

   Facts are stored in one text file per month. A newer fact can replace an older one: this adds a line that says so, and the older fact stays as history. An error in one run can therefore never erase what earlier runs learned.

   One lock lets a single program write at a time, except for a few single-line additions such as corrections. It is released while a model works, so other work can continue. The facts are written first and the mark “this unit was read” last. If the computer stops in between, the unit is read again, and the same fact gets the same identifier.

   The folder is a local version history. Life refuses to save a version if the folder is connected to a remote server. See [Encrypted backups and restore](backups.md).

9. **Search index** (Stored on your computer): Builds a local database from the files, with the words of every fact and message, and their meaning as numbers.

   The index can be deleted and rebuilt at any time, because the files remain the original. Messages are cut into passages: a new one begins after 30 minutes of silence, 12 messages or 700 characters.

   A small model on the owner's computer turns each text into a list of numbers, so that texts with a similar meaning are close to each other. No text leaves the computer for this. Life installs and runs this local embedder on both Mac and Windows.

10. **Search by words and meaning** (Computer): Runs two searches and combines their order, so both an exact name and a different wording can be found.

   Searching by words finds a name or a number exactly. Searching by meaning finds “rent a van” when the owner asks about moving house. The scores of the two methods cannot be compared, so Life combines the positions: a result near the top of both comes before a result found by one.

   If the search by meaning is not available, Life searches by words only and says so with the results. See [From a question to an answer](answer.md).

## Other paths

- **Refused facts** (Stored on your computer): Records each refused proposal with its reason. It never becomes part of memory.

   Besides a missing quote, code refuses a repeated fact and a person who is not on the list the model received. A report from an agent may close a to-do or a promise, but it cannot create any other fact.

   The refusals are kept with the record of the run, so that a repeated mistake of the model can be seen and corrected.

Privacy and security: [A day becomes memory](../../how-its-built/memory/a-day-becomes-memory.md#privacy-and-security).

Next: [How it works and maps](../how-it-works-and-maps.md).
