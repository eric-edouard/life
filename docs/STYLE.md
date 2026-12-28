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

Next: the [docs index](README.md).
