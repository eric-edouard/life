---
title: Mail, calendar, notes and calls
description: Syncing Apple Mail, Gmail, Google Calendar, Apple Notes, call logs and contacts, and when a custom Google client is needed.
code:
  - apps/server/src/sources/bridges/bridged-calls.ts
  - apps/server/src/sources/calendar/**
  - apps/server/src/sources/contacts/**
  - apps/server/src/sources/mail/**
  - apps/server/src/sources/notes/**
  - apps/server/src/sources/phone/**
  - apps/server/src/sources/shared/networks.ts
---

Life reads Apple Mail, Apple Notes and call history directly on Mac, and connects to Gmail, Google Calendar, Google Contacts and Google Tasks on Mac and Windows. Official releases include a Google sign-in client, so you need your own only if your build lacks one or your Google Workspace blocks it.

## Sources and sync methods

| Source | Platform | How Life reads it |
| --- | --- | --- |
| Apple Mail | Mac | Reads Mail in place with **Full Disk Access**. Skips accounts already connected via Gmail. Emails you approve go out through Mail for accounts that are not Google's |
| Gmail | Mac, Windows | Polls signed-in accounts about once a minute into a local archive, without drafts and spam. Mail later moved to Trash or Spam stays in the archive |
| Google Calendar | Mac, Windows | Reads events on demand for answers, plans and speaker naming. Not stored as a memory source |
| Apple Notes | Mac | Archives versions, checklist changes, deletions, restores and attachment details about every 5 seconds. Skips locked or undownloaded notes |
| Phone and FaceTime calls | Mac | Archives call logs (who, when, duration, audio or video). No call audio |
| Contacts | Mac, Windows | Reads Apple Contacts on Mac and Google Contacts while Gmail is connected |

Calls in WhatsApp, LINE, Messenger, Instagram and Telegram appear in their chats, on Mac and Windows.

## Several Google accounts

Open **Settings**, **Privacy**, **Data sources**, **Google accounts** to see, add or remove accounts. Life reads mail and contacts from every account. The calendar and tasks come from the one account chosen for each.

Removing an account deletes its sign-in from your computer. Life stops reading it and can't send from it. What Life already remembers stays.

## Custom Google sign-in client

When connecting Google, your browser opens for Gmail, Calendar, Tasks and Contacts. Tick every requested permission box; leaving one unticked causes Life to refuse the sign-in.

You need your own Google client only when:

- Your build of Life does not bundle a Google client (Life tells you when you try to connect).
- Your Google Workspace admin blocks third-party clients with an organization policy error.

## Privacy and security

- Reads: Enabled mail, notes, call logs, calendar events and contacts. Locked Apple Notes are skipped.
- Stored: Gmail, Apple Notes versions and call logs archive on your computer. Google tokens stay in a local keyring on your computer, never with Life's maker. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Google requests go directly from your computer to Google. Selected text goes to your AI provider.
- Who approves: You grant **Full Disk Access** on Mac and sign in to Google in your browser.
- Turn it off: Turn off sources in **Settings**, **Privacy**, **Data sources**, revoke **Full Disk Access** or remove an account in **Google accounts**.
- Limits: Messages deleted in Gmail or calls deleted in Phone stay in Life's archive once copied.

Next: [Photos, health and places](photos-health-and-places.md).
