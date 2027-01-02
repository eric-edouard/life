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

Life builds two kinds of cited summaries from stored facts and episodes: lasting **pages** for the owner, important people, and life areas, and short current **situations** for the owner, people, organizations, and active projects. Every generated line or section must cite valid sources checked in code.

To prevent drift across rewrites, pages preserve unchanged lines verbatim and apply targeted edits only for new or changed facts. Situations are generated fresh from recent evidence (the owner's own situation can reuse earlier same-day sections whose evidence still holds), and code drops any line or section lacking a verified source.

Pages update only during the nightly run and pause when AI subscription allowance is nearly exhausted; situations update every 30 minutes. Neither calls a model when inputs have not changed. Personal add-ons (views and health, relationships, personas, and histories) are off by default.

## Steps

1. **Changed facts input** (Local storage): Supplies facts of importance `2` or `3` (on a 1–3 scale) added, replaced, or corrected since the last page update.

   Conditional statements—such as “if the flat is free, we move”—are excluded. See [Fact extraction](facts.md).

2. **Page assignment** (Computer): Decides which people and areas receive a page and assigns every fact to exactly one page.

   The owner and every life area get a page. A person gets a page when the owner is in regular contact with them or used to be, measured over up to 3 years of contact; people in the owner's directory receive a page until classified.

   Each fact routes to one page—first to the single person it concerns, else to its project's area, else to the owner's page—preventing duplicate copies from drifting out of sync. A page that no longer qualifies is removed from the folder while its underlying facts and prior versions remain in local history. See [Identity matching](identity.md).

3. **Changed page selection** (Computer): Applies deterministic aging rules, records manual owner edits, and skips pages with no changed facts.

   Before any model call, code moves aged lines into the **Earlier** section—after 21 days for **Now**, 60 days for health, and 1 year for a relationship—along with lines whose supporting fact was replaced. Lines whose facts were all deleted are removed. Any manual edits the owner made to the page file are captured before regeneration runs.

4. **Model page edits** (Outside service): Proposes targeted additions, completions, or rewrites for changed facts while leaving untouched lines verbatim.

   Running on the owner's chosen AI provider, the model receives the current page lines and new facts and returns only the required edits, so accurate lines keep their wording for months. The opening section populated from the owner's directory is never edited by the model.

5. **Page line verification** (Computer): Rejects proposed lines missing a valid fact ID, repeating existing text, adding nothing new, or exceeding 45 words.

   Valid lines from the same response are kept. Verification proves that each cited fact exists and belongs to that page—not that the wording summarizes it flawlessly—so citations remain visible. Pages are capped at 800 words for a person or area and 2,000 words for the owner, moving the oldest lines to **Earlier** first.

6. **Stored page file** (Local storage): Saves each page as a plain local text file with supporting fact IDs attached to every line.

   Any text editor can open the file. When displaying a page, Life also shows facts newer than the last nightly update. Deleting a fact hides dependent lines immediately and removes them from the file on the next nightly run. See [Deletion and correction](deletion.md).

7. **Situation evidence collection** (Computer): Gathers 30 days of episodes, 10 days of facts, and the page, skipping the model call when the evidence fingerprint is unchanged.

   Situations are built for the owner, every person with a page, organizations in the owner's directory, and active projects. The 30-day and 10-day windows count backward from the newest episode so someone last seen months ago still has a useful summary. Facts the owner flagged as wrong are included alongside the owner's correction so the model does not repeat the mistake.

8. **Situation generation** (Outside service): Writes a short current summary from recent evidence with source citations and links to provided people and matters.

   Regenerating from current evidence prevents stale errors from propagating. For the owner's own summary, Life may pass earlier same-day text so sections whose evidence still holds can be reused.

9. **Situation part verification** (Computer): Drops any section lacking a valid source, containing a quote not found verbatim, or including a number absent from its cited source.

   Quotes of 12 or more characters must match word for word, and numbers of 3 or more digits must appear in the cited source. Images and web URLs are rejected. If no section passes, the previous good situation remains; if the owner deletes something while generation is in flight, the new output is discarded.

10. **Read-time situation filter** (Computer): Re-checks citations on every read and hides any section whose cited episode was deleted or reassigned to another person.

    Deleted or reassigned sources disappear immediately without waiting for the next generation cycle. See [Question answering](answer.md).

## Other paths

- **Personal add-ons** (Local storage): Enables optional personal sections and texts—**About me** (views and health), **Relationships** (dynamics with a close person), **Personas**, and **Histories** (multi-month arcs)—all off by default.

  Turning an add-on off hides its text without deleting anything.

- **Owner page edits** (Owner): Detects manual file edits and conversational corrections and saves them as corrections preserved across rewrites.

  Life compares the page file against its last generated output to capture manual edits. In conversation, saying “That is wrong” removes a fact everywhere and “That is over” moves it to history; the page updates on the next nightly run. See [Deletion and correction](deletion.md).

## Next steps

- [Memory processing pipeline](../../how-its-built/memory/a-day-becomes-memory.md#privacy-and-security): privacy and security details for pages and situations
- [How it works](../how-it-works.md): overview of every subsystem in Life
