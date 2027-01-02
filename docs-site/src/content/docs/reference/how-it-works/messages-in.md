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

Collects messages from six chat bridges, Gmail, iMessage and Apple Mail. Bridges and Gmail are copied into local archives that preserve edits and deletions; iMessage and Apple Mail are read where they are.

Because networks have no shared API, Life uses three collection paths: Matrix bridges on Mac or Windows for WhatsApp, LINE, Instagram, Messenger, Telegram and LinkedIn; direct read-only access to Apple's local databases on Mac for iMessage and Apple Mail; and Google sign-in polling for Gmail.

To preserve deleted messages, a local Matrix server receives bridged events first with deletion purging disabled, and an archive process copies new events into Life's databases every 5 seconds. On Mac the bridges and local server run outside the Life app via launchd; on Windows they run while Life is open.

iMessage and Apple Mail are Mac-only. Messages deleted before reaching the computer cannot be recovered.

## Steps

1. **Messaging network** (Outside service): Delivers new messages, edits and deletions from WhatsApp, LINE, Instagram, Messenger, Telegram or LinkedIn.

   The network treats the bridge as another device or web session of the owner. It therefore delivers new messages, edits and deletions, and also what the owner writes on the phone.

   Life depends on what the network delivers. A photo that can be viewed only once is not handed over. Life then stores that something was sent, but not its content.

2. **Per-network bridges** (Computer): Connects to each network as a linked device and translates messages into Matrix format, restarting after 10 seconds on exit.

   The bridges are existing open-source programs, most of them from the mautrix project. Life includes a fixed version of each and updates them with the app. The common format is Matrix, an open standard for chat, so the rest of Life needs to understand only one format.

   On macOS, all bridges and the local server run in one launchd background job outside the Life app, so closing Life does not stop them. On Windows, they run under the Life supervisor (`life bridge run`) while Life is open.

   After an interruption, a bridge asks its network for what it missed, up to 500 messages in each chat.

3. **Local Matrix server** (Stored on your computer): Stores every bridged event locally in Synapse without purging deleted message content.

   The server is Synapse, normally used to run a public chat service. Here it accepts connections only from the same computer and is not connected to other servers.

   Synapse normally erases the content of a deleted message after some days. Life turns this off. The original and its deletion therefore both wait for the archive, even if Life was closed for a long time.

4. **Periodic archive copy** (Computer): Copies events after the last saved cursor every 5 seconds with transactional tracking to prevent skips or duplicates.

   The local server numbers its events. The archive program remembers the last number it copied and asks for what follows, up to 5,000 events in one pass, or 500 for WhatsApp.

   For most networks, the messages and the new number are saved in one database transaction: either both exist or neither does. WhatsApp's position is kept in a separate file. After a crash, Life first checks whether the last group of messages was saved, and only then continues.

   One event that cannot be read is logged and passed over, so that it cannot stop all later messages. The networks are copied separately: a slow or broken one does not hold up the others. For WhatsApp, Life also checks that the same account is linked as before, so that two accounts are never mixed.

5. **Versioned message archive** (Stored on your computer): Stores each original message, edit and deletion marker as separate rows in per-source local databases.

   Each source has its own database file. A message has one row for each version: the original, every edit, and a mark that it was deleted.

   Readers receive the last version that still has text, with a mark if the sender deleted it. The owner can therefore read a deleted message and see that it was deleted.

   After the network and the owner's phone removed a message, this may be the only place where it exists. Life's code never deletes from it. When the owner deletes something from Life, another rule applies, which hides the words at every reading. See [Deletion and correction](deletion.md).

6. **Downstream arrival signal** (Computer): Signals unit building, draft withdrawal and agent waits when new messages are archived.

   The signal is another empty file that the archive touches. Life then adds the messages to the day's material after a pause of 5 seconds, so that ten quick messages cause one update. It also withdraws a draft if the owner already answered in the chat, and checks what agents wait for.

   Only new messages give this signal. A reaction updates the chat on the iPhone, but does not start this work. Imported old messages do not count as arrivals either. See [Message triage and agent start](attention.md).

## Other paths

