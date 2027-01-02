---
title: Read and reply
description: Chat actions available in Life's Messaging tab and how support differs by network.
code:
  - apps/server/src/host/messaging/chat-list.ts
  - apps/server/src/host/messaging/chat-marks.ts
  - apps/server/src/host/messaging/chat-acts.ts
  - apps/server/src/host/messaging/chat-page.ts
  - apps/server/src/host/messaging/message-addresses.ts
  - apps/server/src/host/http/code-save-routes.ts
  - apps/server/src/sources/shared/format-message.ts
  - apps/ios/Life/Messaging/MessagingTab.swift
  - apps/ios/Life/Messaging/ChatListScreen.swift
  - apps/ios/Life/Messaging/PlatformFilterBar.swift
  - apps/ios/Life/Messaging/ChatPage.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/messaging/*.kt
---

The Messaging tab on iPhone, Android, and Mac combines your connected chat networks in one list, excluding email. Available actions depend on what each network and chat allow right now.

Search in the Messaging tab finds chats by name or message text. You can also filter the list by network and switch between one row per person or one row per app chat.

## Actions in a chat

- **Send and reply**: Type a message, attach files, dictate, or approve a draft.
- **Message actions**: React, unreact, reply, edit, unsend, forward, copy, play voice notes, and open the chat in its app. Life shows only actions the chat supports.
- **Formatting and links**: Bold, italic, code, quotes, lists, and links show as formatted, and addresses and phone numbers in messages open with a tap. What a message you send can carry depends on the chat, and iMessage sends plain text. A draft shows where each link leads before you approve it.
- **Codes and passwords**: When enabled in **Settings → Security → Codes and passwords**, opening a message with a code keeps it ready behind Face ID, Touch ID, or your passcode. Linked codes disappear when their messages are deleted, one-time codes are never kept, and you can save an encrypted copy under your own Vault recovery key.
- **Life-only marks**: Pin, mute, archive, mark unread, or hide a chat in Life. These stay in Life and do not change WhatsApp, Telegram, or other apps.

## Network differences

| Feature | Difference |
| --- | --- |
| Read receipts and typing | Off by default per network. Turn on in **Settings → Privacy → People and services → Read receipts**, or inside each network in **Messaging networks** |
| iMessage actions | Reactions, replies, edits (15 minutes, 5 edits), unsends (2 minutes), receipts, and typing need a Mac with the live check passed. See [iMessage](imessage.md) |
| Undo a send | Unsends where supported (bridged networks, or iMessage within 2 minutes). Not available for email |
| Open in original app | Opens the thread when supported. LINE, groups on WhatsApp, Messenger, and Telegram, and Telegram chats without a username open the app home screen |

## Privacy and security

- Reads: Chat lists, messages, reactions, media, and voice-note transcripts from enabled networks.
- Stored: Bridged messages and Life-only marks stay on your computer. Your phone keeps the chat list (encrypted on iPhone, without message previews on Android) and can keep temporary copies of media.
- Leaves your computer: Traffic with your phone is end-to-end encrypted. New messages go to your chosen AI provider as Life reads them. A photo or PDF page in a message is sent there once, to be described. Read receipts and typing leave only where you turn them on. Approved messages and actions go to that chat's network.
- Who approves: Only your paired phone or Mac app can send reactions, unsends, receipts, and typing. Connected assistants cannot run chat actions, though one with owner access can read chats and report your draft approval.
- Turn it off: Keep receipts and typing off, hide a chat, or turn off a network in **Settings → Privacy → Data sources**.
- Limits: A connected assistant with owner access receives unredacted chat reads. Hiding a chat affects Life only.

## Next steps

- [Chat filters](chat-filters.md): automatically archive low-priority conversations in Life
- [Approve and send a message](approve-and-send-a-message.md): review, edit, and schedule message drafts
