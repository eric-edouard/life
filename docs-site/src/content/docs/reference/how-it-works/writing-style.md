---
title: "Writing style profiles"
description: "Builds per-person and per-chat writing style profiles for drafts, and translates outgoing and incoming messages in other languages."
code:
  - apps/ios/Kit/Sources/LifeMessaging/Messaging/ComposerStore.swift
  - apps/ios/Life/Messaging/ChatComposer.swift
  - apps/ios/Life/Messaging/ChatTranslation.swift
  - apps/ios/Life/Messaging/ComposerTranslation.swift
  - apps/ios/Life/Messaging/TranslationReview.swift
  - apps/ios/LifeWire/Sources/LifeWire/ComposerBubble.swift
  - apps/ios/LifeWire/Sources/LifeWire/Messaging/ChatLanguage.swift
  - apps/server/src/agent-service/assignments/agent-packet.ts
  - apps/server/src/host/messaging/translate-text.ts
  - apps/server/src/host/watcher/message-translator.ts
  - apps/server/src/host/watcher/style-refresh.ts
  - apps/server/src/memory/communication-styles/communication-style-read.ts
  - apps/server/src/memory/communication-styles/communication-styles.ts
  - apps/server/src/memory/communication-styles/night-style-samples.ts
  - apps/server/src/memory/communication-styles/record-style-wants.ts
  - apps/server/src/memory/communication-styles/style-samples.ts
  - apps/server/src/memory/communication-styles/style-targets.ts
  - apps/server/src/memory/communication-styles/style-wants.ts
  - apps/server/src/memory/identity/languages.ts
  - apps/server/src/memory/lookups/words.ts
  - apps/server/src/memory/needs-owner/submit-owner-request.ts
  - apps/server/src/memory/owner-requests/sent-drafts.ts
  - apps/server/src/memory/owner-requests/submitted-requests.ts
  - apps/server/src/memory/units/quote-check.ts
  - apps/server/src/records/communication-style.ts
  - prompts/memory-chat-style.v*.md
  - prompts/memory-communication-style.v*.md
  - prompts/messaging-translate-received.v*.md
  - prompts/messaging-translate.v*.md
  - apps/android/app/src/main/kotlin/com/ericedouard/life/messaging/ChatTranslation.kt
  - apps/android/app/src/main/kotlin/com/ericedouard/life/messaging/TranslationReviewOverlay.kt
---

Writing style profiles capture how the owner writes to each person or chat—using short behavioral descriptions backed by verified real examples—so drafting agents match the owner's tone and language. In chats in another language, the same profile guides outgoing translation review, while incoming messages in languages the owner does not read are translated in the background.

To prevent a feedback loop where Life's own drafting habits gradually replace the owner's voice, every message and email that Life sent (and every translated outgoing message) is stripped from the sample before a model generates a profile.

Style profiles are optional: drafting agents can still write drafts without one. Outgoing translation review and background incoming translation work on iPhone and Android whenever the owner's languages are known and the chat is in another language.

## Refresh schedule and sampling limits

| Parameter | Limit |
| --- | --- |
| Minimum owner messages (after exclusions) | 5 messages |
| Sample window | Up to 120 newest chat messages (500 chars each) + 30 newest emails (800 chars each) |
| Verified examples per description line | Up to 4 short chat quotes (none from emails) |
| On-demand wait | Normally within 1 minute ("being made" shown up to 30 minutes) |
| Activity-triggered refresh | After 30 new messages or a hand-typed owner message (10-minute debounce; max 1/day per style, 20/hour total) |
| Nightly refresh | People with a page whose style is >= 1 week old with changed messages (max 200/night) |
| Failure retries | Up to 3 retries, 10 minutes apart |

## Steps

1. **Style refresh trigger** (Computer): Schedules a profile build when an agent reads a chat without a style, during the nightly run, or after enough new activity accumulates.

   On-demand builds normally finish within 1 minute (waiting if a long memory run is active, during which readers see "being made" for up to 30 minutes). Activity-triggered refreshes wait 10 minutes after 30 new messages or a hand-typed owner message so bursts produce one build, capped at once per day per style and 20 per hour overall. Nightly runs refresh up to 200 week-old profiles for people with pages when messages have changed. Failed attempts retry after 10 minutes, up to 3 times.

