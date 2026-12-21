# Default Playwriter browser skill [REVIEWING]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/default-playwriter-browser
Work-Outcome: New Life users on macOS and Windows get Playwriter as an easily overridable default browser skill across Claude Code, Codex and Pi, with approval-driven Chrome and permission setup that works even on hosts with no developer tools installed.

## Goal

Newly onboarded Life users hit "I don't have access to a browser" when asking Life to check or interact with websites, because clean macOS and Windows hosts have no default browser skill and often lack `node`, `npm`, `bun`, `playwriter`, or Google Chrome.

Ship the Playwriter skill by default so Life's embedded-T3 agents (Claude Code, Codex, Pi) can automate browsers out of the box—guiding the user through plain-language approval to install Playwriter, Chrome, headless Chrome for Testing, the Playwriter extension, or needed OS permissions whenever blocked—while staying a plain native skill that any user can edit, disable, delete, or replace with another browser skill or tool.

## Owner direction (2026-12-21, `$unhobble $ponytail`)

Keep T3 as the interface and strip out custom provider-specific plumbing (no parsing Claude `settings.json`, Codex `config.toml`, `LIFE_CODEX_PRIMARY_HOME`, or `.pi/agent` in Life): seed once into the shared `~/.agents/skills/playwriter` directory with a single-source symlink/junction in `~/.claude/skills/playwriter`, tracked once in `MACHINE_DIR/default-skills.json` so edits, removals, and provider switches/fallbacks all just work with minimal code (~100 lines total).

## Plan review revisions (2026-12-21)

