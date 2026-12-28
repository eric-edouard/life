---
title: Message version history
description: How Life archives every received version of a bridged chat message across edits and deletions.
code:
  - apps/server/src/host/processes/archive.ts
  - apps/server/src/sources/bridges/bridged-copy.ts
  - apps/server/src/sources/whatsapp/whatsapp-bridge-copy.ts
  - apps/server/src/sources/archive/archive-store.ts
  - apps/server/src/sources/archive/archived.ts
  - apps/server/src/host/bridges/bridges.ts
---

Chat apps display only the latest state of a message. Life's archive appends a new row for each message, edit and deletion event it receives from bridged chat networks, preserving earlier text.

<!-- visual: message-versions -->

## Event capture

1. A bridge receives each event as a linked device of the owner's account and forwards it to Synapse, a local Matrix server listening only on the host.
2. Synapse assigns a sequential number to each event. Life sets `redaction_retention_period: null` so Synapse keeps original text after a deletion.
3. The archive process copies events after its saved position every 5 seconds. Another process can request an immediate copy, at most once per second per network.

This covers WhatsApp, LINE, Instagram, Messenger, Telegram and LinkedIn. Each network has its own SQLite database in the archive.

## Stored rows by event

| Event | New row in `messages` |
| --- | --- |
| Message | Message text |
| Edit | Updated text, linked to the original message id |
| Deletion | Empty text, marked as deleted |

Readers select the last non-deletion version, with or without text, and attach the deletion mark. The Messaging page can also list all stored versions of an edited message.

## Crash recovery and batching

For most networks, a single database transaction saves the new rows and the updated position, so after a crash either both persist or neither does. Each pass reads up to 5,000 events and stops at the last position Synapse has published.

WhatsApp stores its position in a separate file and reads up to 500 events per pass. After a crash, Life checks whether the prepared rows were saved before continuing.

Unparseable events are logged and skipped.

## Limits

- Messages deleted before the bridge received them, such as while the host was off.
- Messages beyond the 500 per chat that a bridge requests after an interruption.
- View-once media and anything else a network does not send to a linked device.
- Earlier versions in iMessage and Apple Mail, which Life reads in place without archiving.

When the owner deletes a record from Life's memory, the archive keeps its rows. See [Memory deletion](deleting-a-memory.md).

## In the code

- `apps/server/src/host/processes/archive.ts`: 5-second copy loop
- `apps/server/src/sources/bridges/bridged-copy.ts`: event-to-version mapping and position tracking
- `apps/server/src/sources/whatsapp/whatsapp-bridge-copy.ts`: WhatsApp event copying and position tracking
- `apps/server/src/sources/archive/archive-store.ts`: tables and writes
- `apps/server/src/sources/archive/archived.ts`: displayed version selection

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Deleted and edited messages](../../messaging/deleted-and-edited-messages.md#privacy-and-security).

More detail: [Message collection](../../reference/how-it-works/messages-in.md).
