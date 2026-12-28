---
title: Every version of a message
description: How does Life keep a message that was edited or deleted?
---

A chat app shows only the latest state of a message. Life's archive adds a row for each state it receives, so an edit or a deletion does not remove the earlier text.

<!-- visual: message-versions -->

## The path of one message

1. A bridge receives it as a linked device of the owner's account, and passes it to Synapse, a Matrix server that listens only on the owner's computer.
2. Synapse numbers each event. Life turns off its cleanup of deleted content (`redaction_retention_period: null`), so the original text waits there.
3. The archive process reads events after its saved position every 5 seconds. Another process can ask for a copy sooner, at most once a second for each network.

This covers WhatsApp, LINE, Instagram, Messenger, Telegram and LinkedIn. Each has its own SQLite file in the archive.

## What each event adds

| Event | New row in `messages` |
| --- | --- |
| Message | Its text |
| Edit | The new text, under the original message's id |
| Deletion | An empty text, marked deleted |

Readers take the last version that is not a deletion, with or without text, and add the deletion mark. The Messaging page can also list the texts of an edited message.

## How copying resumes after a stop

For most networks, one database transaction saves the rows and the new position. After a crash, either both exist or neither does. One pass reads up to 5,000 events, and stops at the last position Synapse has published.

WhatsApp keeps its position in a separate file and reads up to 500 events per pass. After a crash, Life first checks whether the prepared rows were saved, then continues.

An event that cannot be parsed is logged and passed over.

## What Life misses

- A message deleted before the bridge received it, for example while the computer was off.
- Messages beyond the 500 per chat that a bridge requests after an interruption.
- View-once media, and anything else the network does not give a linked device.
- Earlier versions in iMessage and Apple Mail. Life reads those in place and does not archive them.

When the owner deletes something from Life, the archive also keeps its rows. See [Deleting a memory](deleting-a-memory.md).

## In the code

- `apps/server/src/host/processes/archive.ts`: the 5-second loop
- `apps/server/src/sources/bridges/bridged-copy.ts`: events to versions, and the position
- `apps/server/src/sources/whatsapp/whatsapp-bridge-copy.ts`: the same for WhatsApp
- `apps/server/src/sources/archive/archive-store.ts`: tables and writes
- `apps/server/src/sources/archive/archived.ts`: which version is shown

Privacy and security: what this reads, stores and sends, and how to turn it off, is in [Deleted and edited messages](../../messaging/deleted-and-edited-messages.md#privacy-and-security).

More detail: [How messages arrive](../../reference/how-it-works/messages-in.md).
