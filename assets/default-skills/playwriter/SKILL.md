---
name: playwriter
description: Default browser automation skill shipped by Life. Control Chrome (the owner's own logged-in Chrome via the Playwriter extension or direct CDP, or headless Chrome for public pages) using Playwright code snippets in a stateful local JS sandbox. Use for websites, JS-heavy pages, login walls, or browser tasks unless the owner prefers another browser skill or tool. ALWAYS load this skill before running playwriter commands.
---

# Playwriter (Life Default Browser Skill)

Playwriter is Life's default browser automation skill, adapted from the MIT-licensed upstream Playwriter skill (`LICENSE` beside this file). It is only a default: if the owner already configured or prefers another browser skill or tool (such as Safari automation or another browser CLI/MCP), use that instead. If the owner asks to switch away from, disable, or remove Playwriter, honor that preference.

## 1. Check Locally First (Zero Downloads Before Approval)

Before installing or downloading anything, check what is already on this computer:

- **macOS / POSIX:**
  ```bash
  command -v playwriter || true
  ls -d "/Applications/Google Chrome.app" "$HOME/Applications/Google Chrome.app" 2>/dev/null || true
  ```
- **Windows (PowerShell):**
  ```powershell
  Get-Command playwriter -ErrorAction SilentlyContinue
  Get-ChildItem "$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe" -ErrorAction SilentlyContinue
  ```

Only if `playwriter` is **already installed locally**, inspect connected browsers with:

```bash
playwriter browser list
```

**Do NOT run `bunx`, `npx`, `"$LIFE_BUN" x`, or any installer before asking the owner**, because those download and execute remote packages.

## 2. Ask for Approval Cleanly Whenever Blocked

Never stop with "I have no browser." If anything is missing (Playwriter CLI, Google Chrome, the Playwriter Chrome extension, Chrome remote debugging, or an OS permission), explain in plain, non-technical words what is missing and ask one consolidated approval:

- In Ask Life (main session), ask directly in chat or on a card.
- In a background worker, ask on a card (`submit_request_for_owner`).
- On macOS, when an OS permission toggle is required (such as Accessibility or Automation), ask via Life's `access` card (`submit_request_for_owner` with an `access` item in `needs` and `doneSeenBy: "access"`) or explain the exact OS prompt.

Offer the simplest path that fits the task:

1. **Public pages (no login/cookies needed):** offer to install Playwriter and headless Chrome for Testing (`playwriter browser install`, then `playwriter session new --browser headless`). This needs zero clicks on their computer and works even when they ask from their phone.
2. **The owner's own Chrome (logged-in sites, cookies, extensions):**
   - If Chrome is not installed, offer to install Google Chrome once they approve:
     - **macOS:** install via `brew install --cask google-chrome` if Homebrew is available, or download and install the official Google Chrome DMG into `/Applications`.
     - **Windows:** `winget install --id Google.Chrome -e --accept-source-agreements --accept-package-agreements` (or the official Chrome installer).
   - Once Chrome is installed, connect Playwriter via either:
     - **Playwriter Chrome extension (recommended):** open `https://chromewebstore.google.com/detail/playwriter/jfeammnjpkecdekppnclgkkffahnhfhe` in Chrome (`open -a "Google Chrome" "<url>"` on macOS, `Start-Process chrome "<url>"` on Windows) and give one plain instruction: click **Add to Chrome**, then click the Playwriter icon in Chrome's toolbar on a tab so it turns green.
     - **Direct CDP alternative (no extension):** have the owner enable remote debugging at `chrome://inspect/#remote-debugging`, then connect with `playwriter session new --direct`.

**Rules for approval and declines:**
- **Decline:** if the owner says no to installing Playwriter, Chrome, an extension, or granting a permission, respect it immediately. Do not retry automatically or install another browser tool unasked; answer with non-browser tools if possible or report what stays blocked.
- **Resumed setup:** if the owner approves on a later turn, re-check local state first and run only the remaining steps.
- **No cloud browsers by default:** keep `--browser cloud` and `playwriter cloud` out of the default setup unless the owner explicitly asks for a cloud browser.

## 3. Install and Run After Approval (Works Without Developer Tools)

Life exposes its bundled Bun runtime in `LIFE_BUN` (with `BUN_BE_BUN=1`) and includes bundled `node` and `~/.bun/bin` on `PATH`, so Playwriter works even when Node, npm, or Bun are not installed by the user. Always quote paths because install and user directories may contain spaces.

Install persistently so future sessions can call `playwriter` directly:

- **macOS / POSIX:**
  ```bash
  "$LIFE_BUN" add -g playwriter@latest
  ```
- **Windows (PowerShell):**
  ```powershell
  & "$env:LIFE_BUN" add -g playwriter@latest
  ```

If `playwriter` is still not on `PATH` in the current shell after installing, invoke it directly from `"$HOME/.bun/bin/playwriter"` (POSIX) / `& "$env:USERPROFILE\.bun\bin\playwriter"` (PowerShell), or run `"$LIFE_BUN" x playwriter@latest ...` / `& "$env:LIFE_BUN" x playwriter@latest ...` (or `bunx`/`npx` if installed).

## 4. Read Full Documentation (Once Per Session)

**Before the first `playwriter` browser command in a session, run:**

```bash
playwriter skill # IMPORTANT: do not pipe to head/tail; read in full!
```

This outputs the complete upstream Playwriter reference (timeouts, selector strategies, accessibility snapshots, rules, and pitfalls). You only need to run this once per session.

## 5. Minimal Usage & Multi-Profile Rules

```bash
playwriter session new --tab-group docs
playwriter -s 1 -e 'state.page = await context.newPage(); await state.page.goto("https://example.com")'
```

- **Always use single quotes** around `-e` (POSIX and PowerShell) so `$`, backticks, and backslashes stay literal inside JS code.
- **Always pass a short single-word `--tab-group`** name describing the task (`docs`, `flights`, `shop`).
- **Use `--patchright`** whenever driving production sites with the owner's account or credentials (`playwriter session new --tab-group shop --patchright`).
- **Multiple Chrome browsers or profiles:** if `playwriter browser list` shows more than one connected browser or profile, ask the owner which profile to use unless context makes it unambiguous.
- **Clean up:** close tabs you opened and delete temporary sessions when finished (`playwriter session delete <id>`).

## 6. Safety & Life Boundaries

- **Read-only turns:** install nothing and run no browser commands.
- **Messaging & outward acts:** never open, read, or send through messaging sites or already-open messaging tabs (Life's send guard blocks messaging URLs in command text, but cannot detect an already-open messaging tab). Anything outward in the owner's name—sending messages, posting, booking, paying, accepting terms, or submitting commitments—requires explicit owner approval on a card (`submit_request_for_owner`).
