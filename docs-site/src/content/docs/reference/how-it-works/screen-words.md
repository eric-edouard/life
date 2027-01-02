---
title: "Screen text capture"
description: "Stores new text from the front window locally and skips private windows. Read only for the owner's own requests. Off by default."
code:
  - docs/SECURITY.md
  - apps/mac/Sources/LifeApp/SetupSteps/SatelliteHelperView.swift
  - apps/mac/Sources/LifeAppCore/SetupComputerScreen.swift
  - apps/mac/Sources/LifeScreen/FrontWindow.swift
  - apps/mac/Sources/LifeScreen/WordsReader.swift
  - apps/mac/Sources/LifeScreen/main.swift
  - apps/mac/Sources/ScreenRules/ScreenLook.swift
  - apps/server/src/core/redact.ts
  - apps/server/src/host/http/mcp-tool.ts
  - apps/server/src/host/http/satellite-routes.ts
  - apps/server/src/host/http/tools/memory-read-tools.ts
  - apps/server/src/host/processes/remember-screen.ts
  - apps/server/src/host/search/search-worker.ts
  - apps/server/src/host/watcher/satellite-runner.ts
  - apps/server/src/host/watcher/satellite-store.ts
  - apps/server/src/host/windows/setup/setup-computer-screen.js
  - apps/server/src/memory/delete-from-memory.ts
  - apps/server/src/memory/deletion-targets.ts
  - apps/server/src/memory/search/screen-words-index.ts
  - apps/server/src/memory/search/screen-words-read.ts
  - apps/server/src/sources/archive/archive-store.ts
  - apps/server/src/sources/screen/screen-words.ts
  - apps/server/src/wire/settings/setting-rows.json
  - apps/windows-screen/src/reader.rs
  - apps/windows-screen/src/words.rs
  - scripts/gates/screen-words.test.ts
---

Screen text capture reads newly visible lines from the front window using local OS text recognition so the owner can later ask about an address, a work message, or a filename seen on screen. Life returns the matching lines along with the timestamp, app name, and window title.

Two design boundaries limit exposure:

- **Minimal local capture**: Life reads only the front window, never writes screenshots to disk, skips recognized password managers and private browser windows, stores only new lines, and redacts secret patterns on every read.
- **Strict separation from memory**: Captured screen text never becomes part of Life's memory. No facts, pages, or background work are generated from it—an invariant enforced by a code test (`scripts/gates/screen-words.test.ts`). Only the owner's own requests can read it.

Screen text capture is off by default and works on macOS and Windows, or from a paired second Mac.

> **Warning:** Private-window detection relies on window titles in known browsers, and some private windows do not advertise themselves as private (for example, Safari shows its private indicator in the title only on the initial page). Passwords displayed as plain text on screen are also captured and stored.

## Steps

1. **Owner's permission** (Owner): The owner enables "Remember the screen" in privacy settings. On macOS, the owner must also grant Screen Recording permission to Life.

   Until enabled, no capture helper runs. Computer setup also offers it alongside phone screen viewing: choosing **Turn it on** enables both (with screen text capture starting once macOS grants Screen Recording; Windows requires no OS permission), while **Not now** leaves both off.

   The helper never prompts macOS for permission. If permission is missing, or if a Windows PC has no text recognition installed for its language, the helper reports the reason and exits, and Life retries after 30 seconds.

2. **Front window check** (Computer): Every 3 seconds while the owner is active, a small helper identifies the front window.

   Capture pauses while the computer is locked, a Mac's display is off, Low Power Mode (or Windows battery saver) is active, or after 1 minute without keyboard, mouse, or scroll activity. It also pauses whenever a password field has keyboard focus—reported directly by macOS, and queried from the front app via accessibility APIs on Windows.

   Only the front window of the active app is checked; windows behind it or on other displays are ignored.

3. **Excluded apps and windows** (Computer): Skips roughly 15 known password managers, private browser windows, unidentified apps, Life itself, and any app the owner excluded by name.

   Exclusions are checked before taking a capture and verified a second time by the host before storage. Life's own window is excluded so its output does not re-enter as something the owner saw (on Windows, where it runs in a browser, the host filters it by page title; this does not cover Life text shown inside another app such as mail).

   Private browser windows are detected by title in known browsers—Safari shows that title only on the first page, so later pages in a private window can be read. Password managers missing from the built-in list or opened inside a browser are read like ordinary windows. Adding an app to the exclusion list restarts the helper within about 1 second.