- **Network sign-in** (Computer): Links a messaging account on Mac, PC or a paired phone through step-by-step bridge authentication.

   Every network signs in differently, but Life handles all of them with one exchange: the bridge names the next step, the owner answers it, and the bridge names the following one. The first network also installs the local message server, which takes some minutes. Telegram needs two keys that the owner creates on Telegram's website if the build carries none of its own.

   A paired iPhone or Android phone can add a new network or repeat sign-in over the private link to the computer.

   The answers go only to the bridge and are not stored by Life. LINE is the exception: Life keeps its email and password in a private file, to sign in again. A new WhatsApp link also asks for some history: at most 50 chats with 200 messages each. If WhatsApp accepts a phone linking code but does not finish within 1 minute, Life detects it from the bridge log and offers the QR code instead.

- **Instant arrival signal** (Computer): Watches the local Matrix server and signals the archive to copy that network immediately instead of waiting 5 seconds.

   The program keeps one request open, which the server answers as soon as something happens. It then touches a small empty file named after the network. The archive sees the change and copies only that network, at most once a second.

   The notice holds no message text. If it fails, nothing is lost, because the regular copy still comes. It covers the chats that Life's local account has joined. On a fresh install, Life runs the one-room join proof itself on the first invited bridged chat: if it succeeds, Life joins the other invited bridged chats; if it fails, portal joins switch off automatically. Sending into a chat joins that chat.

   The same program tells the phone which chats changed and who is typing. On a Mac it also watches the iMessage database for changes. It runs on both Mac and Windows.

- **iMessage and Apple Mail** (Computer): Reads Apple's local iMessage and Mail databases on Mac directly without copying them into Life's archive.

   Apple already stores both on the Mac, so no bridge is needed. The owner must give Life access to these files in the macOS settings (Full Disk Access). In Apple Mail, Life skips junk, trash and drafts, and any Google account that Life already copies.

   The price is that Life has no earlier versions here. When somebody unsends an iMessage, Life has only what Apple's file still contains.

   This source gives no arrival signal to the archive. The chat list notices a change in the iMessage file within about a second; the day's material is read again every 5 minutes.

- **Gmail polling** (Computer): Polls Gmail every minute for up to 200 new messages, then backfills 50 older messages per pass.

   New mail comes first: up to 200 messages for each account in one pass. When it is complete, the same pass copies 50 older ones. A large mailbox therefore fills slowly and never delays today's mail. Drafts and spam are left out.

   A mail that is later deleted in Gmail stays in the archive. Life stores the text and the names of the attached files, and downloads a file only when it must be read.

   If Google refuses or cannot be reached, only that account pauses: one minute at first, then twice as long each time, up to 15 minutes. The search for new mail starts one day before the last complete pass, so mail that Google shows late is still found.

- **Bridges on Windows** (Computer): Runs the same six messaging bridges and local Matrix server on Windows, feeding the same 5-second archive.

   Windows runs the same Matrix local server and mautrix bridges for WhatsApp, LINE, Instagram, Messenger, Telegram and LinkedIn, feeding the same archive every 5 seconds.

   Only iMessage and Apple Mail remain Mac-only.

- **Session expiry check** (You): Checks bridge sign-in status every 5 minutes and notifies the owner when a network ends a session.

   A network can end the session of a linked device at any time. Life then says so in one line at the top of the chat, such as “Instagram is signed out”. If a check fails, Life keeps the last known state, so that a short fault neither shows nor hides a request.

   For LINE, Life starts the sign-in itself with the stored email and password. The owner only enters the number shown by Life in the LINE app. Without an answer, Life tries again after 3 hours. A password that LINE refuses is forgotten.

   When the network is connected again, the bridge collects the missed messages, up to 500 in each chat. A message that was deleted in the meantime may be missing.

- **Copy failure tracking** (Computer): Records copy failures and marks a source broken after 1 hour while continuing to retry every 5 seconds.

   One failed pass means little, because a database can be busy for a moment. A long failure matters, because messages deleted meanwhile may be lost. So Life records when a failure began and when it ended, and shows it as a problem only after one hour. The nightly report lists it too.

   The record survives a restart of Life. A failure is therefore not forgotten because the program started again.

Privacy and security: [Connect a network](../../messaging/connect-a-network.md#privacy-and-security).

Next: [How it works](../how-it-works.md).
