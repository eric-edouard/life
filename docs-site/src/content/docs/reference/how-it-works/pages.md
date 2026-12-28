---
title: "Page and situation generation"
description: "Generates cited person and area pages nightly and short current situations every 30 minutes, checking every source in code."
code:
  - apps/server/src/core/add-ons.ts
  - apps/server/src/memory/corrections/record-corrections.ts
  - apps/server/src/memory/observations/record-reading.ts
  - apps/server/src/memory/pages/page-format.ts
  - apps/server/src/memory/pages/pages.ts
  - apps/server/src/memory/pages/project-situations.ts
  - apps/server/src/memory/pages/situation-parts.ts
  - apps/server/src/memory/pages/situation-reads.ts
  - apps/server/src/memory/pages/situations.ts
  - apps/server/src/memory/people/closeness.ts
  - apps/server/src/memory/reads/read-area-page.ts
  - apps/server/src/memory/reads/read-person-page.ts
  - apps/server/src/memory/search/index-rows.ts
  - apps/server/src/personal/histories.ts
  - apps/server/src/personal/personal-add-ons.ts
  - apps/server/src/personal/personas.ts
  - apps/server/src/records/correction.ts
  - prompts/memory-pages.v*.md
  - prompts/memory-project-situation.v*.md
  - prompts/memory-situation.v*.md
---

Generates cited person and area pages nightly and short current situations every 30 minutes, checking every source in code.

Life builds two types of summaries from stored facts and episodes: lasting pages for the owner, important people and life areas, and short current situations for the owner, people, organizations and active projects. Every generated line or section cites its sources.

To prevent drift across rewrites, pages preserve unchanged lines word for word and only apply targeted edits for new facts. Situations are generated from current evidence (for the owner's own situation, Life can reuse earlier same-day sections whose evidence still holds). In both cases, code drops any line or section without a valid source.

Pages update only in the nightly run and wait when AI subscription allowance is nearly exhausted. Situations update every 30 minutes. Neither calls a model when inputs have not changed.

Personal add-ons (views and health, relationships, personas, histories) are off by default.

## Steps

1. **Changed facts input** (Stored on your computer): Supplies facts of importance 2 or 3 added, replaced or corrected since the last page update.

   A page uses facts of importance 2 or 3, on a scale of 1 to 3. A conditional statement, such as “if the flat is free, we move”, is not used. See [Fact extraction](facts.md).

2. **Page assignment** (Computer): Determines which people and areas have pages and assigns each fact to exactly one page.

   The owner has a page, and so does each area of life. A person has one if the owner is in regular contact with them, or used to be. Code measures this from up to 3 years of contact. People in the owner's directory have a page until this is known.

   A fact about one person goes to that person's page. Otherwise it goes to the area of its project, then to the owner's page. This avoids writing the same thing on several pages, where one copy would become outdated.

   A page that no longer qualifies is removed from the folder. The facts stay, and the page's earlier versions stay in the local history. See [Identity matching](identity.md).

3. **Changed page selection** (Computer): Applies automatic aging rules and skips any page with no new or changed facts.

   Before anything is written, code moves old lines to the section “Earlier”: after 21 days for “Now”, 60 days for health, and a year for a relationship. Lines whose fact was replaced also go there. Lines whose facts were all removed disappear. None of this needs a model.

   Edits that the owner made in the file are recorded at this moment, before the page can change.

4. **Model page edits** (Outside service): Proposes adding, completing or rewriting lines for changed facts while leaving untouched lines verbatim.

   The model runs at the AI provider the owner chose. It receives the current lines and the new facts, and returns only changes. A line that is still right therefore keeps its exact words for months.

   The first section of a page, with the details the owner entered about a person, comes from the owner's directory. The model never edits it.

5. **Page line verification** (Computer): Rejects proposed lines that lack a valid fact ID, repeat existing content, add nothing new or exceed 45 words.

   The other lines of the same answer are kept. The check proves that a source exists and that it is a real fact of this page. It cannot prove that the sentence sums it up well, so the sources stay visible.

   A page is limited to 800 words for a person or an area, and 2,000 for the owner. The oldest lines move to “Earlier” first.

6. **Stored page file** (Stored on your computer): Saves the page as a local text file where each line stores the IDs of its supporting facts.

   The file can be opened with any text editor. When Life shows a page, it also shows facts that are newer than the page, because the page itself waits for the night.

   When the owner deletes a fact, Life stops showing the lines that rest on it at once. They leave the file in the next nightly run. See [Deletion and correction](deletion.md).

7. **Situation evidence collection** (Computer): Gathers 30 days of episodes, 10 days of facts and the page, skipping model calls when the fingerprint matches.

   A situation exists for the owner, for each person with a page, for an organization in the owner's directory, and for a project that is underway. The days are counted back from the newest episode, so a person who was last seen in spring still has a useful text.

   Code makes a fingerprint of the evidence. If it is the same as last time, the present text stays and no model is called. Facts that the owner called wrong are included with the owner's words, so that the mistake is not repeated.

8. **Situation generation** (Outside service): Writes a short current summary from recent evidence with source citations; the owner's summary can reuse today's valid parts.

   Starting from current evidence prevents old mistakes from being copied forward. For the owner's own summary, Life can show earlier wording from today and keep parts whose evidence still holds. The model names a source for each part, and can link to the people and matters it was shown.

9. **Situation part verification** (Computer): Drops any part without a valid source, with a quote not found in it, or with a number its source does not contain.

   Quotes of 12 characters or more must appear word for word. Numbers of three digits or more must be in the cited source, because a wrong amount or year does the most harm. Images and web addresses are not accepted either.

   If no part passes, the last good text stays. If the owner deletes something while the model is writing, the new text is thrown away.

10. **Read-time situation filter** (Computer): Filters out sections whose cited sources were deleted or reassigned each time the situation is read.

   The check is repeated each time the text is read. If a cited episode was deleted, or turns out to concern another person, that part disappears immediately, without waiting for a new text. See [Question answering](answer.md).

## Other paths

- **Personal add-ons** (Stored on your computer): Enables optional personal sections and texts (About me, Relationships, Personas, Histories), all off by default.

   “About me” adds the owner's views and health. “Relationships” adds a section about what is between the owner and a close person. “Personas” and “Histories” write separate texts about how a person is and how things developed over the months.

   Turning an add-on off hides its text and deletes nothing.

- **Owner page edits** (You): Detects manual edits or conversational corrections and stores them so rewrites preserve them.

   Life recognizes the owner's changes by comparing the file with what it had generated. Each change is stored as a correction, so it survives every later rewriting.

   The owner can also say it in a conversation. “That is wrong” removes a fact from everywhere. “That is over” moves it to history. The page follows in the next nightly run. See [Deletion and correction](deletion.md).

Privacy and security: [Memory processing pipeline](../../how-its-built/memory/a-day-becomes-memory.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