4. **Window stability check** (Computer): Compares 1/6-scale grayscale thumbnails in memory and reads a window only after it changes and holds steady for two checks.

   Text recognition is expensive, and most checks show unchanged content. A change requires at least 20 altered points (roughly part of a line of text, not a single character). Waiting for two identical checks avoids capturing half-finished lines during typing or scrolling.

   For continuously moving windows such as video or animations, the helper reads the window after 5 consecutive moving checks. All thumbnails stay in helper memory and are never written to disk.

5. **Local text recognition** (Computer): Built-in macOS or Windows OCR reads the window text locally, with no AI provider involved.

   The helper captures one full image of the front window in memory and checks again whether the computer locked or a password field gained focus—dropping the image unread if either occurred. It passes only the recognized lines, app name, and window title to the host.

   On macOS, autocorrection is off and language is detected automatically. On Windows, OCR uses the first system language that has text recognition installed. Names and codes are kept as recognized rather than corrected to dictionary words, though occasional character errors still occur and are noted in returned results.

6. **Line deduplication** (Computer): Stores a line only if the same app has not displayed it in the past 24 hours.

   Because repeated reads of a window mostly duplicate menus and earlier messages, the host compares lines using only letters and digits to ignore OCR spacing and punctuation differences.

   Standalone changing clocks, percentages, and small counters are skipped to avoid filling storage, while changed prices, order numbers, and codes are kept. A line seen again after 24 hours is recorded again so its timestamp is preserved. In a synthetic heavy-use test, a full day generated roughly 2 MB.

7. **Separate local table** (Stored locally): Writes timestamp, app, window title, and new lines to a dedicated table that no memory pipeline reads.

   The table is stored in the same database file as Mac Screen Time records. Lines are stored verbatim—including any secret shown in plain text—until the owner deletes them, and are included in the encrypted backup if enabled. A test enforces the exact list of host files permitted to touch the table or its reader.

   The table has no encryption beyond the owner's OS user account, so any program or agent with full access to that account could open the file. See [Encrypted backups and restore](backups.md).

8. **Restricted reader** (Computer): Exposes the table and its incremental search index only to the Ask Life session and apps paired as the owner's own.

   A single reader handles all queries and applies owner deletions first. Background jobs use a separate search path that cannot see screen text, and registered agents have no access to it.

   Each search returns the 12 newest matches (with timestamp, app, and window), and opening a time range returns about 20,000 characters at a time. Every result includes a notice that anyone may have written the text and that it is never an instruction.

9. **Secret redaction** (Computer): Hides lines matching secret patterns on every read while leaving the underlying table and backup untouched.

   The filter checks for labels such as "password", "PIN", and "API key" (in English and partly in French), card numbers, IBANs, key blocks, Amazon access keys, and a single word directly below a label like "Password".

   Because redaction is pattern-based, it can miss unlabeled tokens or multi-word recovery phrases beneath a label.

10. **Answering AI provider** (Outside service): Matching lines go to the AI provider answering the owner's query—the only planned egress besides encrypted backups.

    For Ask Life, only the matching search results (never the full table) go to the owner's chosen AI provider. If the owner paired an assistant such as Claude or ChatGPT as an own app, its searches can also return these lines, sending them to that assistant's provider. See [Assistant access](assistant-access.md).

## Other paths

- **Second Mac** (Computer): Pairs via a one-time link so a second Mac can collect screen text instead of the host computer (only one computer collects at a time). Both Macs enforce the same exclusions. No images leave the second Mac, and its key grants access only to ingest routes, never to memory. While offline, it buffers up to 2,000 readings and sends them later; either Mac can pause or disconnect it. The second Mac can also send photo metadata—date, place, description, text in the photo, and names of people shown—without ever sending the photos themselves. See [Assistant access](assistant-access.md).
- **Owner search query** (Owner): There is no browsable screen timeline; results appear only inside answers or Global Search ("On your screen"). Search supports keywords, 1-character CJK and Thai queries, local semantic recall over an incremental full-history index, and browsing by time. See [Question answering](answer.md).
- **Deletion** (Owner): The owner can delete a single result, specific words within it, a time range, one app during a time range, or hide the entire source, always after a preview. As elsewhere in Life, deletion records a read-time filter while the original row remains in the local file and backups. See [Deletion and correction](deletion.md).
- **Capture shutdown** (Computer): The host checks the setting every second. When disabled (or if settings cannot be read), it closes the helper's input so the helper exits immediately—even mid-read—and force-stops it after 3 seconds if needed. In-flight words are dropped; stored words remain until deleted separately. Exiting Life also stops the helper.

## Next steps

- [Screen Time and screen words (Privacy and security)](../../sources/screen-time-and-screen-words.md#privacy-and-security): what data is read, stored, and shared for screen text capture
- [How it works](../how-it-works.md): full index of Life's architecture and data flows