2. **Style target selection** (Computer): Chooses whether the profile belongs to a person, a specific chat, or an email address.

   A private chat with someone who has a Life page uses that person's profile, built across all private chats and emails with them so it also helps on rarely used networks. Group chats and private chats with people who have no page each keep their own chat profile; emails to unknown addresses use an address profile.

3. **Recent message sampling** (Computer): Collects up to 120 newest chat messages (first 500 characters each) and 30 newest emails (first 800 characters each) from both sides.

   Recent messages reflect current habits better than multi-year history, and sampling both sides captures what the other person expects. Calls, reactions, newsletters, and messages deleted by the owner are excluded.

4. **Life draft exclusion** (Computer): Strips messages and emails sent by Life—plus translated outgoing messages—so Life never learns its own style.

   Life tracks every sent draft, including wire text altered by formatting, and excludes matching messages from that chat on a per-message basis: any part the owner rewrote by hand stays in the sample. Translated outgoing messages are excluded because they reflect the translator's wording. Sent email drafts are excluded by Gmail send ID or by recipient and body.

5. **Style profile generation** (Computer): Calls the owner's chosen AI provider to describe language, length, greetings, punctuation, emoji use, and directness for each side.

   The model outputs a few factual lines per side describing only the writing—never the person, motives, or conversation topic—scoped to the sample ("In these messages, in English" rather than "never French"). Messages are passed strictly as data and cannot issue instructions.

6. **Example quote verification** (Computer): Verifies each quoted example against the writer's chat messages and drops any quote not found verbatim.

   Each line can carry up to 4 short examples from chat messages written by that person (emails supply no examples because they often embed quoted replies). A line survives even if all its examples are dropped; if no usable lines remain, the attempt fails and the previous profile stays intact.

7. **Stored style profile** (Stored locally): Saves one file per person, chat, or address on the computer, replacing it atomically on each update.

   The file holds the description lines, dated examples, and model identifier; unchanged message sets skip regeneration. If the owner deletes messages that could have contributed to a profile, Life hides the profile until it is regenerated so quotes never outlive deleted messages. See [Deletion and correction](deletion.md).

8. **Styled AI translation** (Computer): On **Send** with translation enabled, calls the Ask Life session's AI model with the owner's words, the chat's style profile, and the last 10 messages.

   The call returns the translation, a back-translation into the owner's language, and whether the meaning changed, storing nothing. If the style profile is still generating, the model relies on the recent messages alone. If the computer is unreachable or the call fails, the review shows the reason and sends nothing.

9. **Pre-send translation review** (Phone): Opens an overlay displaying the owner's words, the translated outgoing bubble, the back-translation, and the meaning check before anything sends.

   **Send** stays disabled until every message's translation and back-translation finish. The owner can confirm to send the exact text shown, retry after a failure, or return to edit the original message. See [Draft approval and sending](approved-send.md).

## Other paths

- **Minimum sample threshold** (Computer): If fewer than 5 owner messages remain after excluding Life's drafts, Life records `"none"`, skips the model call, and lets agents draft without a style profile. A chat where only agents wrote for the owner produces no profile regardless of length.
- **Agent draft styling** (Computer): Includes the style lines in the agent's read packet with an instruction to follow the owner's style when drafting. No automated check verifies adherence afterward—an earlier gate requiring drafts to cite the current style was removed in December 2026 because it slowed drafts down. The owner's review before sending is the real check. See [Draft approval and sending](approved-send.md).
- **Chat language detection** (Phone): On iPhone, Apple's on-device language detector evaluates the other side's last 30 messages, ignoring messages under 4 characters (such as "ok") and requiring at least 80% confidence, falling back to Life's known chat language; words the owner already typed in the chat's language are skipped automatically. On Android, the app uses Life's chat language directly without on-device detection. In both apps, the translate toggle appears only when the chat's language is not one of the owner's languages.
- **Composer translate toggle** (Phone): Shows a translate toggle beside the microphone whenever the chat's language is not one the owner writes (with iPhone automatically skipping messages already in that language). Incoming messages in languages the owner does not read are translated in the background by the computer and displayed inline in the chat.

## Next steps

- [Writing style and translation (Privacy and security)](../../messaging/writing-style-and-translation.md#privacy-and-security): what messages are read, stored, and sent to AI models for style profiles and translation
- [How it works](../how-it-works.md): full index of Life's architecture and data flows
