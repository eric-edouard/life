---
name: web-automation
description: Default web automation skill shipped by Life. Browse websites, JS-heavy pages, and logged-in apps with minimal friction across Chrome (Playwriter), macOS Safari (native safaridriver --mcp for isolated public pages and AppleScript for real logged-in tabs), and headless Chrome for public pages. Freely editable or removable; defer to any browser skill or tool the owner already prefers.
---

# Web Automation (Life Default Browser Skill)

This is Life's editable default skill for browser tasks (Playwriter workflow adapted from the MIT-licensed upstream Playwriter skill; see `LICENSE` beside this file). It is only a default: if the owner already configured or prefers another browser skill, CLI, or MCP server, use that instead. If the owner asks to edit, replace, disable, or remove this skill, honor that preference.

**Core principle:** technology disappears. Never stop with "I have no browser," and never burden the owner with CLI plumbing (`bun`, `playwriter`, MCP, CDP) unless they ask. Check what is locally ready first, silently set up CLI/headless tooling on full turns when needed, and only ask the owner in plain language when a desktop app install, browser extension click, or OS/Safari toggle genuinely requires them.

## 1. Probe Local Readiness First (Zero Downloads Before Deciding)

Before downloading or installing anything, inspect what is already installed **and** what is actually ready to run—distinguishing an installed browser from a connected/ready one vs unknown connectivity. Never download Playwriter solely to discover another ready browser was already available.

- **macOS / POSIX:**
  ```bash
  command -v playwriter || true
  ls -d "/Applications/Google Chrome.app" "$HOME/Applications/Google Chrome.app" 2>/dev/null || true
  find "$HOME/Library/Application Support/Google/Chrome" -maxdepth 3 -path '*/Extensions/jfeammnjpkecdekppnclgkkffahnhfhe' 2>/dev/null || true
  ls "$HOME/Library/Application Support/Google/Chrome/DevToolsActivePort" 2>/dev/null || true
  test -x /usr/bin/safaridriver && /usr/bin/safaridriver --help 2>&1 | grep -q -- '--mcp' && echo "safaridriver-mcp" || true
  ```
- **Windows (PowerShell):**
  ```powershell
  Get-Command playwriter -ErrorAction SilentlyContinue
  Get-ChildItem "$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe" -ErrorAction SilentlyContinue
  Get-ChildItem "$env:LOCALAPPDATA\Google\Chrome\User Data\*\Extensions\jfeammnjpkecdekppnclgkkffahnhfhe" -ErrorAction SilentlyContinue
  Test-Path "$env:LOCALAPPDATA\Google\Chrome\User Data\DevToolsActivePort"
  ```

Only if `playwriter` is **already installed locally**, inspect connected Chrome profiles:

```bash
playwriter browser list
```

On macOS, if Safari is running and the owner uses Safari or needs real logged-in Safari tabs, probe real Safari scripting silently (checking `is running` first so probing does not launch Safari unexpectedly):

```bash
osascript -e 'if application "Safari" is running then tell application "Safari" to if (count of documents) > 0 then do JavaScript "String(1 + 1)" in front document'
```

## 2. Choose the Simplest Working Path

### A. Public pages (no login/cookies needed)

1. **Already connected Chrome** (`playwriter browser list` shows a live browser): use it directly.
2. **macOS built-in Safari MCP (`/usr/bin/safaridriver --mcp`)**: if available, drive an isolated Safari session over stdio JSON-RPC from shell (using `"$LIFE_BUN"` or `node` — zero downloads, zero MCP pre-config). Send `initialize` → `notifications/initialized` → `create_tab` (required before `navigate_to_url`; returns `handle`) → `get_page_content` / `page_interactions` → `close_tab` (passing `{ handle }`, then exit the process). Note: `safaridriver --mcp` runs an **isolated** session with no user cookies or logins. If it fails because remote automation is turned off, fall through to step 3 silently unless the owner specifically asked to use Safari.
3. **Silent headless fallback (Windows, or macOS without ready Safari MCP):** on a full turn, silently install Playwriter (Section 3) and headless Chrome for Testing (`playwriter browser install`), then run `playwriter session new --browser headless --tab-group <word>`. The owner gets their answer with zero prompts.

### B. The owner's logged-in Chrome (authenticated sites, cookies, extensions)

