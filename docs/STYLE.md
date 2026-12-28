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
`bun scripts/generate-reference.ts` writes the reference pages from the code and the floorplan: edit those, not the pages.
After a change lands on main, `docs-site/publish.sh` builds main and puts it online.

## Wording on the public site

The owner's rules of 28 December 2026, for every page, diagram and mechanism page (`floorplan/how/`):

1. Straight to the point. Nothing written to sound smart: no wordplay, no teaser, no riddle, no story, no dramatic short line.
2. A title names the feature or the process: "Speaker identification", not "Voices get names".
3. A description is a plain statement of what the page covers, never a question.
4. The first sentence says what goes in, what happens and what comes out.
5. A label names a component, a step or a type of data: "Transcription fast track", not "Live path".
6. Say what kind of data it is (request, plan, promise, information, noise) instead of following a made-up person's evening. An example
   appears only where the rule is unclear without it: one line, no characters.
7. A technical term is right when it is the most accurate word. Explain it once if a reader may not know it.

Next: the [docs index](README.md).
