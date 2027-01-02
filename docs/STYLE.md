# Writing Life's docs

Reference: the writing style guide for every doc page in this repository and on the public site (`hostedbyme.app/docs`, built from `docs-site/`). Modelled on the editorial craft of Claude documentation (`claude.com/docs`) and T3 Code documentation (`docs/user/`), while preserving Life's accuracy, terminology, and privacy invariants.

## Voice and tone

- **Speak directly to the reader.** User docs (`docs-site/` outside `reference/how-it-works/`, `docs/use/`, `README.md`) address the reader as **you**. Internal reference and step-by-step architecture docs (`docs-site/src/content/docs/reference/`, `docs/` developer pages) use **the owner**. Never use "he" or a gendered pronoun for the user.
- **Warm competence, zero fluff.** Write like a clear, candid engineer walking a smart user through a real tool. Avoid stiff or telegraphic fragments ("Setup asks for permissions, each one yours to skip"), and avoid marketing copy, wordplay, teasers, riddles, metaphors, or dramatic one-liners.
- **Active voice with named actors.** Name what performs the action: "The voice server deletes the audio", not "The audio goes away". "Life checks your permissions before starting", not "Permissions are checked".
- **No filler, hype, or em-dash spam.** Cut *seamless, robust, powerful, effortless, simply, just, easily, unlock, leverage, magic, smart, brain, heart, engine, journey*, and *"not just X, but Y"*. Avoid em-dashes: use periods, commas, colons, or parentheses instead (like Claude's docs). Say what the thing actually does.
- **State limits plainly, once, where they apply.** Don't apologize for a limit and don't repeat it across sections. State real numbers, defaults, timeouts, and platform differences right where the reader meets them.
- **Say what the code does today.** Check every claim against the code before writing it. Never describe a plan or an unshipped feature.

## Page structure

Every page has one clear job (getting started, how-to, concept/architecture, or reference) and guides the reader in the order they meet decisions or steps.

1. **Frontmatter (`docs-site/`):** Keep `title` (1–5 words, naming the feature or process), `description` (one plain sentence stating what the page covers, never a question), and `code:` (the exact repo paths or globs this page describes).
2. **Opening orientation (1–2 short paragraphs):** Immediately tell the reader what this feature or mechanism does, what goes in and what comes out, and who it's for or what it requires. Never open with a cryptic fragment or jump straight into step 1 without context.
3. **Decision-oriented headings:** Name sections with concrete actions or nouns in the order the reader needs them (`## Requirements`, `## Install`, `## Choose where ...`, `## Manage or revoke access`, `## Limits and edge cases`, `## Troubleshooting`). Keep headings crisp and scannable; no emoji in headings.
4. **Short paragraphs with natural rhythm:** Keep paragraphs to 2–4 sentences, one idea per paragraph, with varied sentence lengths.
5. **Show before telling:** Put a command, UI path, or concrete example first, followed by the short sentence explaining what it does.
6. **One fact, one place:** When a topic belongs to another page, state the one-sentence summary and link to that page instead of repeating its steps.
7. **Privacy and security card (feature pages on `docs-site/`):** Every user-facing feature page ends its body with `## Privacy and security` using the exact 6-field unbolded list required by `docs-site/src/life-markdown.ts` (see [Blume and site invariants](#blume-and-site-invariants)).
8. **Purposeful `## Next steps` (user and how-to pages only):** End user and how-to pages that have real follow-up actions with a compact `## Next steps` bullet list (2–4 links, each followed by `: short description`). Do **not** slap mechanical `## Next steps` onto reference specs (`reference/how-it-works/*.md`) when the only link is back to the parent index: use a compact `See also:` line or inline links instead. Never add a closing paragraph that restates the page.

## Scannability and formatting

Mirror the visual rhythm of Claude docs and T3 Code docs so readers can scan a page in five seconds and still read every detail comfortably:

- **UI paths use `→` in bold:** Write **Settings → Privacy → Data sources** and **Settings → AI usage → Agent AI**, never comma-separated **Settings**, **Privacy**, **Data sources**. Bold is for UI labels, buttons, menus, and settings, plus scannable lead-in labels on option/behavior lists.
- **Bold lead-in labels on option and behavior lists:** Use `- **Label**: explanation` when listing parallel choices, modes, platforms, or edge cases where the reader scans for their specific case (for example, `- **Desktop host**: ...`, `- **Token refresh**: ...`, `- **Editing a message**: ...`). Do **not** force bold lead-ins onto plain narrative bullets or simple flat inventories.
- **Tables for matrices and comparisons:** Use compact Markdown tables (2–4 columns) for permissions, limits, modes, platform differences, event types, and command cheat sheets. Keep cell text short and parallel.
- **Numbered lists for sequential procedures:** Use `1.`, `2.`, `3.` whenever order matters. Keep each step to one clear action and its immediate result.
- **Blockquote callouts only for real prerequisites and sharp caveats:** In `.md` pages, use plain blockquotes with a bold prefix (`> **Note:** ...`, `> **Tip:** ...`, or `> **Warning:** ...`) sparingly, only for prerequisites, side-paths, or real risks. Never wrap ordinary 1-sentence prose in `> **Note:**`. Never use GitHub alert syntax (`> [!NOTE]`) or `:::` directives in `.md` files (Blume `--strict` rejects them in `.md`).
- **Preserve execution-location tags in `reference/how-it-works/`:** Keep `(Computer)`, `(Phone)`, `(Outside service)`, `(Stored on your computer)`, `(You)`, `(Pendant)`, and `(Voice server)` on steps and break multi-sentence steps into short 2–4 sentence sub-paragraphs.
- **Examples:** Use a concrete one-line example only where a rule would otherwise be unclear. Never invent recurring fictional characters ("Mia asks Tom...") or use real personal data.

## Before and after examples

| Avoid | Write |
| --- | --- |
| Open **Settings**, **Privacy**, **Data sources** and turn off a source. | Open **Settings → Privacy → Data sources** and turn off the source. |
| Setup asks for the macOS permissions Life uses, each one yours to skip. | Setup walks you through each macOS permission Life can use. Every permission is optional: if you skip one, only the features that depend on it stay off. |
| Voices get names | Speaker identification |
| How does a day become memory? | Converts one day of messages and recordings into stored facts. |
| Mia asks Tom to bring the keys at eight. | A request with a time becomes a matter. |
| Handles messages. | Removes a message that arrived twice. |
| lives in, talks to, keeps an eye on, in charge of, asleep, brain, heart, journey | runs, is stored in, calls, checks, controls |
| Next: [Install on iPhone](install-on-iphone.md) or [Install on Android](install-on-android.md). | `## Next steps` with `- [Install on iPhone](install-on-iphone.md): pair your iPhone and enable notifications` |

## One word per concept

[The glossary](glossary.md) holds every concept. Use these exact terms consistently across public and internal docs:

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

Internal terms (`unit`, `episode`, `status snapshot`, `observation`) belong in reference and `how-its-built/` docs. User how-to pages describe what the reader sees on screen.

## Blume and site invariants

The public site (`hostedbyme.app/docs`) is built from `docs-site/` with `bun run build` (`bun scripts/generate-reference.ts --check && blume validate --strict && blume build && bun src/life-markdown.ts`).

- **Generated reference pages:** Only `reference/mcp-tools.md` and `reference/plugin-api.md` are generated by `bun scripts/generate-reference.ts`. Edit every other page directly.
- **Privacy and security card parser:** `docs-site/src/life-markdown.ts` converts `## Privacy and security` into `<dl class="privacy-card">` and asserts **exact 6 unbolded `Label: body` bullets**:
  ```markdown
  ## Privacy and security

  - Reads: ...
  - Stored: ...
  - Leaves your computer: ...
  - Who approves: ...
  - Turn it off: ...
  - Limits: ...
  ```
  Never bold the 6 field labels (`Reads:`, `Stored:`, etc.) and never add or remove a bullet under `## Privacy and security`.
- **Visual markers:** Preserve `<!-- visual: <name> -->` comments verbatim; `life-markdown.ts` expands them into figures and accessible text.
- **Code tracking:** Preserve and maintain the `code:` frontmatter list on every page (except `index.md`, `reference/mcp-tools.md`, and `reference/plugin-api.md`). `bun docs-site/scripts/docs-drift.ts <commit>` uses it for nightly drift detection.
- **No personal traces:** Never include real names, emails, phone numbers, local paths, or secrets; `docs-site/scripts/scan-site.ts` blocks publishing if any appear.
- **Style judging:** Use [DOCS_STYLE_JUDGE.md](DOCS_STYLE_JUDGE.md) for independent review of new or substantially updated pages.

## Next steps

- [Docs style judge prompt](DOCS_STYLE_JUDGE.md): independent rubric for grading pages against this guide and the Claude/T3 docs bar
- [Glossary](glossary.md): canonical definitions for every Life concept
- [Docs index](README.md): map of internal developer docs in `docs/`