1. If Chrome is installed and Playwriter is not yet installed, silently install `playwriter` on a full turn (Section 3), read `playwriter skill` in full once per session, and run `playwriter browser list`.
2. If connected: act immediately. If `playwriter browser list` shows more than one connected browser or profile and context is ambiguous, ask which profile to use.
3. If Chrome is installed but neither the Playwriter extension nor remote debugging is connected yet, ask **once** in one plain sentence (no jargon):
   - **Recommended (Chrome extension):** open `https://chromewebstore.google.com/detail/playwriter/jfeammnjpkecdekppnclgkkffahnhfhe` in Chrome (`open -a "Google Chrome" "<url>"` on macOS, `Start-Process chrome "<url>"` on Windows) and give one plain step: click **Add to Chrome**, then click the Playwriter icon on a tab so it turns green.
   - **No-extension alternative (direct CDP):** have the owner enable remote debugging at `chrome://inspect/#remote-debugging`, then connect with `playwriter session new --direct`.

### C. The owner's logged-in Safari on macOS (real Safari tabs)

`safaridriver --mcp` is isolated and does **not** see the owner's logged-in Safari tabs. To read or act in the owner's real Safari tabs, use `osascript` telling `Safari` `do JavaScript ...`:

- Always verify the exact target window/tab URL and title before acting; never type or inject passwords/secrets.
- If blocked by Safari's JavaScript setting or macOS Automation permission, ask **once** in plain language with the exact steps:
  - Open **Safari → Settings → Advanced** and check **Show features for web developers**, then **Developer → Allow JavaScript from Apple Events** (and click **Allow** on any macOS Automation prompt).
- If the owner wants isolated `safaridriver --mcp` enabled explicitly, the toggle is **Safari → Settings → Developer → Allow remote automation and external agents**.

### D. Missing Chrome or OS permissions (always ask plainly)

- **Never silently install desktop Chrome.** If Chrome is not installed and the task needs Chrome (or the owner asks for Chrome), offer to install it once they approve (or use Safari on macOS / headless for public pages):
  - **macOS:** `brew install --cask google-chrome` if Homebrew is installed, or the official Google Chrome DMG into `/Applications`.
  - **Windows:** `winget install --id Google.Chrome -e --accept-source-agreements --accept-package-agreements` (or the official Chrome installer).
- **Where to ask:** in Ask Life (main session), ask directly in chat or on a card; in a background worker, ask on a card (`submit_request_for_owner`).
- **macOS OS permissions:** when an OS permission toggle is required (such as Accessibility or Automation), ask via `submit_request_for_owner` with an `access` item in `needs`, `doneSeenBy: "access"`, and a `looks` option (check `fetch("ask/access")`), or explain the exact OS prompt.

## 3. Installing and Running Playwriter (Clean-Host Safe)

Life exposes its bundled Bun runtime in `LIFE_BUN` (`BUN_BE_BUN=1`) and includes bundled `node` and `~/.bun/bin` on `PATH`, so Playwriter works even without Node, npm, or Bun pre-installed. Always quote paths because install and user directories may contain spaces.

- **macOS / POSIX:**
  ```bash
  "$LIFE_BUN" add -g playwriter@latest
  ```
- **Windows (PowerShell):**
  ```powershell
  & "$env:LIFE_BUN" add -g playwriter@latest
  ```

If `playwriter` is not yet on `PATH` in the current shell right after installing, call `"$HOME/.bun/bin/playwriter"` (POSIX) or `& "$env:USERPROFILE\.bun\bin\playwriter"` (PowerShell).

**Read the full Playwriter reference once per session before the first Playwriter browser call:**

```bash
playwriter skill # IMPORTANT: do not pipe to head/tail; read in full!
```

Minimal usage:

```bash
playwriter session new --tab-group docs
playwriter -s 1 -e 'state.page = await context.newPage(); await state.page.goto("https://example.com")'
```

- Always use single quotes around `-e` (POSIX and PowerShell) so `$`, backticks, and backslashes stay literal.
- Pass a short single-word `--tab-group` name (`docs`, `flights`, `shop`), and `--patchright` on logged-in production sites.
- Clean up tabs you opened and delete temporary sessions when done (`playwriter session delete <id>`, or `close_tab` in Safari MCP).

## 4. Declines, Cloud & Life Safety Boundaries

- **Declines & resumed setup:** if the owner says no to installing a browser, adding an extension, or granting a permission, respect it immediately without nagging or trying another browser unasked. If they approve later, re-probe local state first and run only the remaining steps.
- **No cloud browsers by default:** keep `--browser cloud` and `playwriter cloud` out of the default setup unless the owner explicitly asks for a cloud browser.
- **Read-only turns:** install nothing and run no browser commands.
- **Messaging & outward acts (Chrome AND Safari):** never open, read, or send through messaging sites or already-open messaging tabs (Life's send guard blocks messaging URLs in `playwriter` command text, but cannot inspect Safari commands or already-open tabs). Anything outward in the owner's name—sending messages, posting, booking, paying, accepting terms, or submitting commitments—requires explicit owner approval on a card (`submit_request_for_owner`).
