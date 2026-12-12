# Find and read chats Specification

## Purpose

Browse conversations, open links and inspect media.

## Requirements

### Requirement: Filter conversations

The chat list SHALL show the matching conversations.

Related sources: [PlatformFilterBar.swift](../../../apps/ios/Life/Messaging/PlatformFilterBar.swift), [testAFilterPillPressedByItsLabel](../../../apps/ios/LifeE2E/Flows.swift#L750)

#### Scenario: Filter conversations

- **WHEN** the owner selects a network filter
- **THEN** the chat list will show the matching conversations

### Requirement: Open a linked chat

Life SHALL open the corresponding conversation.

Related sources: [ChatPage.swift](../../../apps/ios/Life/Messaging/ChatPage.swift), [testAChatLinkInACardOpensTheChat](../../../apps/ios/LifeE2E/Flows.swift#L118)

#### Scenario: Open a linked chat

- **WHEN** the owner follows a chat link from a card
- **THEN** Life will open the corresponding conversation

### Requirement: Find archived chats

Life SHALL make those conversations accessible outside the main list.

Related sources: [ArchivedChats.swift](../../../apps/ios/Life/Messaging/ArchivedChats.swift), [chat-marks.ts](../../../apps/server/src/host/messaging/chat-marks.ts)

#### Scenario: Find archived chats

- **WHEN** the owner opens archived conversations
- **THEN** Life will make those conversations accessible outside the main list

### Requirement: Translate a message

The phone SHALL show the translation below the message when available.

Related sources: [MessageRow.swift](../../../apps/ios/Life/Messaging/MessageRow.swift), [TranslationRow.swift](../../../apps/ios/Life/Messaging/TranslationRow.swift)

#### Scenario: Translate a message

- **WHEN** the owner requests translation of eligible incoming text
- **THEN** the phone will show the translation below the message when available

### Requirement: Play a voice note

The phone SHALL support following the words during playback.

Related sources: [VoiceNoteBubble.swift](../../../apps/ios/Life/Messaging/VoiceNoteBubble.swift), [ReadAlong.swift](../../../apps/ios/Life/Messaging/ReadAlong.swift)

#### Scenario: Play a voice note

- **WHEN** the owner starts a voice note with timed words
- **THEN** the phone will support following the words during playback

### Requirement: Open the original app

Life SHALL use an exact thread link where supported and allow an app fallback.

Related sources: [ChatOpenLink.swift](../../../apps/ios/Life/Messaging/ChatOpenLink.swift), [testTheHeadsOpenLinkTakesATap](../../../apps/ios/LifeE2E/Flows.swift#L767)

#### Scenario: Open the original app

- **WHEN** the owner follows the network link in a chat header
- **THEN** Life will use an exact thread link where supported and allow an app fallback
