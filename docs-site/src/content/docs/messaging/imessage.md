---
title: iMessage
description: Reading and sending iMessage on Mac, and enabling reactions, replies, edits, unsends, receipts and typing.
code:
  - apps/server/src/sources/imessage/*.ts
---

iMessage works on a Mac only. Life reads your Messages history without changing it, sends text and files through Apple's Messages app, and unlocks reactions, replies, edits, unsends, read receipts and typing after you run a live check.

## Default permissions and actions

- New people: Life can start an iMessage with a number or email you never wrote to. You approve it on a card first. If they don't use iMessage, nothing is sent and the card opens again. Life never sends the first message as SMS.
- Reading: Life reads Messages and SMS directly from your Mac's Messages store with **Full Disk Access**. Life does not copy iMessage into its own archive.
- Sending: Life sends approved text and files through Messages with **Automation** permission. Sent files copy to a temporary folder in your Pictures folder and are removed after sending.

## Unlock replies, reactions, edits and unsends

Grant **Accessibility** permission in macOS System Settings and run the live check from Life.

1. Tap to start the check. It runs only on your tap.
2. In your note-to-self iMessage chat, Life sends "Life automation check", reacts, unreacts, replies, edits, unsends both messages, marks read and checks typing.
3. Life leaves those test messages out of memory and enables only the actions that passed.

| Action | Window |
| --- | --- |
| Edit a sent iMessage | Within 15 minutes, up to 5 edits |
| Unsend a sent iMessage | Within 2 minutes |

If a macOS update breaks Messages automation, Life disables affected actions until you run the check again.

## Privacy and security

- Reads: Your Mac's Messages store, read-only.
- Stored: No archive copy of iMessage. Life stores which automation actions passed and the IDs of its test messages on your Mac.
- Leaves your computer: Approved messages, sent files and "Life automation check" messages leave through Apple Messages. Text used for memory or drafts goes to your AI provider.
- Who approves: You grant **Full Disk Access**, **Automation** and **Accessibility** in macOS, tap to run the live check and approve sends.
- Turn it off: Turn off iMessage in **Settings**, **Privacy**, **Data sources**, or revoke permissions in macOS System Settings.
- Limits: Because Life does not archive iMessage, unsent messages are not kept. Read receipts and typing stay off until you turn them on.

Next: [Read and reply](read-and-reply.md).
