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

Chat apps display only the latest state of a message. Life's archive appends a new row for every message, edit, and deletion event received from bridged chat networks, preserving earlier text locally on the host.

<!-- visual: message-versions -->

## Event capture

Bridged chat archiving covers WhatsApp, LINE, Instagram, Messenger, Telegram, and LinkedIn, with one SQLite database per network in the archive.

1. A bridge receives each event as a linked device of the owner's account and forwards it to Synapse, a local Matrix server listening only on the host.
2. Synapse assigns a sequential number to each event. Life sets `redaction_retention_period: null` so Synapse keeps original text even after a deletion arrives.
3. The archive process copies new events after its saved position every 5 seconds. Another process can trigger an immediate copy, at most once per second per network.

## Stored rows by event

| Event | New row in `messages` |
| --- | --- |
| Message | Message text |
| Edit | Updated text, linked to the original message ID |
| Deletion | Empty text, marked as deleted |

When reading a chat, Life selects the last non-deletion version (with or without text) and attaches the deletion mark. The Messaging page can also list every stored version of an edited message.

## Crash recovery and batching

- **Most bridged networks**: A single database transaction writes both the new rows and the updated position, so after a crash either both persist or neither does. Each pass reads up to 5,000 events and stops at the last position Synapse has published.
- **WhatsApp**: Stores its position in a separate file and reads up to 500 events per pass. After a crash, Life checks whether the prepared rows were already saved before continuing.
- **Unparseable events**: Logged and skipped without stalling the loop.

## Limits

Life can archive only events that reach the bridge while the host is running:

- Messages deleted before the bridge received them, such as while the host was turned off
- Messages beyond the 500 per chat that a bridge requests after an interruption
- View-once media and anything else a network does not send to a linked device
- Earlier versions in iMessage and Apple Mail, which Life reads in place without archiving

> **Note:** Deleting a record from Life's memory leaves the archive rows intact. See [Memory deletion](deleting-a-memory.md).

## In the code

- `apps/server/src/host/processes/archive.ts`: 5-second copy loop
- `apps/server/src/sources/bridges/bridged-copy.ts`: event-to-version mapping and position tracking
- `apps/server/src/sources/whatsapp/whatsapp-bridge-copy.ts`: WhatsApp event copying and position tracking
- `apps/server/src/sources/archive/archive-store.ts`: tables and writes
- `apps/server/src/sources/archive/archived.ts`: displayed version selection

## Next steps

- [Deleted and edited messages](../../messaging/deleted-and-edited-messages.md#privacy-and-security): what message archiving reads, stores, and sends, and how to turn it off
- [Message collection reference](../../reference/how-it-works/messages-in.md): how bridged and direct message sources enter Life
- [Memory deletion](deleting-a-memory.md): how read-time memory deletion interacts with archived rows
