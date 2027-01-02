---
paths:
  - "prompts/**"
  - "apps/server/src/models/**"
---

# Prompts and model calls

Moved from the root `AGENTS.md`. `apps/server/src/models/prompt-parts.test.ts` checks the pronoun rule; `scripts/gates/imports.test.ts` lists every model-calling file.

- **A new or bumped prompt updates the catalog** (`CATALOG` in `scripts/gen/prompts-doc.ts`, then `bun scripts/gen/prompts-doc.ts`
  rewrites `docs/prompts.md`); `scripts/gen/prompts-doc.test.ts` fails on a prompt with no entry, a name the code writes with
  no file, a latest version no code names, or a stale page.

- **An edit is a new version file**, never a change to a recorded one: `prompts/versions.json` freezes each file by its
  sha256 with `rechecked` (the cases re-run and their result, or `none: <why>`). A stage with cases has its script in
  `SUITES` (`scripts/evals/prompt-versions.ts`, by stage name, so a new version keeps it) and never records `none`. The old
  file goes once nothing names it. `scripts/evals/prompt-versions.test.ts` checks; `memory-matter-*` is its one counted
  exception until the matters rebuild lands.

- **Tuning a prompt against its cases** uses `/claude-api hillclimb`.

- **Prompts and what they write name the owner, never a pronoun** (his words): a prompt says `{{owner}}`, which
  `promptText` fills with `readOwnerName` (`models/prompt-parts.ts`, from `truth/`), and states the rule first; never he, him, his,
  she, her or "the owner" for him (`prompt-parts.test.ts` checks). A reading written for his own screen (the situations: a person's, a
  project's, a matter's) addresses him as "you" (his answer), its prompt still saying `{{owner}}`; every other stored line keeps his name. Anyone else is named in a prompt's own words by their name or who they
  are to him, never by a family word from his notes or a ref's id (the same shared rule, his pass). Memory is written in his `memoryLanguage` (`{{language}}`);
  quotes stay as said, topic tags English. A label digested with stored work (`him` in the persona and style inputs) changes
  with its prompt's next version.

- **Agents' standing texts** (agent service briefs: `prompts/agent-service-brief.vN.md`, `main-session.vN.md`, the worker's brief, first turns, openings, the steer, spending-stop and move lines, the carried exchanges) are not a model call's prompt: they go through `briefText` (`models/prompt-parts.ts`), no owner rule, the parts the caller picks on, each `{{slot}}` filled. They name `{{owner}}`, never a pronoun; the two whole briefs open with who `{{owner}}` is. No instruction to a model or agent is written in code (`scripts/gates/prompt-source-contracts.test.ts`).

- **Model calls go through the provider the owner chose**: his subscriptions, or OpenRouter with his key. Use only explicit no-retention hosts when listed. Otherwise OpenRouter requires his app tap accepting that exact model for memory and agents. Only Flash has fixed hosts when the catalog is unavailable. Never switch providers. The bench uses the same providers, on a copy of the data.
  (`docs/operations.md`, "Model engines"). One model runs on the Mac instead of a provider: photo descriptions, Qwen3.5-9B
  under llama.cpp (`models/describer.ts`, through `askOnce` and `models/providers/local-photo.ts`), his decision. The image never leaves the Mac; the description
  then reaches his provider inside the photo lines like the rest of the line. Real-time arrivals (mail, chat, voice)
  go through the single-stage Attention observer (`memory/observer/matter-observer.ts`) on his
  chosen provider.
  Messaging's calls run on it too: a chat's style (`memory-chat-style`), a message translated before he sends it (`messaging-translate`, on the main session's own model: `mainSessionLlm`, his ask of 23 Dec 2026), the messages he received in a language he doesn't read (`messaging-translate-received`, the same model behind `spendGuard`, by the watcher's own worker, never an agent) and his chat filters (`messaging-chat-filters`, the fast model, at most 20 calls an hour behind `spendGuard`); each sees words only, no tools.

- A chat's style keeps its existing model call.

- Codex runs from Life’s verified optional installation and memory uses its own `CODEX_HOME` (`docs/operations.md`).
