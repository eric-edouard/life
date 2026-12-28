---
title: "How messages arrive"
description: "How messages from WhatsApp, LINE, iMessage, Gmail and others reach Life, and why a message its sender deleted can still be read."
---

How messages from WhatsApp, LINE, iMessage, Gmail and others reach Life, and why a message its sender deleted can still be read.

The owner signs in to each messaging network once. From then on, Life receives the messages by itself and keeps them on the owner's computer. A message that its sender later edits or deletes keeps its earlier text there.

The networks offer no common way to read a person's messages, so Life uses three. For WhatsApp, LINE, Instagram, Messenger, Telegram and LinkedIn, a bridge on Mac or Windows connects like one more linked device. iMessage and Apple Mail are read in the files that Apple already keeps on the Mac. Gmail is copied through the owner's Google sign-in.

The main difficulty is time: a deleted message can only be kept if a copy existed before. So a small local message server receives everything first and does not erase deleted messages. A second program copies it into Life's own archive every 5 seconds. On a Mac the server runs outside the Life app and continues when Life is closed; on Windows it runs while Life is open.

iMessage and Apple Mail exist only on a Mac. On Windows, Life runs the same six messaging bridges plus Gmail. A message that was deleted before it reached the computer cannot be recovered.

[Open this mechanism on the interactive map](https://eric-edouard.github.io/life/how.html#tour=0&v=n%3Amessages-in).

## Steps

1. **Messaging network** (Outside service): WhatsApp, LINE, Instagram, Messenger, Telegram or LinkedIn delivers each message to every signed-in device.

   The network treats the bridge as another device or web session of the owner. It therefore delivers new messages, edits and deletions, and also what the owner writes on the phone.

   Life depends on what the network delivers. A photo that can be viewed only once is not handed over. Life then stores that something was sent, but not its content.

2. **One bridge per network** (Computer): Each bridge connects to one network and turns its messages into one common format. A stopped bridge starts again after 10 seconds.

   The bridges are existing open-source programs, most of them from the mautrix project. Life includes a fixed version of each and updates them with the app. The common format is Matrix, an open standard for chat, so the rest of Life needs to understand only one format.

   On macOS, all bridges and the local server run in one launchd background job outside the Life app, so closing Life does not stop them. On Windows, they run under the Life supervisor (`life bridge run`) while Life is open.

   After an interruption, a bridge asks its network for what it missed, up to 500 messages in each chat.

3. **Local message server** (Stored on your computer): A Matrix server on the Mac or PC stores every event it receives. A deletion is added as a new event and removes nothing.

   The server is Synapse, normally used to run a public chat service. Here it accepts connections only from the same computer and is not connected to other servers.

   Synapse normally erases the content of a deleted message after some days. Life turns this off. The original and its deletion therefore both wait for the archive, even if Life was closed for a long time.

4. **Copy every 5 seconds** (Computer): Reads the events after the last copied one and stores them with the new position, so a crash neither skips nor repeats any.

   The local server numbers its events. The archive program remembers the last number it copied and asks for what follows, up to 5,000 events in one pass, or 500 for WhatsApp.

   For most networks, the messages and the new number are saved in one database transaction: either both exist or neither does. WhatsApp's position is kept in a separate file. After a crash, Life first checks whether the last group of messages was saved, and only then continues.

   One event that cannot be read is logged and passed over, so that it cannot stop all later messages. The networks are copied separately: a slow or broken one does not hold up the others. For WhatsApp, Life also checks that the same account is linked as before, so that two accounts are never mixed.

5. **Archive with every version** (Stored on your computer): An edit or a deletion adds a new version of the message. The earlier text stays in a database on the computer.

   Each source has its own database file. A message has one row for each version: the original, every edit, and a mark that it was deleted.

   Readers receive the last version that still has text, with a mark if the sender deleted it. The owner can therefore read a deleted message and see that it was deleted.

   After the network and the owner's phone removed a message, this may be the only place where it exists. Life's code never deletes from it. When the owner deletes something from Life, another rule applies, which hides the words at every reading. See [Deletion and correction](deletion.md).

6. **Signal to the rest of Life** (Computer): After a copy with new messages, one signal starts the programs that need them. Without it, they still look on their own timers.

   The signal is another empty file that the archive touches. Life then adds the messages to the day's material after a pause of 5 seconds, so that ten quick messages cause one update. It also withdraws a draft if the owner already answered in the chat, and checks what agents wait for.

   Only new messages give this signal. A reaction updates the chat on the iPhone, but does not start this work. Imported old messages do not count as arrivals either. See [How Life decides what to do](attention.md).

## Other paths

- **Sign-in to a network** (Computer): The owner adds a network on their Mac, PC, or paired phone. The bridge asks for one step at a time: a QR code, a code, a form or a web page.

   Every network signs in differently, but Life handles all of them with one exchange: the bridge names the next step, the owner answers it, and the bridge names the following one. The first network also installs the local message server, which takes some minutes. Telegram needs two keys that the owner creates on Telegram's website if the build carries none of its own.

   A paired iPhone or Android phone can add a new network or repeat sign-in over the private link to the computer.

   The answers go only to the bridge and are not stored by Life. LINE is the exception: Life keeps its email and password in a private file, to sign in again. A new WhatsApp link also asks for some history: at most 50 chats with 200 messages each.

- **Notice of a new message** (Computer): A second program waits at the local server and asks for a copy at once, instead of waiting for the next 5 seconds.

   The program keeps one request open, which the server answers as soon as something happens. It then touches a small empty file named after the network. The archive sees the change and copies only that network, at most once a second.

   The notice holds no message text. If it fails, nothing is lost, because the regular copy still comes. It covers the chats that Life's local account has joined.

   The same program tells the phone which chats changed and who is typing. On a Mac it also watches the iMessage database for changes. It runs on both Mac and Windows.

- **iMessage and Apple Mail** (Computer): Reads Apple's own files on the Mac without changing them. Life makes no copy of these messages in the archive.

   Apple already stores both on the Mac, so no bridge is needed. The owner must give Life access to these files in the macOS settings (Full Disk Access). In Apple Mail, Life skips junk, trash and drafts, and any Google account that Life already copies.

   The price is that Life has no earlier versions here. When somebody unsends an iMessage, Life has only what Apple's file still contains.

   This source gives no arrival signal to the archive. The chat list notices a change in the iMessage file within about a second; the day's material is read again every 5 minutes.

- **Gmail copy** (Computer): Asks Gmail once a minute for new mail, and then copies one page of older mail until the whole mailbox is stored.

   New mail comes first: up to 200 messages for each account in one pass. When it is complete, the same pass copies 50 older ones. A large mailbox therefore fills slowly and never delays today's mail. Drafts and spam are left out.

   A mail that is later deleted in Gmail stays in the archive. Life stores the text and the names of the attached files, and downloads a file only when it must be read.

   If Google refuses or cannot be reached, only that account pauses: one minute at first, then twice as long each time, up to 15 minutes. The search for new mail starts one day before the last complete pass, so mail that Google shows late is still found.

- **Bridges on Windows** (Computer): Runs the same six messaging bridges and local message server on Windows, so edits, deletions and media arrive like on a Mac.

   Windows runs the same Matrix local server and mautrix bridges for WhatsApp, LINE, Instagram, Messenger, Telegram and LinkedIn, feeding the same archive every 5 seconds.

   Only iMessage and Apple Mail remain Mac-only.

- **Signed out by the network** (You): Life checks the sign-ins every 5 minutes and asks the owner to sign in again when a network ended one.

   A network can end the session of a linked device at any time. Life then says so in one line at the top of the chat, such as “Instagram is signed out”. If a check fails, Life keeps the last known state, so that a short fault neither shows nor hides a request.

   For LINE, Life starts the sign-in itself with the stored email and password. The owner only enters the number shown by Life in the LINE app. Without an answer, Life tries again after 3 hours. A password that LINE refuses is forgotten.

   When the network is connected again, the bridge collects the missed messages, up to 500 in each chat. A message that was deleted in the meantime may be missing.

- **Copy that keeps failing** (Computer): The first failed copy is recorded. After one hour, Life shows the source as broken; it continues to try every 5 seconds.

   One failed pass means little, because a database can be busy for a moment. A long failure matters, because messages deleted meanwhile may be lost. So Life records when a failure began and when it ended, and shows it as a problem only after one hour. The nightly report lists it too.

   The record survives a restart of Life. A failure is therefore not forgotten because the program started again.

Privacy and security: [Connect a network](../../messaging/connect-a-network.md#privacy-and-security).

Next: [How it works and maps](../how-it-works-and-maps.md).
