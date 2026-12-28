# Writing Life's docs

Reference: the rules every page in this repository follows. Read them before you write or edit one.

1. Each page has one job, and its first line names it: tutorial, how-to, reference or explanation. User how-tos live
   in `docs/use/`; everything else in `docs/` is reference or explanation for developers.
2. In the README and `docs/`, user docs speak to the reader as "you" and reference docs say "the owner"; no page says
   "he". AGENTS.md and `.claude/rules/` are exempt.
3. Show before telling. A command, a screenshot or a short transcript comes first; the sentence about it after.
4. Say what is optional, and what it costs in money, time or access, where you first mention it.
5. Internal terms (unit, episode, status snapshot, observation) belong in reference docs. A user page says what the reader sees.
6. Lists are for parallel items: steps, options, files. Explanations go in prose, with sentences of different lengths.
7. No bolded lead-in on every bullet, no emoji in headings, no "Features" list of adjectives. Bold is for the names of
   buttons, menus and settings the reader sees on screen, always and only.
8. Avoid seamless, robust, powerful, effortless, and "not just X but Y". Say what the thing does.
9. State a limit plainly, once, where it applies. Don't apologise for it and don't repeat it.
10. No closing paragraph that restates the section. End on the next step or a link.
11. One fact, one place. When a fact moves, delete the old copy and link to the new one. The README links to how-tos;
    it does not repeat their steps.

The public site (`hostedbyme.app/docs`) is `docs-site/`: Markdown pages in `src/content/docs/`, their order in
`sidebar.json`. These rules hold there too, and every page about a feature ends with a **Privacy and security** card.
The pages are the one description of how Life works: edit them directly. Only `reference/mcp-tools.md` and
`reference/plugin-api.md` are generated, by `bun scripts/generate-reference.ts` from the code.
After a change lands on main, `docs-site/publish.sh` builds main and puts it online.

Each page lists the code it describes under `code:` in its front matter (paths or globs; only the Markdown version of the page shows them).
`bun docs-site/scripts/docs-drift.ts <commit>` lists the pages whose code changed since that commit, the changed files no
page lists, and the listed files that no longer exist. A nightly job uses it to correct the pages.

## Wording on the public site

The owner's rules of 28 December 2026, for every page and diagram:

1. Straight to the point. Nothing written to sound smart: no wordplay, teaser, riddle, story, metaphor or dramatic short line.
2. A title names the feature or the process, in 1 to 5 words.
3. A description is a plain statement of what the page covers, never a question.
4. The first sentence says what goes in, what happens and what comes out.
5. A label names a component, a step or a type of data.
6. Say what kind of data it is (request, plan, promise, information, noise) instead of following a made-up person's evening. An example
   appears only where the rule is unclear without it: one line, no characters.
7. A technical term is right when it is the most accurate word. Explain it once if a reader may not know it.
8. Say what the code does today, with its real number, default and limit. Never describe a plan. Check each claim in the code first.
9. Name the thing that acts: "The voice server deletes the audio", not "The audio goes away".

| Write | Not |
| --- | --- |
| Speaker identification | Voices get names |
| Transcription fast track | Live path |
| Transcripts from voice | What was said |
| Converts one day of messages and recordings into stored facts. | How does a day become memory? |
| A request with a time becomes a matter. | Mia asks Tom to bring the keys at eight. |
| Removes a message that arrived twice. | Handles messages. |
| runs, is stored in, calls, checks, controls | lives in, talks to, keeps an eye on, in charge of, asleep, brain, heart, journey |

### One word per concept

[The glossary](glossary.md) holds every concept. These are the ones most often mixed up in the public docs:

| Write | Meaning | Not |
| --- | --- | --- |
| host | Life's main program on the owner's computer | backend, brain, Mac (unless only Mac) |
| voice server | the separate program that stores recordings | lifelog, voice backend |
| push relay, web relay, iroh relay | three different services | relay alone |
| source | an app, account or device that Life reads | integration, feed |
| unit | one conversation, thread or note on one day | chunk, document |
| episode | units that belong together in a day | session |
| observation, or fact | one extracted statement with its quote | insight, memory |
| page, situation | a cited page; a short current summary | profile, summary alone |
| matter | something open for the owner | case, topic, task |
| to-do item | an entry in Apple Reminders or Google Tasks | task |
| owner request | a question, draft or approval that waits for the owner | ask, needs-owner; card only for how it looks on the screen |
| approved send | sending a draft after the owner's yes | auto-send |
| standing instruction | a lasting rule from the owner | preference, rule alone |
| registered agent | an agent the owner added | bot, desk |
| assignment, turn | work given to an agent; one run of it | job, task |
| Ask Life session | the agent that answers the owner | main session, desk |
| paired assistant | an outside assistant allowed to use Life | client |
| tool | a named operation that the host offers | endpoint, API |
| bridge | a program that connects one messaging network | connector |

Next: the [docs index](README.md).
