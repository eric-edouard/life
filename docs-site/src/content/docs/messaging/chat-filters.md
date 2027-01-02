---
title: Chat filters
description: How chat filters archive conversations in Life, why a chat may be missing, and how to restore it.
code:
  - apps/server/src/host/messaging/chat-filters.ts
  - apps/server/src/host/messaging/chat-filter-change.ts
  - apps/server/src/host/watcher/chat-filter-reader.ts
  - apps/server/src/records/chat-mark.ts
  - apps/ios/Life/Settings/Areas/Messaging/ChatFiltersPage.swift
  - apps/ios/Life/Settings/ChatFilterPage.swift
  - prompts/messaging-chat-filters.v*.md
---

Chat filters use plain-text rules to move matching conversations into **Archived** in Life, keeping noise out of your Messaging list. Filters run on your computer and affect Life only; they do not archive, mute, or change chats in WhatsApp, iMessage, or other apps.

## Why a chat is missing

- **Chat filters**: Life asks your AI provider whether active chats match your plain-text filter rules. An advertising filter is on by default, and matching chats move to **Archived** in Life.
- **Hidden in Life**: Chats, people, or matters you hid stay out of your list.
- **Archived by you**: Chats you archived manually live in **Archived**.

## Restore a chat or change filter rules

1. Open **Archived** in Messaging to find filtered or manually archived chats and unarchive them.
2. Open **Settings → Phone → Text and messaging → Chat filters** to turn a filter off, reword a rule, or remove it.
3. For hidden chats or people, open **Settings → Privacy → Hidden** to show them again.

> **Note:** When new messages arrive in a filtered chat, Life can re-check it after 10 minutes. Listed chats re-check at most once a day.

## Privacy and security

- Reads: Up to the last 12 messages (300 characters each) of chats active within 30 days, excluding deleted or hidden messages.
- Stored: Filter rules and results stay on your computer.
- Leaves your computer: Your AI provider receives your rules, the chat's name and people, message times, and redacted excerpts. With all filters off, nothing is read or sent.
- Who approves: The AI decides which chats match. You edit, disable, or delete rules.
- Turn it off: Turn off all filters in **Settings → Phone → Text and messaging → Chat filters**.
- Limits: The AI can archive a chat you wanted to see, or miss spam. Check **Archived** if an expected message is missing.

## Next steps

- [Read and reply](read-and-reply.md): pin, mute, archive, and manage chats in the Messaging tab
- [Approve and send a message](approve-and-send-a-message.md): review, edit, schedule, and send message drafts
