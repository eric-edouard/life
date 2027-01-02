---
title: Deleted and edited messages
description: Which edited and deleted messages Life archives locally, and which sources or cases it misses.
code:
  - apps/server/src/host/processes/archive.ts
  - apps/server/src/sources/bridges/bridged-copy.ts
  - apps/server/src/sources/whatsapp/whatsapp-bridge-copy.ts
  - apps/server/src/sources/archive/archive-store.ts
  - apps/server/src/sources/archive/archived.ts
  - apps/server/src/sources/mail/gmail-copy.ts
---

Life keeps edited and deleted messages from linked messaging networks and Gmail once it copies them into its archive on your computer. It misses anything deleted before that copy runs, and does not archive iMessage or Apple Mail.

## How archiving works

- **Linked bridges**: Life copies events from linked bridges about every 5 seconds, and faster when new chat activity wakes it.
- **Version history**: Each edit or deletion is stored as a new version in Life's local archive, keeping earlier versions readable in Life.
- **Gmail**: Life polls Gmail about once a minute. Messages already copied stay in the archive even if later deleted in Gmail.

## Unarchived messages

| Case | Why |
| --- | --- |
| Deleted before it reached the computer | The local bridge never received it |
| Computer asleep or offline | Life cannot copy while asleep. On Windows, quitting Life stops bridges |
| iMessage | Read directly from Messages, with no archive copy |
| Apple Mail | Read in place, with no archive copy (unlike Gmail) |
| View-once media and some group-admin deletions | The network or bridge does not deliver a copy Life can keep |

## Privacy and security

- Reads: Messages, edits, and deletions from linked bridges and Gmail.
- Stored: Every version, in archive files on your computer. See [Storage and encryption](../privacy-and-security/storage-and-encryption.md).
- Leaves your computer: Archiving sends nothing out. Later, memory processing sends redacted text to your AI provider.
- Who approves: You choose which networks and accounts to connect.
- Turn it off: Turn off a source in **Settings → Privacy → Data sources**, or remove the network. Existing archive copies stay on your computer.
- Limits: Deleting something from memory hides it in Life. It stays in the archive. See [Deletion and retention](../privacy-and-security/deletion-and-retention.md).

## Next steps

- [Message version history](../how-its-built/privacy/every-version-of-a-message.md): how Life records edits and deletions in its local archive
- [Deletion and retention](../privacy-and-security/deletion-and-retention.md): how deleting from memory differs from the local archive
- [Set up a pendant](../voice-and-recordings/set-up-a-pendant.md): capture spoken conversations alongside your messages
