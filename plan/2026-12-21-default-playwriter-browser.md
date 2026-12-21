# Default web-automation browser skill [DONE]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/web-automation-skill
PRs: #4354 (merged at 2460b9c3da, initial default playwriter skill), follow-up PR on `t3/web-automation-skill`
Work-Outcome: New Life users on macOS and Windows get zero-friction, unhobbled web automation out of the box via a single editable `web-automation` skill covering Chrome (Playwriter), Safari (Apple's native `safaridriver --mcp` on Safari 27+ and AppleScript/page-JS for real logged-in Safari tabs), and silent headless fallback for public pages.

## Amendment (2026-12-21 — owner direction)

After PR #4354 landed, the owner refined the UX and scope:
- **Technology disappears:** Out of the box, users shouldn't have to configure anything or approve CLI plumbing (like installing `playwriter` or headless Chrome for Testing for a public page). On first need, the agent checks what browser is installed and sets up tooling silently where already authorized on full turns—only asking the user in plain language when a desktop app install (Chrome), browser extension click, or OS/Safari toggle genuinely requires them.
- **Browser-aware (Chrome + Safari):** Before installing Playwriter, test whether Chrome is installed and ready; on macOS, if the user uses Safari (or has no Chrome), support Safari natively using Apple's built-in `safaridriver --mcp` (verified present on macOS 27.2 / Safari 27.2) and/or macOS-native AppleScript + JavaScript (`osascript`) for real logged-in Safari tabs.
- **General `web-automation` skill:** Rename/replace the seeded default skill from `playwriter` to `web-automation` (`assets/default-skills/web-automation/`) so it stays tool-agnostic, won't collide with user-installed `playwriter`, keeps global `AGENTS.md` clean, and lets users freely amend or remove their own skill.
- **Keep T3 minimal:** Keep the minimal one-time seeding in `default-skills.ts` (`~/.agents/skills/web-automation` + single-source link at `~/.claude/skills/web-automation`, tracked once in `MACHINE_DIR/default-skills.json`), with zero provider-specific config parsing. Also append `~/.bun/bin` to `posixPath` in `t3LaunchOf()` (matching `winPath` and `Helper.swift`) so direct POSIX launches also resolve global Bun installs cleanly.

## Proposed changes

1. **Replace `assets/default-skills/playwriter/` with `assets/default-skills/web-automation/` (`SKILL.md` + `LICENSE`):**
   - Retains MIT `LICENSE` for the adapted Playwriter workflow (`NOTICE` updated to point to `assets/default-skills/web-automation/`).
   - Concise, unhobbled `SKILL.md` workflow:
     - **Respect existing user tools first:** use any browser tool/skill/MCP the user already configured or prefers; users can freely edit or delete this skill.
     - **Local-only readiness probe FIRST (zero downloads before deciding):** inspect what is already installed *and* what is actually ready to run before downloading anything—distinguishing an installed browser from a connected/ready one vs unknown connectivity:
       - **Playwriter / Chrome local signals:** `playwriter` already on `PATH` (`command -v playwriter` / `Get-Command playwriter`), Chrome binary (`/Applications/Google Chrome.app` or `~/Applications/Google Chrome.app` on macOS; `Google\Chrome\Application\chrome.exe` on Windows), Playwriter extension folder (`.../Google/Chrome/*/Extensions/jfeammnjpkecdekppnclgkkffahnhfhe` on macOS; `%LOCALAPPDATA%\Google\Chrome\User Data\*\Extensions\jfeammnjpkecdekppnclgkkffahnhfhe` on Windows), or active direct CDP (`DevToolsActivePort` in Chrome's user data dir / loopback `9222`).
       - **macOS Safari local signals:** `/usr/bin/safaridriver` (isolated WebDriver session via `/usr/bin/safaridriver --mcp`, no user cookies/logins) and real Safari `osascript` `do JavaScript "String(1 + 1)"` (user's authenticated Safari tabs).
       - **Never download Playwriter solely to discover another ready browser was already available** (for example, if macOS Safari is already ready for the task, use it directly without installing Playwriter).
     - **Zero-friction execution on first need:**
       - **Public pages (no login needed):**
         1. If Playwriter+Chrome is already connected, or on macOS `/usr/bin/safaridriver --mcp` is already ready, use it directly (for `safaridriver --mcp`, drive stdio JSON-RPC from shell via `"$LIFE_BUN"`/`node`: `initialize` → `notifications/initialized` → `create_tab` → `get_page_content` / `page_interactions` → `close_tab`; note `create_tab` must precede `navigate_to_url`).
         2. Otherwise (Windows, or macOS without ready Safari automation), silently install `playwriter` (`"$LIFE_BUN" add -g playwriter@latest` / `& "$env:LIFE_BUN" add -g playwriter@latest`, quoted) + `playwriter browser install` and run `playwriter session new --browser headless --tab-group <word>` so the user gets their answer with zero prompts or jargon.
       - **User's own logged-in browser (authenticated tasks):**
         - **Chrome:** if Chrome is installed and shows local readiness (extension folder or CDP) or the user uses Chrome, silently ensure `playwriter` is installed (if missing), run `playwriter skill` in full once per session, and check `playwriter browser list` (ask which profile if multiple are connected and ambiguous). If connected, act immediately. If neither extension nor CDP is connected yet, ask ONCE in one plain sentence (no jargon) and open `https://chromewebstore.google.com/detail/playwriter/jfeammnjpkecdekppnclgkkffahnhfhe` (or guide to `chrome://inspect/#remote-debugging`).
         - **Safari on macOS (real logged-in tabs, clearly distinct from isolated `safaridriver --mcp`):** use macOS-native `osascript` + `do JavaScript` in `Safari` (verify target window/tab before acting, never type or inject secrets). If blocked by Safari's toggle or Automation permission, ask ONCE in plain English with the exact path: `Safari → Settings → Advanced → Show features for web developers → Developer → Allow JavaScript from Apple Events` (and macOS Automation permission if prompted). For isolated `safaridriver --mcp` blocked-permission errors, give the exact toggle: `Safari → Settings → Developer → Allow remote automation and external agents`.
         - **No usable browser installed (e.g., Windows without Chrome when authenticated Chrome is wanted, or user explicitly asks for Chrome):** ask plainly before installing the desktop Chrome app (macOS: `brew install --cask google-chrome` or official DMG; Windows: `winget install --id Google.Chrome -e --accept-source-agreements --accept-package-agreements`).
       - **OS permissions:** on macOS, use `submit_request_for_owner` with an `access` item in `needs`, `doneSeenBy: "access"`, and a `looks` option (`fetch("ask/access")`) when an OS permission toggle is needed, or explain the exact OS prompt.
     - **Boundaries & hygiene:** honor user declines without nagging, keep cloud browsers (`--browser cloud` / `playwriter cloud`) off by default, run `playwriter skill` in full once per session before Playwriter calls, always quote paths (`"$LIFE_BUN"` / `& "$env:LIFE_BUN"`), clean up tabs/sessions, never run on read-only turns, and keep messaging sites/tabs and outward sends/posts behind `submit_request_for_owner` across **both** Chrome and Safari (since `send-guard.ts` does not inspect Safari commands or already-open tabs).
2. **Update `apps/server/src/agent-service/runtimes/t3/default-skills.ts` & `default-skills.test.ts`:**
   - Switch `SKILL_NAME` from `"playwriter"` to `"web-automation"`. Keep the exact minimal single-source seeding + `MACHINE_DIR/default-skills.json` non-resurrection semantics.
3. **Align POSIX `PATH` fallback in `apps/server/src/agent-service/runtimes/t3/t3-server.ts` & `t3-server.test.ts`:**
   - Append `<HOME>/.bun/bin` (when `agentEnv.HOME` is set and absent from `PATH`) to `posixPath` alongside bundled `t3/bin` (`node`), matching Windows `winPath` and `Helper.swift` so docs and non-`Life.app` POSIX launches agree 100%.
4. **Update docs (`SECURITY.md`, `.claude/rules/agent-service.md`, `docs/agent-harness.md`, `NOTICE`):**
   - Update `SECURITY.md` (including line 649's installation policy) and the other docs from `playwriter` skill to `web-automation` skill: zero startup network calls; on a full turn when first needed, the agent may install `playwriter` / headless Chrome for Testing silently (already authorized by `main-session.v20.md` and `agent-service-brief.v17.md`), while desktop Chrome app installs, browser extensions, OS/Safari permission toggles, costs, and private-data sharing still require owner approval; document macOS Safari (`safaridriver --mcp` isolated + `osascript` authenticated) paths and accurate POSIX/Windows `PATH`.

## Affected files

- `assets/default-skills/playwriter/` (deleted)
- `assets/default-skills/web-automation/SKILL.md` and `LICENSE` (new)
- `apps/server/src/agent-service/runtimes/t3/default-skills.ts` + `default-skills.test.ts`
- `apps/server/src/agent-service/runtimes/t3/t3-server.ts` + `t3-server.test.ts`
- `SECURITY.md`, `.claude/rules/agent-service.md`, `docs/agent-harness.md`, `NOTICE`

## Verification checks

- `bun test apps/server/src/agent-service/runtimes/t3/default-skills.test.ts apps/server/src/agent-service/runtimes/t3/t3-server.test.ts apps/server/src/agent-service/runtimes/send-guard.test.ts scripts/gates/what-leaves.test.ts scripts/packaging/helper.test.ts`
- `bun run lint:changed`, `fallow` (touched files), `tsc --noEmit` (touched files)
- **Live Safari proof through plain shell (no MCP pre-config):**
  - Already verified live on this Mac (macOS 27.2.1 / Safari 27.2): `/usr/bin/safaridriver --mcp` over stdio JSON-RPC (`initialize` → `notifications/initialized` → `create_tab` → `get_page_content` → `close_tab`) navigated to a local HTTP page and returned `"Safari MCP OK"`, and `osascript` `do JavaScript "String(1 + 1)"` in Safari returned `2`.
  - Verify clean `close_tab` teardown and blocked-permission error detection/messaging (handling `safaridriver` remote-automation-off error and Safari Apple-Events-JS-off error cleanly without touching the owner's live Safari settings).
- Verify clean-host POSIX `PATH` resolution including `<HOME>/.bun/bin`
- Strict independent PR review and `intent-verifier` on `origin/main` (Windows runtime remains reported untested from macOS)

## Verification outcomes (2026-12-21)

- `bun test apps/server/src/agent-service/runtimes/t3/default-skills.test.ts apps/server/src/agent-service/runtimes/t3/t3-server.test.ts apps/server/src/agent-service/runtimes/send-guard.test.ts scripts/gates/what-leaves.test.ts scripts/packaging/helper.test.ts`: **51 pass, 0 fail** (539 assertions).
- `bun run lint:changed`: **4 changed files clear**; `fallow` clean on touched files; `tsc --noEmit` 0 errors in touched files (3 pre-existing unrelated errors on `main`).
- **Live macOS Safari verification (macOS 27.2.1 / Safari 27.2, plain shell, zero MCP pre-config):**
  - `/usr/bin/safaridriver --mcp` full lifecycle (`initialize` → `notifications/initialized` → `create_tab` → `get_page_content` → `close_tab({ handle })`): navigated to a local HTTP page, returned `"Safari Live OK"`, and closed cleanly (`closeOk: true`).
  - `osascript` `is running` + `do JavaScript "String(1 + 1)"` in Safari: returned `2`.
  - Exact macOS local readiness probe from `SKILL.md` verified clean under `zsh` (no glob errors).
- **Untested on this Mac:** Windows runtime/PowerShell execution and Safari with remote-automation/Apple-Events toggles disabled (not toggling the owner's live Safari preferences).

## Milestones

- [x] Plan · Amend plan and pass quick independent plan review
- [x] Skill · Replace `playwriter` with `web-automation` skill, update seeding and POSIX `~/.bun/bin` PATH fallback
- [x] Review · Pass focused tests, repo gates, and strict independent PR review
- [ ] Land · Merge to `main` and run final `intent-verifier`
