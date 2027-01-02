---
title: Connect a network
description: Linking WhatsApp, LINE, Instagram, Messenger, LinkedIn and Telegram through local bridges, and the account risks.
code:
  - apps/server/src/host/bridges/bridges.ts
  - apps/server/src/host/bridges/linking-code-taken.ts
  - apps/server/src/host/bridges/network-sign-in.ts
  - apps/server/src/host/bridges/sign-in-browser.ts
  - apps/server/src/host/bridges/bridge-programs.ts
  - apps/server/src/sources/matrix/matrix-login.ts
  - apps/server/src/sources/matrix/matrix-remembered-sign-in.ts
  - apps/ios/Life/Settings/Areas/Messaging/MessagingNetworksPage.swift
  - apps/ios/Life/Settings/NetworkSignIn.swift
---

Link WhatsApp, LINE, Instagram, Messenger, LinkedIn or Telegram in **Settings**, **Phone**, **Text and messaging**, **Messaging networks**. Life connects through bridges on your computer. Third-party bridges can violate a network's terms of service, so your account could be signed out or restricted.

## Connect or reconnect

1. Open **Settings**, **Phone**, **Text and messaging**, **Messaging networks**.
2. Choose a network and tap **Connect**, **Reconnect** or **Sign in**, whichever Life shows.
3. Follow the sign-in steps:

| Network | Sign-in | Notes |
| --- | --- | --- |
| WhatsApp | QR code or phone code | First sync pulls up to 50 recent chats, 200 messages each. If WhatsApp takes a phone code without finishing within a minute, Life offers the QR code |
| Telegram | QR code or phone code, plus 2FA password | Needs your own Telegram API keys from my.telegram.org on your computer if not bundled |
| LINE | Email, password and PIN | LINE allows one desktop session, signing out your other LINE desktop app |
| Instagram, Messenger, LinkedIn | Temporary browser window | The window's data is discarded once you are signed in |

The first link installs Life's local messaging server on your computer. On Mac, bridges keep running after you quit Life. On Windows, they stop when you quit Life. Reconnecting catches up on up to 500 messages per chat.

## Account risk

Networks can sign out bridge sessions, request verification or restrict accounts under their terms. If signed out, reconnect in **Messaging networks**.

## Privacy and security

- Reads: Messages, edits, deletions, reactions and media from linked networks.
- Stored: Bridge data and sessions stay on your computer (encrypted only when folder encryption is on). LINE email and password are stored locally for automatic reconnect. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Traffic goes directly to each network. First setup downloads Python and server packages from Astral and PyPI.
- Who approves: You, on your computer or paired phone app. Connected assistants cannot link networks.
- Turn it off: Open **Settings**, **Phone**, **Text and messaging**, **Messaging networks**, choose the network and tap **Remove**, or unlink the session in that network's app. Archived messages stay on your computer.
- Limits: A linked session can send as you if malware runs as your computer user. Linking LINE signs out other LINE desktop apps.

Next: [iMessage](imessage.md).
