---
title: Writing style and translation
description: Per-chat writing style matching, incoming message translation, and outgoing reply translation.
code:
  - apps/server/src/memory/communication-styles/*.ts
  - apps/server/src/host/watcher/style-refresh.ts
  - apps/server/src/host/watcher/message-translator.ts
  - apps/server/src/host/messaging/translate-text.ts
  - apps/ios/Life/Messaging/ComposerTranslation.swift
  - apps/ios/Life/Messaging/TranslationReview.swift
  - apps/android/app/src/main/kotlin/com/ericedouard/life/messaging/ChatTranslation.kt
  - prompts/messaging-translate.v*.md
  - prompts/messaging-translate-received.v*.md
  - prompts/memory-*style.v*.md
---

Life samples your past messages to each person or group so drafts match how you write there. It also translates incoming messages into languages you read and adapts your outgoing replies before you send them.

## Per-chat writing style

- **Sampling**: Life samples up to 120 recent messages per chat and 30 emails per address from the last 3 years, building a style once there are at least 5 messages written by you.
- **Refresh schedule**: Life updates a style at night once it is 7 days old, or after 30 new messages once it is a day old.
- **Draft exclusions**: In chats, Life excludes drafts Life wrote unless you typed or edited them yourself.

Turn on automatic reply drafts under **Draft replies** in **Settings → Automation → Agents and apps**.

## Incoming and outgoing translation

- **Incoming messages**: Once you set the languages you read, your computer translates incoming messages in other languages for chats you follow (excluding archived, filtered, or muted chats). Life skips messages that look like payment cards, IBANs, or passwords.
- **Outgoing replies**: On iPhone or Android, tapping **Send** in a chat in another language adapts your text to that chat's language and style. A review screen shows the translation, a back-translation into your language, and any meaning changes. Nothing sends until you confirm.

## Privacy and security

- Reads: Up to 120 chat messages or 30 emails for style; up to 10 messages on either side for incoming translation; the last 10 messages and style for outgoing translation. Deleted messages are left out. Translation also skips hidden messages, but writing style can still use them.
- Stored: Writing styles and incoming translations stay on your computer. Outgoing translations are not stored.
- Leaves your computer: Redacted excerpts and your outgoing text go to your AI provider. With no reading languages set, incoming translation sends nothing.
- Who approves: You confirm outgoing translations on the review screen. Drafts wait for your approval unless you ask Ask Life to send directly.
- Turn it off: Turn off **Draft replies** in **Settings → Automation → Agents and apps**, clear reading languages, or toggle translation off in the composer.
- Limits: Sent email drafts are not excluded from email style samples yet. The AI decides how closely a draft follows your style.

## Next steps

- [Writing style profiles](../how-its-built/agents/writing-style.md): how Life builds and refreshes per-chat style profiles
- [Deleted and edited messages](deleted-and-edited-messages.md): which messages Life archives locally and which sources it misses
