---
title: Screen Time and screen words
description: Archiving macOS Screen Time, capturing front-window text with Remember the screen and what is excluded.
code:
  - apps/mac/Sources/LifeScreen/**
  - apps/mac/Sources/ScreenRules/ScreenLook.swift
  - apps/server/src/host/processes/remember-screen.ts
  - apps/server/src/sources/screen/**
  - apps/windows-screen/src/**
---

Screen Time tracks which apps and website domains you use on Mac and synced iOS devices, without recording page URLs or content. **Remember the screen** is off by default; when you turn it on, Life reads visible text from your front window on Mac or Windows so you can search what you saw.

## Screen Time (Mac only)

Life reads app usage from your Mac and synced iOS devices, plus Safari website domains, without recording full URLs or page content. Because macOS prunes its own Screen Time history after about a week, Life archives entries locally on your computer.

## Words on screen

Open **Settings → Computer → Remember the screen** to turn on screen text capture. macOS asks for **Screen Recording** permission; Windows needs no extra OS permission.

- **On-device recognition**: Life runs on-device text recognition on the front window, stores the extracted words, and discards the image.
- **Search-only use**: Life uses screen words only when you search or ask, not to build your memory.
- **Forget or exclude**: on the **Remember the screen** page, you can forget a recent time range or exclude specific apps.

## Excluded windows and apps

Life skips these windows and apps automatically:

- Life's own window, Life's browser pages, and iPhone Mirroring or Phone Link windows.
- Built-in password managers and credential prompts (including 1Password, Apple Passwords, Keychain Access, Bitwarden, Dashlane, LastPass, KeePassXC, Proton Pass, NordPass and others).
- Browser private or incognito windows when the window title marks them as private.
- Any app you add to your exclusion list.

## Privacy and security

- Reads: App and domain durations (Screen Time), or visible text from the active window (screen words).
- Stored: Stored locally on your computer. Screenshots are not saved to disk. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Screen Time text goes to your AI provider when building memory. Screen words leave only when you search or ask Life. A second Mac sends extracted text only, never screenshots.
- Who approves: You turn on **Remember the screen** and grant **Screen Recording** on Mac.
- Turn it off: Turn off **Remember the screen** in **Settings → Computer → Remember the screen**, or turn off Screen Time in **Settings → Privacy → Data sources**. Kept entries remain unless you forget or delete them.
- Limits: macOS Safari drops "Private Browsing" from its window title after leaving its start page, so Life can read text from a Safari private window. Plain-text secrets or an unlisted password manager can also be captured, especially on Windows where no permission prompt appears. Exclude sensitive apps.

## Next steps

- [History and imports](history-and-imports.md): set your history start date and import past exports
- [Choose sources](choose-sources.md): hide or turn off Screen Time and other sources
- [Storage and encryption](../privacy-and-security/storage-and-encryption.md): see where screen words and archives stay on your computer
