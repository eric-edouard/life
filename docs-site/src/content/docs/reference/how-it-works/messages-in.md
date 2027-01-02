---
title: "Message collection"
description: "Collects messages from six chat bridges, Gmail, iMessage and Apple Mail. Bridges and Gmail are copied into local archives that preserve edits and deletions; iMessage and Apple Mail are read where they are."
code:
  - apps/server/src/core/gog.ts
  - apps/server/src/host/bridges/bridge-check.ts
  - apps/server/src/host/bridges/bridges.ts
  - apps/server/src/host/bridges/linking-code-taken.ts
  - apps/server/src/host/bridges/network-sign-in.ts
  - apps/server/src/host/health/networks-to-sign-in.ts
  - apps/server/src/host/http/event-poll.ts
  - apps/server/src/host/integrations/integration-health.ts
  - apps/server/src/host/messaging/chat-sync.ts
  - apps/server/src/host/night/nightly.ts
  - apps/server/src/host/processes/archive.ts
  - apps/server/src/host/watcher/watch.ts
  - apps/server/src/memory/owner-requests/fix-owner-requests.ts
  - apps/server/src/sources/archive/archive-store.ts
  - apps/server/src/sources/archive/archived.ts
  - apps/server/src/sources/bridges/bridged-copy.ts
  - apps/server/src/sources/bridges/bridged-reads.ts
  - apps/server/src/sources/imessage/imessage-source.ts
  - apps/server/src/sources/imessage/imessage.ts
  - apps/server/src/sources/mail/gmail-archive.ts
  - apps/server/src/sources/mail/gmail-copy.ts
  - apps/server/src/sources/mail/mail-sources.ts
  - apps/server/src/sources/mail/mail.ts
  - apps/server/src/sources/matrix/matrix-homeserver.ts
  - apps/server/src/sources/matrix/matrix-login.ts
  - apps/server/src/sources/matrix/matrix-remembered-sign-in.ts
  - apps/server/src/sources/shared/networks.ts
  - apps/server/src/sources/whatsapp/whatsapp-bridge-copy.ts
  - apps/server/src/host/bridges/portal-joins.ts
  - apps/server/src/host/commands/chat-sync-command.ts
---

Life collects messages from six messaging networks, Gmail, iMessage, and Apple Mail using three collection paths tailored to how each source exposes data.

| Path | Sources | Platforms | Storage |
| --- | --- | --- | --- |
| Matrix bridges | WhatsApp, LINE, Instagram, Messenger, Telegram, LinkedIn | Mac, Windows | Copied into versioned local archives |
| Google sign-in polling | Gmail | Mac, Windows | Copied into a local archive |
| Direct read-only access | iMessage, Apple Mail | Mac only | Read in place from Apple's local databases |

To preserve edits and deletions on bridged networks, a local Matrix server receives events first with deletion purging turned off, and an archive process copies new events into Life's local databases every 5 seconds. On macOS, the bridges and local Matrix server run outside the Life app via launchd; on Windows, they run while Life is open. Messages deleted before reaching the computer cannot be recovered.

## Steps

1. **Messaging network** (Outside service): Delivers new messages, edits, deletions, and messages the owner sends from a phone across WhatsApp, LINE, Instagram, Messenger, Telegram, or LinkedIn.

   Each network treats the bridge as another linked device or web session. Life receives only what the network delivers: view-once photos are not handed over, so Life records that something was sent without storing its content.

2. **Per-network bridges** (Computer): Connect to each network as a linked device, translate events into Matrix format, and restart 10 seconds after an exit.

   Most bridges are open-source mautrix bridges bundled at fixed versions and updated alongside Life. Translating into the open Matrix standard lets the rest of Life handle one uniform message format.

   On macOS, all bridges and the local server run in a single launchd background job outside the Life app, so closing Life does not interrupt collection. On Windows, they run under Life's supervisor (`life bridge run`) while Life is open. After an outage, each bridge asks its network for up to 500 missed messages per chat.

3. **Local Matrix server** (Local storage): Buffers every bridged event locally in Synapse with deletion purging disabled.

   Synapse accepts connections only from the local computer and never federates with other servers. Normally Synapse erases deleted message bodies after a few days; Life turns that off so both the original message and its deletion wait for the archive even if Life was closed for a long time.

4. **Periodic archive copy** (Computer): Copies events past the last saved cursor every 5 seconds using transactional tracking to prevent skips or duplicates.

   The archive queries the local server by event sequence number, copying up to 5,000 events per pass (500 for WhatsApp). For most networks, messages and the updated cursor commit in a single database transaction. WhatsApp keeps its cursor in a separate file, so after a crash Life verifies whether the last batch was saved before continuing.

   Unreadable events are logged and skipped so one bad event cannot stall later messages. Networks copy independently, preventing a slow or broken network from blocking others. For WhatsApp, Life also verifies that the same account remains linked so two accounts never mix.

