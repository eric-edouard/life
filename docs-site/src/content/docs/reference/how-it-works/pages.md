---
title: "Pages and situations"
description: "Writes lasting pages and short current summaries from stored facts. Code checks the sources for each generated line or section."
---

Writes lasting pages and short current summaries from stored facts. Code checks the sources for each generated line or section.

The owner gets a page about each important person and each area of life, and a short text about the current state of a person, an organization or a project. Each generated line or section cites the facts or events behind it.

A summary that is rewritten again and again slowly moves away from the truth. Life prevents this in two ways. A page keeps its existing lines word for word, and the model may only propose changes for new facts. A situation is written from current evidence; for the owner's own summary, Life can show earlier wording from today and keep parts whose evidence still holds. In both cases, code drops any line or section that names no valid source.

Pages are written only in the nightly run. Situations are updated every half hour. When nothing changed, no model is called. When the AI subscription's allowance is nearly used, the pages wait.

The personal add-ons (views and health, relationships, personas, histories) are off by default.

[Open this mechanism on the interactive map](https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Apages).

## Steps

1. **New facts** (Stored on your computer): Provides the facts that were added, replaced or corrected since the page was last written.

   A page uses facts of importance 2 or 3, on a scale of 1 to 3. A conditional statement, such as “if the flat is free, we move”, is not used. See [From a day to cited facts](facts.md).

2. **One page for each fact** (Computer): Decides which person or area has a page, and gives each fact exactly one page.

   The owner has a page, and so does each area of life. A person has one if the owner is in regular contact with them, or used to be. Code measures this from up to 3 years of contact. People in the owner's directory have a page until this is known.

   A fact about one person goes to that person's page. Otherwise it goes to the area of its project, then to the owner's page. This avoids writing the same thing on several pages, where one copy would become outdated.

   A page that no longer qualifies is removed from the folder. The facts stay, and the page's earlier versions stay in the local history. See [Who is who](identity.md).

3. **Selection of changed pages** (Computer): Compares each page with its facts. A page with no new or changed fact is not sent to a model.

   Before anything is written, code moves old lines to the section “Earlier”: after 21 days for “Now”, 60 days for health, and a year for a relationship. Lines whose fact was replaced also go there. Lines whose facts were all removed disappear. None of this needs a model.

   Edits that the owner made in the file are recorded at this moment, before the page can change.

4. **Proposed page lines** (Outside service): A model may add a line, mark one as done, or rewrite a line whose facts changed. It cannot touch the others.

   The model runs at the AI provider the owner chose. It receives the current lines and the new facts, and returns only changes. A line that is still right therefore keeps its exact words for months.

   The first section of a page, with the details the owner entered about a person, comes from the owner's directory. The model never edits it.

5. **Check of each line** (Computer): Code refuses a line that names no known fact, brings nothing new, repeats another line or has more than 45 words.

   The other lines of the same answer are kept. The check proves that a source exists and that it is a real fact of this page. It cannot prove that the sentence sums it up well, so the sources stay visible.

   A page is limited to 800 words for a person or an area, and 2,000 for the owner. The oldest lines move to “Earlier” first.

6. **The page** (Stored on your computer): A text file on the owner's computer. Each line carries the identifiers of the facts it was written from.

   The file can be opened with any text editor. When Life shows a page, it also shows facts that are newer than the page, because the page itself waits for the night.

   When the owner deletes a fact, Life stops showing the lines that rest on it at once. They leave the file in the next nightly run. See [Deletion and correction](deletion.md).

7. **Evidence for a situation** (Computer): Collects 30 days of episodes, the facts of the newest 10 days and the page. The same evidence means no new text.

   A situation exists for the owner, for each person with a page, for an organization in the owner's directory, and for a project that is underway. The days are counted back from the newest episode, so a person who was last seen in spring still has a useful text.

   Code makes a fingerprint of the evidence. If it is the same as last time, the present text stays and no model is called. Facts that the owner called wrong are included with the owner's words, so that the mistake is not repeated.

8. **Text of the situation** (Outside service): Writes what is true now from current evidence. For the owner's summary, it can keep earlier parts from today.

   Starting from current evidence prevents old mistakes from being copied forward. For the owner's own summary, Life can show earlier wording from today and keep parts whose evidence still holds. The model names a source for each part, and can link to the people and matters it was shown.

9. **Check of each part** (Computer): Removes a part without a valid source, with a quote that cannot be found, or with a number its source does not contain.

   Quotes of 12 characters or more must appear word for word. Numbers of three digits or more must be in the cited source, because a wrong amount or year does the most harm. Images and web addresses are not accepted either.

   If no part passes, the last good text stays. If the owner deletes something while the model is writing, the new text is thrown away.

10. **Situation in use** (Computer): Shows only the parts whose sources still exist. Life also reads the owner's situation before it answers a request.

   The check is repeated each time the text is read. If a cited episode was deleted, or turns out to concern another person, that part disappears immediately, without waiting for a new text. See [From a question to an answer](answer.md).

## Other paths

- **Personal add-ons** (Stored on your computer): Optional sections and texts of a more personal kind. All are off until the owner turns them on.

   “About me” adds the owner's views and health. “Relationships” adds a section about what is between the owner and a close person. “Personas” and “Histories” write separate texts about how a person is and how things developed over the months.

   Turning an add-on off hides its text and deletes nothing.

- **The owner's edits** (You): A line the owner writes is kept. A generated line the owner removes does not come back on that page.

   Life recognizes the owner's changes by comparing the file with what it had generated. Each change is stored as a correction, so it survives every later rewriting.

   The owner can also say it in a conversation. “That is wrong” removes a fact from everywhere. “That is over” moves it to history. The page follows in the next nightly run. See [Deletion and correction](deletion.md).

Privacy and security: [A day becomes memory](../../how-its-built/memory/a-day-becomes-memory.md#privacy-and-security).

Next: [How it works and maps](../how-it-works-and-maps.md).
