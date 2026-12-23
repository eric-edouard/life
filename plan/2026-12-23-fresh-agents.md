# Life's agents start fresh [DRAFTING]

Created: 2026-12-23
Updated: 2026-12-23
Branch: life/fresh-agents
Thread: f9a31fcb-7026-40fe-b326-394a104fe3f7

## Objective

The owner's ruling of 23 Dec 2026, which fully reverses his "intelligence parity with personal T3" of 18 Dec 2026: "I'm okay to
completely reverse that entirely. So you know that's my new ruling. I want life users to be fresh, fresh context, only what they
need from life." And: "we just want to use those providers as providers and then any data we want to link we link it ourselves".

A provider gives the model, its sign-in, its compaction and its built-in tools. Life gives everything else: its brief, its tools,
its memory. An agent of Life's reads none of a person's own provider setup, on any provider, so it behaves the same on each.

## What was measured (23 Dec 2026)

- One Claude session as Life starts it now: 299 tools (268 from 10 claude.ai connectors), 100 skills, the person's global
  instruction file. The same with `settingSources: []`, `strictMcpConfig`, `ENABLE_CLAUDEAI_MCP_SERVERS=false` and
  `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`: 31 tools, no server, only Claude's bundled skills, no instruction file, no auto memory;
  sign-in intact. First request on the small model: 46k tokens before, 34k after.
- A restart of the main session's process announces the connector tools again: about 8,000 tokens, about 14 times before one
  compaction, some 40% of the conversation's growth.
- 77 agent sessions in 15 days: 4 skill loads, 13 calls to the mail and calendar connectors, 152 tool searches.
- Codex reads the global `AGENTS.md` of its home whatever the flags (`project_doc_max_bytes=0` included). With a home of its own
  it does not. Skills of `~/.agents/skills` are still listed there unless `skills.include_instructions=false`.
- Pi has `--no-skills` and `--no-context-files` beside `--no-extensions`.

## Approach

One host-held T3 setting already keeps a person's hooks and plugins out on every driver (`personalHooksAndPlugins: false`, patch
0006), and Life refuses an instance that does not report it (`personalConfigOff`). Widen that one setting to all personal
configuration and rename it `personalConfig`. No second switch, no list of exceptions.

1. **Claude:** the four switches above, from the setting. They replace turning plugins off by name. T3's own hooks and
   `mcpServers` are SDK options, so they stay.
2. **Codex:** Life's own Codex home for the primary instance (patch 0009, `LIFE_CODEX_PRIMARY_HOME`), always, not only when
   linked; the person signs in to it once through Life's setup, which exists. Per thread: `features.apps`, `features.plugins` and
   `features.memories` false, `skills.include_instructions` false. An instance still on a personal home does not report
   `personalConfigOff`, so Life refuses it with the sign-in as the way out.
3. **Pi:** add the two flags, and keep a person's own MCP file out.
4. **Life's two skills** (`web-automation`, `frontend-design`): stop copying them into a person's home. The brief and
   `create_web_page_draft` name the bundled file by path. Delete `default-skills.ts` and its state. Copies already in a home are
   the person's now: left alone.
5. **Work in a repository:** the brief says to read that repository's own `AGENTS.md` first, since no provider loads it now.
6. **Linking a service** (Drive, analytics): not built. When one is asked for, Life holds the link and gives it to every provider
   through T3's `mcpServers`, as it gives its own tools.

The main session's conversation is kept: what it already read of the personal files leaves at its next compaction.

## What could go wrong, and the check

- A provider still loads something personal: a test per driver starts the real CLI in a home holding a made-up instruction
  file, skill, plugin and MCP server, and finds none of them; and still finds T3's servers and hooks.
- An agent loses something it needs: on the live Mac, one real turn each for a mail question, a web page, a browser step and a
  file, read-only, before and after.
- A person's sign-in is lost: Claude's is by account, not by settings; Codex is refused with its sign-in step, never silently.
- Windows: same T3 code; the tests run on the Windows job. A live Windows turn stays unproven until a pilot runs one.

## Recovery

One setting and one environment value: reverting the PR restores today's behaviour. No stored data changes.

## Milestones

- [ ] Plan cleared by an independent review · F0
- [ ] Claude, Codex and Pi load no personal configuration · F1
- [ ] Life's skills read from its own bundle, the brief and rules updated · F2
- [ ] Independent PR review, landed · F3
- [ ] Live turns checked, tokens compared · F4
