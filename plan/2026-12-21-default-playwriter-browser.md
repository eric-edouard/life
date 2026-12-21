# Default Playwriter browser skill [DONE]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/default-playwriter-browser
PRs: #4354
Work-Outcome: New Life users on macOS and Windows get Playwriter as an easily overridable default browser skill across T3 providers, with approval-driven Chrome and permission setup that works even on hosts with no developer tools installed.

## Goal

Newly onboarded Life users hit "I don't have access to a browser" when asking Life to check or interact with websites, because clean macOS and Windows hosts have no default browser skill and often lack `node`, `npm`, `bun`, `playwriter`, or Google Chrome.

Ship the Playwriter skill by default so Life's embedded-T3 agents can automate browsers out of the box—guiding the user through plain-language approval to install Playwriter, Chrome, headless Chrome for Testing, the Playwriter extension, or needed OS permissions whenever blocked—while staying a plain native skill that any user can edit, disable, delete, or replace with another browser skill or tool.

## Owner direction & design (2026-12-21, `$unhobble $ponytail`)

Keep T3 as the interface and avoid custom provider-specific plumbing (no parsing Claude `settings.json`, Codex `config.toml`, `LIFE_CODEX_PRIMARY_HOME`, or `.pi/agent` in Life). Users can switch providers or hit quota fallback at any moment, so keep seeding minimal and provider-agnostic. Prompts (`prompts/`) and embedded T3 patches stay untouched.

1. **Bundled default skill + upstream license (`assets/default-skills/playwriter/SKILL.md`, `LICENSE`):**
   - Automatically packaged on both macOS (`Life.app/Contents/Resources/life/assets/...`) and Windows (`resources/assets/...`) by `buildResources` (`scripts/packaging/helper.ts`). Retains upstream Playwriter MIT `LICENSE` (`Copyright (c) 2026 Tommy D. Rossi`), also noted in `NOTICE`.
   - Local-first check (zero downloads before approval), consolidated plain-language approval before installing Playwriter / Chrome / headless Chrome for Testing / extension / OS permissions (`needs: [{kind: "access", ...}]` + `doneSeenBy: "access"` on macOS), POSIX and PowerShell quoted-path install commands using `LIFE_BUN`, decline/resume/multi-profile handling, no cloud browsers by default, and explicit send-guard / card-gate boundaries (including already-open messaging tabs).

2. **Minimal one-time native skill seeding (`apps/server/src/agent-service/runtimes/t3/default-skills.ts`):**
   - Invoked best-effort on `isOwnLife()` when `t3-runtime.ts` starts the embedded T3 server (never blocks startup; skipped on non-own/demo Life).
   - Tracks `{ seeded: ["playwriter"] }` once in shared `MACHINE_DIR/default-skills.json` so edits, replacements, and deletions persist across restarts, checkouts, and provider switches/fallbacks.
   - Seeds into `~/.agents/skills/playwriter` and links `~/.claude/skills/playwriter` to it (symlink on macOS, NTFS directory junction on Windows; failed links are logged without creating an independent second copy). Preserves any existing `~/.agents/skills/playwriter` or `~/.claude/skills/playwriter` untouched and links the other side to it.

3. **Clean-host runtime readiness (`send-guard-env.ts`, `t3-server.ts`):**
   - `agentEnvOf()` exposes `LIFE_BUN: process.execPath` alongside `BUN_BE_BUN: "1"`.
   - `t3LaunchOf()` sets `PLAYWRITER_TELEMETRY: "0"` alongside `DO_NOT_TRACK: "1"`, appends bundled `t3/bin` (`node`) as a `PATH` fallback on macOS, and appends `<USERPROFILE>\.bun\bin` as a `PATH` fallback on Windows.

4. **Docs & security:**
   - Updated `SECURITY.md`, `.claude/rules/agent-service.md`, `docs/agent-harness.md`, and `NOTICE`.

## Verification outcome

- **Unit & gate tests (51/51 pass):** `default-skills.test.ts` (fresh seed + once-only idempotency, non-resurrection after delete, preserving existing `.agents` or `.claude` skill and linking the other side, non-own-Life skip, link-failure no-copy fallback, Windows NTFS junction), `t3-server.test.ts`, `send-guard.test.ts`, `scripts/gates/what-leaves.test.ts`, `scripts/packaging/helper.test.ts`.
- **Static checks:** `bun run lint:changed` clear on all 7 touched TS files; `fallow` clear on all touched files; `tsc --noEmit` 0 errors in touched files (3 pre-existing unrelated errors on `main`).
- **Clean-host macOS smoke test (pass):** isolated temp `HOME`, stripped `PATH` (`<tempHome>/.bun/bin:/usr/bin:/bin:/Applications/Life.app/Contents/Resources/t3/bin`), `LIFE_BUN=/Applications/Life.app/Contents/Helpers/life`, `BUN_BE_BUN=1`, `DO_NOT_TRACK=1`, `PLAYWRITER_TELEMETRY=0`. Installed `playwriter@0.16.0` via `"$LIFE_BUN" add -g playwriter@latest`, ran bare `playwriter` via bundled `node`, ran `playwriter browser install`, read `"Clean Host OK"` from a local loopback page in headless mode, deleted the session, and verified zero `~/.playwriter/telemetry-id`.
- **Strict independent PR review:** `Result: clear` (`anthropic/claude-opus-5-5` on PR #4354); both P3 suggestions folded in.
- **Untested:** live Windows execution was not run from macOS (Windows `PATH` and NTFS junction behavior verified by unit tests).

## Milestones

- [x] Plan · Write plan and pass independent plan review
- [x] Skill · Add bundled Playwriter `SKILL.md` + `LICENSE` and one-time native skill seeding with tests
- [x] Runtime · Add clean-host `PATH`/`LIFE_BUN`/`PLAYWRITER_TELEMETRY` readiness and update security/harness docs
- [x] Verify · Pass focused tests, clean-host macOS smoke test, repo gates, and strict independent PR review
