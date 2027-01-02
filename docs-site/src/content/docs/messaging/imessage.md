---
title: iMessage
description: Read and send iMessage on Mac, and enable reactions, replies, edits, unsends, read receipts, and typing.
code:
  - apps/server/src/sources/imessage/*.ts
---

Life reads your Apple Messages history without changing it and sends approved text and files through Apple's Messages app. After you run a live check, Life also enables reactions, replies, edits, unsends, read receipts, and typing.

> **Note:** iMessage works on a Mac only.

## Default permissions and actions

- **Reading**: With **Full Disk Access**, Life reads Messages and SMS directly from your Mac's Messages store. Life does not copy iMessage into its own archive.
- **Sending**: With **Automation** permission, Life sends approved text and files through Messages. Sent files copy to a temporary folder in your Pictures folder and are removed after sending.
- **New people**: Life can start an iMessage with a phone number or email address you have never written to. You approve it on a card first. If they do not use iMessage, nothing is sent and the card opens again; Life never sends the first message as SMS.

## Enable replies, reactions, edits, and unsends

Grant **Accessibility** permission in macOS System Settings, then run the live check from Life:

1. Tap to start the check. It runs only on your tap.
2. In your note-to-self iMessage chat, Life sends "Life automation check", reacts, unreacts, replies, edits, unsends both messages, marks read, and checks typing.
3. Life leaves those test messages out of memory and enables only the actions that passed.

| Action | Window |
| --- | --- |
| Edit a sent iMessage | Within 15 minutes, up to 5 edits |
| Unsend a sent iMessage | Within 2 minutes |

> **Note:** If a macOS update breaks Messages automation, Life disables affected actions until you run the check again.

## Privacy and security

- Reads: Your Mac's Messages store, read-only.
- Stored: No archive copy of iMessage. Life stores which automation actions passed and the IDs of its test messages on your Mac.
- Leaves your computer: Approved messages, sent files, and "Life automation check" messages leave through Apple Messages. Text used for memory or drafts goes to your AI provider.
- Who approves: You grant **Full Disk Access**, **Automation**, and **Accessibility** in macOS, tap to run the live check, and approve sends.
- Turn it off: Turn off iMessage in **Settings → Privacy → Data sources**, or revoke permissions in macOS System Settings.
- Limits: Because Life does not archive iMessage, unsent messages are not kept. Read receipts and typing stay off until you turn them on.

## Next steps

- [Read and reply](read-and-reply.md): compare iMessage actions with other connected chat networks
- [Deleted and edited messages](deleted-and-edited-messages.md): see which sources Life archives locally and which it misses