Reshaped after independent reviews (r1 & r2):
1. **Per-target seeding + single source of truth + `LIFE_CODEX_PRIMARY_HOME` + shared machine state:** track seeding per target (`agents`, `claude`) in `MACHINE_DIR/default-skills.json` (shared across `Life.app` and every checkout, never checkout-local `LIFE_STATE_DIR`). Discover existing `playwriter` skills and disablement across ALL native roots including `LIFE_CODEX_PRIMARY_HOME` (`send-guard-env.ts`), `CODEX_HOME`, `~/.codex`, `CLAUDE_CONFIG_DIR`, `~/.claude`, `~/.agents`, and `~/.pi/agent`. If `playwriter` exists in any provider-specific root (e.g. `.codex/skills`, `LIFE_CODEX_PRIMARY_HOME/skills`, `.pi/agent/skills`, or `.claude/skills`), link every missing unrecorded target (`agents` and/or `claude`) directly to that existing source directory—never leaving Pi, Codex, or Claude without coverage, and never creating an independent copy that breaks single-delete.
2. **Strict local-first, approval-before-download flow:** never run `bun x playwriter@latest` / `npx` before owner approval. Check local availability first (`command -v playwriter` / `Get-Command playwriter`, local Chrome binary paths, and `playwriter browser list` only when `playwriter` is already installed). Ask one consolidated plain-language approval before downloading Playwriter, Chrome, or Chrome for Testing. Handle explicit decline (no retries or unasked alternatives), resumed setup on a later turn, and multiple connected Chrome profiles (ask which profile rather than guessing). Keep cloud browsers (`--browser cloud` / `playwriter cloud`) out of default setup.
3. **Full clean-host install + headless smoke test + driver discovery:** exercise the real approved `"$LIFE_BUN" add -g playwriter@latest` installation into an isolated `HOME` with stripped launch `PATH` (only `<isolatedHome>/.bun/bin`, `/usr/bin:/bin`, and Life's bundled `t3/bin`), verify bare `playwriter` resolves on `PATH` and starts its relay with `DO_NOT_TRACK=1` + `PLAYWRITER_TELEMETRY=0`, read a local loopback HTTP test page in headless mode, confirm zero `~/.playwriter/telemetry-id` created, and clean up session/relay. Also verify real skill discovery in Claude Code, Codex (including added shadow-home accounts), and Pi where installed locally. Report live Windows execution as untested from macOS.

## Proposed approach

Keep prompts (`prompts/`) and embedded T3 patches untouched: `main-session.v20.md` and `agent-service-brief.v17.md` already permit full-turn CLI/skill installation with owner approval for new permissions/services, and native skill discovery keeps browser guidance out of non-browser turns and trivially overridable.

1. **Bundled default skill + upstream license (`assets/default-skills/playwriter/SKILL.md`, `LICENSE`):**
   - Automatically packaged on both macOS (`Life.app/Contents/Resources/life/assets/...`) and Windows (`resources/assets/...`) by existing `buildResources` (`scripts/packaging/helper.ts`).
   - Retains upstream Playwriter MIT `LICENSE` (`Copyright (c) 2026 Tommy D. Rossi`).
   - Teaches the agent:
     - **Default, easily overridden:** if the owner already uses or prefers another browser skill/tool, use that instead; if they ask to switch or remove Playwriter, honor it.
     - **Local-only check before any download:** first check locally whether `playwriter` is on `PATH` (`command -v playwriter` on macOS, `Get-Command playwriter` in PowerShell) and whether Chrome is installed. Only run `playwriter browser list` if `playwriter` is already installed locally. Never run `bunx`/`npx`/`"$LIFE_BUN" x` before getting owner approval.
     - **Consolidated approval before install/permissions:** if blocked by missing `playwriter`, Chrome, Playwriter Chrome extension (`https://chromewebstore.google.com/detail/playwriter/jfeammnjpkecdekppnclgkkffahnhfhe`), Chrome remote debugging (`chrome://inspect/#remote-debugging`), or OS permissions, explain plainly and ask for approval (in chat for Ask Life, on a card via `submit_request_for_owner` for workers; macOS OS permissions via `access` card when applicable). Offer headless Chrome (`playwriter browser install` + `--browser headless`) for public pages needing no login, or Chrome + extension when the owner wants their own logged-in browser.
     - **After approval (including on a resumed turn):** install persistently via `"$LIFE_BUN" add -g playwriter@latest` (macOS/POSIX) or `& "$env:LIFE_BUN" add -g playwriter@latest` (PowerShell, quoting paths with spaces), or fall back to `bunx`/`npx`/`"$LIFE_BUN" x`. Always run `playwriter skill` in full once per session before driving pages.
     - **Declines, multi-profile, cloud, and safety:** on decline, stop without retrying or installing alternatives unasked. If multiple Chrome profiles/browsers are connected, ask which one to use unless unambiguous from context. Keep cloud browsers (`--browser cloud` / `playwriter cloud`) out of the default flow. Never run on read-only turns. Respect the send guard and card gate—including for already-open messaging tabs, which the send guard cannot detect by URL in the command text.

2. **Per-target one-time native skill seeding (`apps/server/src/agent-service/runtimes/t3/default-skills.ts`):**
   - Invoked best-effort (never fails T3 startup) when `t3-runtime.ts` prepares/starts the embedded T3 server on `isOwnLife()` only (never in a demo/second Life).
   - State file: `join(MACHINE_DIR, "default-skills.json")` (shared across `Life.app` and every checkout on the machine; isolated in `TEST` via `MACHINE_DIR`). Stores per-target records for `playwriter`: `{ agents?: "seeded" | "existing" | "skipped", claude?: "seeded" | "existing" | "skipped" }`.
   - Checks disablement across Claude `settings.json` (`permissions.deny` `Skill(playwriter)` in `<claudeDir>`) and Codex `config.toml` (`[[skills.config]]` `enabled = false` in `LIFE_CODEX_PRIMARY_HOME`, `CODEX_HOME`, and `~/.codex`). If disabled anywhere, records any unrecorded targets as `"skipped"` and writes nothing.
   - Locates any existing `playwriter` skill directory (`SKILL.md` present) across ALL native roots: `<home>/.agents/skills/playwriter`, `<claudeDir>/skills/playwriter`, `<codexPrimary>/skills/playwriter` (from `LIFE_CODEX_PRIMARY_HOME`), `<codexHome>/skills/playwriter`, `<home>/.codex/skills/playwriter`, and `<home>/.pi/agent/skills/playwriter`.
   - Single-source-of-truth linking for the two shared/Claude targets (`agents` = `<home>/.agents/skills/playwriter` discovered natively by Codex—including added shadow-home accounts—and Pi; `claude` = `<claudeDir>/skills/playwriter` discovered natively by Claude Code):
     - Never overwrites an existing target (`SKILL.md` present -> record `"existing"`).
     - Never touches a target already recorded in `default-skills.json` (deleting the canonical folder removes `playwriter` permanently across restarts and checkouts; any dangling link is ignored by providers).
     - If an existing `playwriter` source was found in ANY root (including `.codex/skills`, `LIFE_CODEX_PRIMARY_HOME/skills`, `.pi/agent/skills`, `.claude/skills`, or `.agents/skills`), links every missing unrecorded target (`agents` and/or `claude`) directly to that existing source directory (symlink on macOS, NTFS directory junction on Windows; if linking fails, log and do NOT create an independent copy).
     - If no existing source exists anywhere and `agents` is unrecorded: writes bundled `SKILL.md` + `LICENSE` to `<home>/.agents/skills/playwriter`, records `agents: "seeded"`, then if `claude` is unrecorded links `<claudeDir>/skills/playwriter` -> `<home>/.agents/skills/playwriter` and records `claude: "seeded"`.
   - Fails safe: any filesystem error is logged and never blocks T3 startup or turns.

3. **Clean-host runtime readiness (`send-guard-env.ts`, `t3-server.ts`):**
   - `agentEnvOf()` (`apps/server/src/agent-service/runtimes/send-guard-env.ts`): expose `LIFE_BUN: process.execPath` alongside existing `BUN_BE_BUN: "1"` (non-secret binary path; works in both packaged `Life.app`/`life.exe` and dev checkouts).
   - `t3LaunchOf()` (`apps/server/src/agent-service/runtimes/t3/t3-server.ts`):
     - Set `PLAYWRITER_TELEMETRY: "0"` alongside existing `DO_NOT_TRACK: "1"` so Playwriter CLI and its detached relay never emit Strada telemetry.
     - macOS: append `path.join(files.dir, "bin")` (Life's bundled `node`) at the end of `PATH` (fallback behind user's `PATH`, deduplicated), matching Windows which already includes `t3/bin`.
     - Windows: append `path.join(userHome, ".bun", "bin")` at the end of `PATH` (after `agentEnv.PATH`, deduplicated, when `agentEnv.USERPROFILE ?? agentEnv.HOME` is set), so user-configured `PATH` wins while `"$env:LIFE_BUN" add -g playwriter@latest` resolves automatically on clean Windows PCs. Update `t3-server.test.ts` explicitly for both Mac and Windows PATH assertions.

4. **Security & docs (`SECURITY.md`, `.claude/rules/agent-service.md`, `docs/agent-harness.md`):**
   - Document one-time per-target native skill seeding in `MACHINE_DIR/default-skills.json`, single-source-of-truth linking, permanent override/disable/delete behavior, `LIFE_BUN` + bundled `node` fallback, `DO_NOT_TRACK=1` / `PLAYWRITER_TELEMETRY=0` inherited by detached Playwriter relays, zero automatic downloads/launches at startup, and the send guard's real boundary (catches messaging URLs in command text, cannot generally detect an already-open messaging tab; card gate stays mandatory).

## Affected files and callers

- `assets/default-skills/playwriter/SKILL.md` and `assets/default-skills/playwriter/LICENSE` (new; copied automatically by `scripts/packaging/helper.ts` `buildResources` for macOS and Windows)
- `apps/server/src/agent-service/runtimes/t3/default-skills.ts` + `default-skills.test.ts` (new)
- `apps/server/src/agent-service/runtimes/t3/t3-runtime.ts` (call `seedDefaultSkills` best-effort when starting embedded T3 on own Life)
- `apps/server/src/agent-service/runtimes/send-guard-env.ts` (expose `LIFE_BUN`)
- `apps/server/src/agent-service/runtimes/t3/t3-server.ts` + `t3-server.test.ts` (macOS fallback bundled `node` on `PATH`; Windows `<USERPROFILE>\.bun\bin` fallback on `PATH`; `PLAYWRITER_TELEMETRY=0`)
- `apps/server/src/agent-service/runtimes/send-guard.test.ts` (verify `playwriter` commands pass for normal sites, fail for messaging sites, fail on `reads` turns)
- `SECURITY.md`, `.claude/rules/agent-service.md`, `docs/agent-harness.md`

## Verification checks

1. **Unit tests (`default-skills.test.ts`):**
   - Fresh home: seeds `~/.agents/skills/playwriter/{SKILL.md,LICENSE}`, links `~/.claude/skills/playwriter` to it, records both in `default-skills.json`.
   - Pre-existing skill in `.claude/skills/playwriter` only: untouched, links `.agents/skills/playwriter` to it.
   - Pre-existing skill in `.agents/skills/playwriter` only: untouched, links `.claude/skills/playwriter` to it.
   - Pre-existing skill in `.codex/skills/playwriter`, `LIFE_CODEX_PRIMARY_HOME/skills/playwriter`, or `.pi/agent/skills/playwriter` only: untouched, links BOTH `.agents/skills/playwriter` and `.claude/skills/playwriter` to that existing source.
   - Disabled in Claude `settings.json` (`Skill(playwriter)`) or Codex `config.toml` (`enabled = false`, including under `LIFE_CODEX_PRIMARY_HOME`): neither target seeded, recorded as skipped.
   - User deletes canonical skill and restarts (including from a different `LIFE_STATE_DIR` sharing `MACHINE_DIR`): never resurrected; dangling link has no `SKILL.md`.
   - Non-own-Life (`isOwnLife: false`): skips seeding entirely.
   - Linking failure: logs/reports without creating an independent second copy and never throws.
   - Windows path & junction handling tested explicitly (mocked `symlinkSync` junction call and `win32` path joining).
2. **Runtime & guard tests (`t3-server.test.ts`, `send-guard.test.ts`):**
   - macOS `t3LaunchOf` preserves user `PATH` first and appends bundled `t3/bin` as fallback; Windows `t3LaunchOf` keeps bundled `t3\bin` & `git` first, user `PATH` next, and `<USERPROFILE>\.bun\bin` as fallback; both set `DO_NOT_TRACK=1` and `PLAYWRITER_TELEMETRY=0`.
   - `send-guard` allows normal `playwriter` commands on full turns, blocks `playwriter` targeting messaging sites (`web.whatsapp.com`, `mail.google.com`), and blocks `Bash`/`playwriter` on `reads` turns.
3. **Full clean-host macOS install + browser smoke test & real driver discovery:**
   - Using `/Applications/Life.app/Contents/Helpers/life` as `LIFE_BUN` (`BUN_BE_BUN=1`) and `/Applications/Life.app/Contents/Resources/t3/bin` (bundled `node`) with developer PATH stripped (`<isolatedHome>/.bun/bin:/usr/bin:/bin:/Applications/Life.app/Contents/Resources/t3/bin`), isolated `HOME`, `DO_NOT_TRACK=1`, and `PLAYWRITER_TELEMETRY=0`:
     - Run `"$LIFE_BUN" add -g playwriter@latest` (the exact approved install command from `SKILL.md`).
     - Verify bare `playwriter --version` resolves from `<isolatedHome>/.bun/bin` on launch `PATH` and runs under bundled `node`.
     - Start a headless session (`playwriter session new --browser headless`), read a local loopback HTTP test page, verify zero `<isolatedHome>/.playwriter/telemetry-id` was created, and clean up session/relay.
   - Verify seeded `playwriter` skill discovery with real Claude Code, Codex (including a shadow-home setup), and Pi where installed locally against a temp `HOME`.
   - Explicitly report live Windows execution as untested from macOS (Windows paths and logic verified by unit tests).
4. **Repo gates:**
   - `scripts/gates/what-leaves.test.ts`, `scripts/gates/prompt-source-contracts.test.ts`, `scripts/gates/imports.test.ts`, `scripts/packaging/helper.test.ts`, plus `bun run typecheck`, `oxlint`, `fallow`.

## Milestones

- [x] Plan · Write plan and pass independent plan review
- [x] Skill · Add bundled Playwriter `SKILL.md` + `LICENSE` and one-time native skill seeding with tests
- [x] Runtime · Add clean-host `PATH`/`LIFE_BUN`/`PLAYWRITER_TELEMETRY` readiness and update security/harness docs
- [ ] Verify · Run clean-host install + headless smoke test, repo gates, and strict independent PR review
