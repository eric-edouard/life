---
name: web-automation
description: Default web automation skill shipped by Life. Browse websites, JS-heavy pages, and logged-in apps with minimal friction across Life's Vault sign-in cards, Chrome (Playwriter), macOS Safari (native safaridriver --mcp for isolated public pages and AppleScript for real logged-in tabs), and headless Chrome for public pages. Freely editable or removable; defer to any browser skill or tool the owner already prefers.
---

# Web Automation (Life Default Browser Skill)

This is Life's editable default skill for browser tasks (Playwriter workflow adapted from the MIT-licensed upstream Playwriter skill; see `LICENSE` beside this file). It is only a default: if the owner already configured or prefers another browser skill, CLI, or MCP server, use that instead. If the owner asks to edit, replace, disable, or remove this skill, honor that preference.

**Core principle:** technology disappears. Never stop with "I have no browser," and never burden the owner with CLI plumbing (`bun`, `playwriter`, MCP, CDP) unless they ask. Check what is locally ready first, silently set up CLI/headless tooling on full turns when needed, use Life's native Vault sign-in card whenever a password login is needed for reading/downloading, and only ask the owner in plain language when a desktop app install, browser extension click, or OS/Safari toggle genuinely requires them.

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

On macOS, if Safari is running and the owner uses Safari or needs real logged-in Safari tabs, probe real Safari scripting silently (checking `is running` first so probing does not launch Safari unexpectedly; note the first AppleScript control of Safari may trigger a macOS Automation prompt):

```bash
osascript -e 'if application "Safari" is running then tell application "Safari" to if (count of documents) > 0 then do JavaScript "String(1 + 1)" in front document'
```

## 2. Choose the Simplest Working Path

### A. Public pages (no login/cookies needed)

1. **Already connected Chrome** (`playwriter browser list` shows a live browser): use it directly.
2. **macOS built-in Safari MCP (`/usr/bin/safaridriver --mcp`)**: if available, drive an isolated Safari session over stdio JSON-RPC from shell (using `"$LIFE_BUN"` or `node` — zero downloads, zero MCP pre-config). Send `initialize` → `notifications/initialized` → `create_tab` (required before `navigate_to_url`; returns `handle`) → `get_page_content` / `page_interactions` → `close_tab` (passing `{ handle }`, then exit the process). Note: `safaridriver --mcp` runs an **isolated** session with no user cookies or logins. If it fails because remote automation is turned off, fall through to step 3 silently unless the owner specifically asked to use Safari.
3. **Silent headless fallback (Windows, or macOS without ready Safari MCP):** on a full turn, silently install Playwriter (Section 4) and headless Chrome for Testing (`playwriter browser install`), then run `playwriter session new --browser headless --tab-group <word>`. The owner gets their answer with zero prompts. Use headless only for plain public reads without CAPTCHAs: if a headless page hits a CAPTCHA or bot check, switch to a visible Chrome window before asking the owner (headless has no screen for remote control).

### B. Authentication & Life Vault (Logged-In Sites)

Pick the cleanest path for what the task actually needs:

1. **Already logged in on desktop Chrome or Safari?** Use that session directly—zero password prompts.
2. **Needs sign-in on a single HTTPS origin (reading invoices/receipts/portals, OR interactive booking/forms after owner approval — especially from iPhone or without the Chrome extension):**
   - Use **Life's native Vault `signin` card** (`fetch("ask/signin")`): submit `submit_request_for_owner` with `needs: [{ kind: "signin", url, account?, interactive? }]` and one option marked `signsIn: true`.
   - Set `interactive: true` only when the task needs you to click, fill non-password fields, select options, or submit on that exact origin (`act_on_signed_in_site`); omit it for read-only tasks (`read_signed_in_site`).
   - The owner gets a native iPhone/Android card with 1-tap Face ID saved logins, 1Password matches, AutoFill, and 2FA—no Chrome extension needed, and passwords never touch the model.
   - **Ask Life vs Worker rule:** `signin` cards are **worker-only** (`read_signed_in_site` and `act_on_signed_in_site` wake the asking worker's assignment alone). If you are in **Ask Life** (main session), hand the task to a registered agent via `forward_owner_ask_to_agent` so the worker can submit the `signin` card and finish the task.
   - **Capability & verification:** Once signed in, the worker has **30 minutes** on the card's **exact HTTPS origin** (`read_signed_in_site` for reading/downloading ≤10 MiB; `act_on_signed_in_site` for clicking/typing/selecting/pressing when `interactive: true`). **Always verify actual login success** on the first `read_signed_in_site` call: Life only observed the login form disappear—a lockout, CAPTCHA, or error page means the sign-in failed.
3. **Needs cross-origin SSO/OAuth (Google/Apple sign-in), passkeys, or CAPTCHAs where single-origin Vault cannot follow redirects:**
   - Use the owner's real Chrome (Section 2C) or real Safari (Section 2D). Before concluding the owner must do a checkout themselves, offer to complete the booking on their yes (`outgoing: true`, e.g. "Book it for me"), then check available sign-in paths (Vault `interactive: true`, Chrome Google SSO / 1Password, or Safari).
   - **Important distinction for `{ kind: "link" }` cards:** a `link` card (`{ kind: "link", url, vendor }`) opens on the owner's **phone**, which does **not** authenticate desktop Chrome or Safari. Reserve a manual payment `link` card for when you genuinely cannot complete the step (no saved card, bank transfer, or 3DS/checkout wall the owner must finish on their phone). When desktop Chrome or Safari needs their login, CAPTCHA, or passkey, ask them once in plain words to complete that step on their computer.
   - **CAPTCHAs & desktop checks (`showsComputer` + `computerFocus`):** Never attempt to solve or bypass a CAPTCHA yourself. Keep the page in a visible Chrome window on the active display, bring it to front, and submit a card with one `showsComputer: true` option (e.g. `"Solve CAPTCHA"`) plus one completion option (e.g. `"Done"`). When you can measure the widget's bounds in the browser, include optional `computerFocus: { x, y, width, height }` in normalized `0..1` fractions of the active display (`screen.width` / `screen.height`, adding `window.screenX/Y` and `(outerHeight - innerHeight)` chrome offset, padded ~15% and clamped inside `0..1`) so the phone zooms straight onto it; if bounds cannot be measured, omit `computerFocus` rather than blocking. When practical, watch the page in Playwriter (e.g. `waitForFunction` for the challenge clearing or URL advancing) and `withdraw` the card with a short `why` (e.g. `"CAPTCHA solved"`) so the phone auto-dismisses as soon as it clears.

### C. The owner's logged-in Chrome (Playwriter)

1. If Chrome is installed and Playwriter is not yet installed, silently install `playwriter` on a full turn (Section 4), read `playwriter skill` in full once per session, and run `playwriter browser list`.
2. **Chrome closed, or open on another profile, is yours to fix, not a reason to stop or ask.** An extension connects only while its profile has a window. Open that profile by its Google account, then list again after a few seconds:
   - **macOS:** `open -g -na "Google Chrome" --args --profile-email=<account>` (`-g` keeps it in the background; it works with Chrome already running)
   - **Windows:** `Start-Process chrome '--profile-email=<account>'`
   - Account unknown: read the names with a computer-use tool, in the **Profiles** menu on macOS or behind the profile button in the toolbar on Windows. Check the account the connected browser reports before acting.
   - One browser tool still not connected (Claude in Chrome, say) proves nothing about another: try Playwriter, then a computer-use tool on that window. Target a window by its id: `osascript` can reach another running copy of Chrome.
3. If connected: act immediately. If `playwriter browser list` shows more than one connected browser or profile and context is ambiguous, ask which profile to use.
4. If the right profile is open and neither the Playwriter extension nor remote debugging is there, and no other tool reaches that window, ask **once** in one plain sentence (no jargon):
   - **Recommended (Chrome extension):** open `https://chromewebstore.google.com/detail/playwriter/jfeammnjpkecdekppnclgkkffahnhfhe` in Chrome (`open -a "Google Chrome" "<url>"` on macOS, `Start-Process chrome "<url>"` on Windows) and give one plain step: click **Add to Chrome**, then click the Playwriter icon on a tab so it turns green.
   - **No-extension alternative (direct CDP):** have the owner enable remote debugging at `chrome://inspect/#remote-debugging`, then connect with `playwriter session new --direct`.

### D. The owner's logged-in Safari on macOS (real Safari tabs)

`safaridriver --mcp` is isolated and does **not** see the owner's logged-in Safari tabs. To read or act in the owner's real Safari tabs, use `osascript` telling `Safari` `do JavaScript ...`:

- Always verify the exact target window/tab URL and title before acting; never type or inject passwords/secrets.
- If blocked by Safari's JavaScript setting or macOS Automation permission, ask **once** in plain language with the exact steps:
  - Open **Safari → Settings → Advanced** and check **Show features for web developers**, then **Developer → Allow JavaScript from Apple Events** (and click **Allow** on any macOS Automation prompt).
- If the owner wants isolated `safaridriver --mcp` enabled explicitly, the toggle is **Safari → Settings → Developer → Allow remote automation and external agents**.

### E. Missing Chrome or OS permissions (always ask plainly)

- **Never silently install desktop Chrome.** If Chrome is not installed and the task needs Chrome (or the owner asks for Chrome), offer to install it once they approve (or use Safari on macOS / headless for public pages):
  - **macOS:** `brew install --cask google-chrome` if Homebrew is installed, or the official Google Chrome DMG into `/Applications`.
  - **Windows:** `winget install --id Google.Chrome -e --accept-source-agreements --accept-package-agreements` (or the official Chrome installer).
- **Where to ask:** in Ask Life (main session), ask directly in chat or on a card; in a background worker, ask on a card (`submit_request_for_owner`).
- **macOS OS permissions:** when an OS permission toggle is required (such as Accessibility or Automation), ask via `submit_request_for_owner` with an `access` item in `needs`, `doneSeenBy: "access"`, and a `looks` option (check `fetch("ask/access")`), or explain the exact OS prompt.

## 3. Declines, Cloud & Life Safety Boundaries

- **Never ask for passwords or 2FA codes in chat or card notes** (enforced in code on `signin` cards; never ask in plain text anywhere).
- **Task-wide sign-in declines:** if the owner declined a `signin` card or said no to signing in on a task, respect it across **every** browser and route (do not work around it via Playwriter, Safari, another account, email codes, or password resets; only independent already-available evidence stays usable).
- **Setup declines & resumed setup:** if the owner says no to installing a browser, adding an extension, or granting a permission, respect it immediately without nagging or trying another browser unasked. If they approve later, re-probe local state first and run only the remaining steps.
- **No cloud browsers by default:** keep `--browser cloud` and `playwriter cloud` out of the default setup unless the owner explicitly asks for a cloud browser.
- **Read-only turns:** install nothing, sign in nowhere, and run no browser commands.
- **Outward acts (Chrome AND Safari), already-open tabs included:** anything outward in the owner's name—sending messages, posting, booking, paying, accepting terms, or submitting commitments—requires explicit owner approval on a card (`submit_request_for_owner`), except mail and messages the owner's own instructions say to send without asking.

## 4. Installing and Running Playwriter (Clean-Host Safe)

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
- Clean up tabs you opened and delete temporary sessions when done (`playwriter session delete <id>`, or `close_tab({ handle })` in Safari MCP).