5. **Versioned message archive** (Local storage): Stores each original message, edit, and deletion marker as separate rows in per-source local databases.

   When Life reads a message, it returns the latest version that still has text along with a deleted flag if the sender removed it, letting the owner still view deleted messages.

   Once a network and phone remove a message, this archive may be the only surviving copy. Life's code never deletes rows from it; owner deletions instead hide text at read time. See [Deletion and correction](deletion.md).

6. **Downstream arrival signal** (Computer): Signals unit building, draft withdrawal, and agent waits when new messages are archived.

   The archive touches an empty signal file, triggering a daily-unit update after a 5-second debounce so bursts of messages coalesce into one update. It also withdraws open drafts if the owner already replied in that chat and checks active agent waits.

   Only new messages emit this signal. Reactions update the chat view on iPhone without triggering downstream work, and imported historical messages do not count as new arrivals. See [Message triage and agent start](attention.md).

## Other paths

- **Network sign-in** (Computer): Links messaging accounts on Mac, Windows, or a paired phone over the private link through a single step-by-step exchange.

  The bridge prompts for the next required input, the owner answers, and the bridge advances. Linking the first network also installs the local Matrix server, which takes a few minutes. Telegram requires two API keys created on Telegram's website if the build includes none.

  Sign-in answers go only to the bridge and are not stored by Life, except for LINE, where Life stores the email and password in a private file to re-authenticate automatically. A new WhatsApp link also requests initial history of up to 50 chats with 200 messages each. If WhatsApp accepts a phone linking code without completing within 1 minute, Life detects the stall in the bridge log and offers a QR code instead.

- **Instant arrival signal** (Computer): Watches the local Matrix server over a long-lived request and prompts the archive to copy that network immediately instead of waiting 5 seconds.

  When an event arrives, the watcher touches an empty file named after the network, prompting the archive to copy that network at most once per second. The notice carries no message text, and failures lose nothing because the 5-second poll still runs.

  Instant arrival covers chats that Life's local account has joined. On a fresh install, Life runs a one-room join proof on the first invited bridged chat: if it succeeds, Life joins the remaining invited portals; if it fails, portal joins turn off automatically. Sending into a chat joins it. The same process runs on Mac and Windows, notifies the phone of changed chats and typing indicators, and watches the iMessage database on macOS.

- **iMessage and Apple Mail** (Computer): Reads Apple's local databases directly on macOS without copying them into Life's archive.

  Reading these files requires **Full Disk Access** in macOS settings. In Apple Mail, Life skips junk, trash, drafts, and any Google account Life already copies via Gmail.

  Because Life does not keep a separate copy, it holds no prior versions: if someone unsends an iMessage, Life sees only what remains in Apple's database. These sources emit no archive arrival signal; the chat list detects iMessage changes within about 1 second, while daily units re-read every 5 minutes.

- **Gmail polling** (Computer): Polls Gmail every minute for up to 200 new messages per account, then backfills 50 older messages per pass.

  Prioritizing new mail ensures a large mailbox backfills gradually without delaying today's messages. Drafts and spam are excluded. Messages later deleted in Gmail remain in Life's local archive. Life stores message text and attachment names, downloading an attachment only when it needs to be read.

  If Google rejects a request or is unreachable, only that account backs off—starting at 1 minute and doubling up to 15 minutes. Each pass searches from 1 day before the last completed pass so mail surfaced late by Google is still captured.

- **Bridges on Windows** (Computer): Runs the same six mautrix bridges and local Matrix server on Windows, feeding the same 5-second archive.

  Only iMessage and Apple Mail remain Mac-only.

- **Session expiry check** (Owner): Checks bridge sign-in status every 5 minutes and notifies the owner when a network disconnects a session.

  When a network ends a linked session, Life shows a one-line banner at the top of the chat (such as “Instagram is signed out”). If a health check fails transiently, Life preserves the last known state so brief faults neither trigger nor hide alerts.

  For LINE, Life starts re-authentication using the stored email and password so the owner only enters the verification number in the LINE app; unanswered prompts retry after 3 hours, and a rejected password is forgotten. Once reconnected, the bridge fetches up to 500 missed messages per chat, though messages deleted during the outage may be missing.

- **Copy failure tracking** (Computer): Tracks archive copy failures across restarts and flags a source as broken after 1 hour while retrying every 5 seconds.

  Brief database locks resolve on their own, whereas prolonged failures risk losing deleted messages. Life records failure start and end timestamps, raises an alert after 1 hour, includes persistent failures in the nightly report, and preserves the failure window across restarts.

## Next steps

- [Connect a network](../../messaging/connect-a-network.md#privacy-and-security): privacy and security details for messaging bridges and mail
- [How it works](../how-it-works.md): overview of every subsystem in Life
