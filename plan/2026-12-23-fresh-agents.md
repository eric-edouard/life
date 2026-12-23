# Life's agents start fresh [IMPLEMENTING]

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
configuration and rename it `personalConfig`, once, in T3's patch and Life together. Amended after the independent plan review of
37a0411902 (blocked on four points, each taken below).

**First PR: Claude, the provider every agent runs on now.**

1. `settingSources: []` and `strictMcpConfig: true` from the setting; `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in `t3LaunchOf`. They
   replace turning hooks and plugins off by name. T3's hooks and `mcpServers` are SDK options, so they stay.
2. T3 reads the settings files itself too (`readSettingsSnapshot`): with the setting off it reads none.
3. Life depended on the person's own `autoCompactWindow` (400,000). Life holds that window itself, at today's value: this keeps
   behaviour, it adds no compaction rule.
4. Life's two skills (`web-automation`, `frontend-design`): named by their bundled path, built when the app runs, never copied into
   a person's home. Delete `default-skills.ts` and its state; copies already in a home are the person's now.
5. The two briefs stop telling an agent to install a skill for later sessions. This bumps their versions: the owner's yes first.

**Second PR: Codex, in a home of Life's own. Third: Pi, by its flags.**

6. Codex: Life's home always, the shared home of added accounts too, by one resolver that usage reads as well.
   `personalConfigOff` is worked out from the resolved home, never a constant. `features.apps` and `features.plugins` false,
   `skills.include_instructions` false, `project_doc_max_bytes` 0. What linking a Mac's Codex needed goes (`codex-linked`,
   `linkedCodexHome`, the link commands); voice's fallback home is decided there. Codex threads restart from a handoff.
7. Pi: flags on the person's existing Pi sign-in and model list, no home of Life's own and no second sign-in (decided 23 Dec
   2026): Pi has a flag for each thing to keep out, nobody has a Pi agent set up now, and its last session was on 22 November.
   `--no-skills --no-prompt-templates --no-context-files --no-approve`, an empty `--system-prompt` and
   `--append-system-prompt` (the home's `SYSTEM.md` and `APPEND_SYSTEM.md` load whatever the other flags), and `--no-mcp`,
   with T3's extension bringing Pi's MCP support, on an empty file config, for the settings' servers. Pi's `settings.json` and
   `models.json` are still read.

**Not built:** linking a service (Drive, analytics). When one is asked for, Life holds the link and gives it to every provider
through T3's `mcpServers`, as it gives its own tools.

The person's global file also held facts Life's brief lacks (which account serves what, which browser profile, where secrets are).
They are his: he picks which become standing instructions of Life's.

The main session's Claude conversation is kept: what it already read of the personal files leaves at its next compaction.

## What could go wrong, and the check

- A provider still loads something personal: a test starts the real CLI on a home holding a made-up instruction file, skill, plugin
  and MCP server, and finds none; and still finds T3's servers and hooks. It must not pass by being skipped.
- The conversation grows past today's window: the threshold T3 reports on the live main session stays 367,000.
- An agent loses something it needs: on the live Mac one real, read-only turn each for mail, a web page, a browser step and a file.
- Windows: the new test joins the manual Windows job; Pi there and a live Windows turn stay unproven until a pilot runs one.

## Recovery

Reverting restores today's behaviour, and Codex threads hand off once more. No stored data changes.

## Milestones

- [x] Plan reviewed independently, its blockers taken · F0
- [ ] Claude loads no personal configuration, its window held by Life · F1
- [ ] Life's skills read from its own bundle, briefs, rules and SECURITY updated · F2
- [ ] First PR reviewed and landed, live turns and tokens checked · F3
- [x] Codex in Life's own home, reviewed and landed (#5136) · F4
- [ ] Pi keeps the person's setup out by its flags, reviewed and landed · F4

## Second PR, Codex: decided 23 Dec 2026

- One ChatGPT login for all of Life: `MACHINE_DIR/codex` (`memoryCodexHome`), for memory, voice summaries and every Codex agent, on
  every host. The choice between linked and separate goes, with all it needed: the marker, `linkedCodexHome`, `linkCodexHome`,
  `hasPriorCodexHome`, `voiceCodexHome`'s own folder, `sign-in codex scope|link|setup`, the second sign-in, `voice sign-in-chatgpt`
  if nothing else needs it, and the Mac app's controls for it. Old folders and logins on disk are left alone, never copied.
- T3 gets Life's home as `CODEX_HOME`, its own way to a home (the owner's rule: T3's interface, patches only where needed). Every
  instance naming no home runs there, added accounts sharing it; agents' shells and the server's terminals inherit it, accepted.
- Life refuses an instance whose T3 settings name another `homePath` or `CODEX_HOME`, or managed setup. Patch 0009 keeps one thing:
  an added account's own file in the shared home's way is no conflict. Known limit: an account added from 19 to 23 Dec keeps links
  into `~/.codex` until it is removed and added again (none exists on the owner's install).
- Codex launches with `features.apps` and `features.plugins` false, `skills.include_instructions` false, `project_doc_max_bytes` 0.
- The setting is renamed `personalConfig` in the patch and Life together. With it off, T3's `$name` skill match
  (`userInvocableSkills`) and Claude's sign-in check read no personal settings either.
- Pi is a PR of its own (approach 7).

## Next safe action (23 Dec 2026)

- #5076 landed. The live checks above are still to run.
- The Codex PR landed (#5136). Pi is built on `life/fresh-agents-pi`: review and land it.
